"""Regression coverage for unified explicit Agent tool selection."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from core.agent.capabilities import CapabilityDescriptor, register_capability, unregister_capability
from core.project_scope import ProjectAccess, ProjectScope, bind_project
from core.agent.catalog import build_provider_profile
from core.agent.loop import run_agent_loop
from core.agent.providers.contract import ProviderTurnResult
from core.agent.tool_catalog import build_tool_catalog
from tests.support.agent_fixtures import cloud_settings
from core.agent.tool_schemas import (
    project_descriptor_for_model,
)
from core.agent.tool_profiles import resolve_profile_names
from core.agent.tool_selection import resolve_selected_tools
from core.agent.sandbox_policy import is_sandbox_capability_allowed
from core.agent.types import AgentMessage, AgentQueryRequest
from core.api.cortex import build_tool_preflight
from core.api.models import (
    ToolPreflightRequest,
    ToolProfileCreateRequest,
    ToolProfileDefaultRequest,
    ToolProfileUpdateRequest,
)
from core.api.routers.cortex import (
    create_tool_profile,
    delete_tool_profile,
    set_tool_profile_default,
    update_tool_profile,
)
from core.settings.models import (
    SettingsPatch,
    ToolProfile,
    ToolProfilesPatch,
)
from core.settings.store import RuntimeSettingsStore


def _brave_descriptor() -> CapabilityDescriptor:
    return CapabilityDescriptor(
        name="brave_brave_web_search",
        title="Brave Search",
        description="Search the full public web.",
        input_schema={
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "remote_option": {"type": "string"},
            },
            "required": ["query"],
        },
        origin="mcp",
        risk="read",
        expose_to_agent=True,
        expose_to_mcp_server=False,
        expose_to_client_display=True,
    )


class _AnswerProvider:
    def __init__(self) -> None:
        self.tool_names: list[list[str]] = []

    def generate_turn(
        self,
        _messages: list[AgentMessage],
        tools: list[CapabilityDescriptor],
        _profile: object,
        system_instruction_override: str | None = None,
        *,
        execution_control: object | None = None,
        stream_observer: object | None = None,
        output_schema: dict[str, object] | None = None,
    ) -> ProviderTurnResult:
        del (
            system_instruction_override,
            execution_control,
            stream_observer,
            output_schema,
        )
        self.tool_names.append([tool.name for tool in tools])
        return ProviderTurnResult(message=AgentMessage(role="agent", content="Done."))


class UnifiedToolSelectionTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="apex_tool_selection_test_")
        root = Path(self._temp_dir.name)
        config_path = root / "config.json"
        local_path = root / "config.local.json"
        config_path.write_text(json.dumps({}), encoding="utf-8")
        self.store = RuntimeSettingsStore(
            config_path=config_path,
            local_config_path=local_path,
        )
        self._patches = [
            patch("core.settings.get_settings_store", return_value=self.store),
            patch("core.agent.tool_profiles.get_settings_store", return_value=self.store),
            patch("core.api.cortex.get_settings_store", return_value=self.store),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in reversed(self._patches):
            p.stop()
        self._temp_dir.cleanup()

    def test_saved_profiles_cannot_restore_disabled_or_retired_catalog_entries(self) -> None:
        hidden = {"get_briefing_history", "search_gmail", "get_gmail_message", "get_upcoming_calendar_events"}
        profile = ToolProfile(id="old", name="Old", tool_names=tuple(sorted(hidden)))
        self.store.apply_patch(SettingsPatch(tool_profiles=ToolProfilesPatch(
            custom_profiles=(profile,), default_profile_by_runtime={"cloud": "old"},
        )))
        model = "z-ai/glm-5.3-flash"
        with patch("clients.google_auth.get_service") as auth:
            catalog = build_tool_catalog("apex", model_id=model)
            self.assertTrue(hidden.isdisjoint(tool.name for tool in catalog.tools))
            self.assertTrue(hidden.isdisjoint(catalog.default_selected_tool_names))
            for item in catalog.profiles:
                self.assertTrue(hidden.isdisjoint(item.tool_names))
            selected = resolve_selected_tools("apex", sorted(hidden), model_id=model)
            self.assertEqual(selected.descriptors, ())
            self.assertEqual({item.name for item in selected.diagnostics.rejected_tools}, hidden)
            auth.assert_not_called()

    def test_retired_cloud_default_does_not_expand_to_all_tools(self) -> None:
        self.store.apply_patch(SettingsPatch(tool_profiles=ToolProfilesPatch(
            default_profile_by_runtime={"cloud": "daily_planning"},
        )))
        catalog = build_tool_catalog("apex", model_id="z-ai/glm-5.3-flash")
        self.assertEqual(catalog.default_profile_id, "no_tools")
        self.assertFalse(catalog.default_selected_tool_names)

    def test_catalog_groups_native_and_configured_mcp_tools(self) -> None:
        catalog = build_tool_catalog("apex", model_id="z-ai/glm-5.3-flash")
        self.assertEqual(catalog.default_profile_id, "all_allowed")
        self.assertTrue(any(group.kind == "apex_family" for group in catalog.groups))
        self.assertTrue(any(group.kind == "mcp_server" for group in catalog.groups))
        self.assertIn(
            "github_search_repositories",
            {tool.name for tool in catalog.tools},
        )

    def test_effective_model_controls_query_and_preflight_tool_defaults(self) -> None:
        self.enterContext(patch("core.agent.tool_catalog._native_availability", return_value=(True, None)))
        cloud_default = ToolProfile(
            id="cloud_default",
            name="Cloud default",
            tool_names=("search_apex_docs",),
        )
        self.store.apply_patch(
            SettingsPatch(
                ask_apex={"enabled": True, "selected_model": "gemma-4-E2B-Q4_K_M.gguf"},
                tool_profiles=ToolProfilesPatch(
                    custom_profiles=[cloud_default],
                    default_profile_by_runtime={
                        "cloud": "cloud_default",
                        "local": "no_tools",
                    },
                ),
            )
        )
        from core.api.cortex import _prepare_agent_payload, query_agent

        with patch("core.api.cortex.DEMO_MODE", True):
            cloud_response = query_agent(
                AgentQueryRequest(prompt="history", model_id="z-ai/glm-5.3-flash")
            )
        self.assertEqual(cloud_response.agent_used["runtime"], "cloud")
        self.assertEqual(
            cloud_response.resolved_tool_selection.active_profile_id,
            "cloud_default",
        )
        self.assertEqual(
            cloud_response.resolved_tool_selection.offered_tool_names,
            ["search_apex_docs"],
        )
        cloud_preflight = build_tool_preflight(
            ToolPreflightRequest(
                agent="apex",
                model_id="z-ai/glm-5.3-flash",
                prompt="history",
            )
        )
        self.assertEqual(cloud_preflight.selection.active_profile_id, "cloud_default")

        self.store.apply_patch(
            SettingsPatch(ask_apex={"selected_model": "z-ai/glm-5.3-flash"})
        )
        with patch("core.api.cortex.DEMO_MODE", True):
            local_response = query_agent(
                AgentQueryRequest(prompt="history", model_id="gemma-4-E2B-Q4_K_M.gguf")
            )
        self.assertEqual(local_response.agent_used["runtime"], "local")
        self.assertEqual(local_response.resolved_tool_selection.active_profile_id, "no_tools")
        self.assertEqual(local_response.resolved_tool_selection.offered_tool_names, [])
        local_preflight = build_tool_preflight(
            ToolPreflightRequest(
                agent="apex",
                model_id="gemma-4-E2B-Q4_K_M.gguf",
                prompt="history",
            )
        )
        self.assertEqual(local_preflight.selection.active_profile_id, "no_tools")

        prepared = _prepare_agent_payload(
            AgentQueryRequest(prompt="hello", model_id="gemma-4-E2B-Q4_K_M.gguf"),
            agent_key="apex",
        )
        self.assertEqual(prepared.model_id, "gemma-4-E2B-Q4_K_M.gguf")

    def test_saved_project_tool_cannot_restore_scope(self) -> None:
        profile = ToolProfile(id="saved", name="Saved", tool_names=("get_project_desk",))
        self.store.apply_patch(SettingsPatch(tool_profiles=ToolProfilesPatch(
            custom_profiles=(profile,), default_profile_by_runtime={"cloud": "saved"},
        )))
        for selection in (
            resolve_selected_tools("apex", model_id="z-ai/glm-5.3-flash"),
            resolve_selected_tools("apex", tool_profile_id="saved"),
            resolve_selected_tools("apex", ["get_project_desk"]),
        ):
            self.assertEqual(selection.descriptors, ())
            self.assertNotIn("get_project_desk", {tool.name for tool in selection.catalog.tools})

    def test_scoped_search_requires_admission_and_live_consent(self) -> None:
        descriptor = _brave_descriptor()
        register_capability(descriptor, lambda **kwargs: {})
        self.addCleanup(unregister_capability, descriptor.name)
        profile = ToolProfile(id="saved", name="Saved", tool_names=(descriptor.name, "get_project_desk"))
        self.store.apply_patch(SettingsPatch(tool_profiles=ToolProfilesPatch(custom_profiles=(profile,))))
        for admitted in (False, True):
            for live in (False, True):
                self.store.apply_patch(SettingsPatch(ask_apex={"allow_project_search": live}))
                access = ProjectAccess(ProjectScope(kind="all"), "production", MagicMock(), allow_search=admitted)
                with self.subTest(admitted=admitted, live=live), bind_project(access), patch(
                    "core.project_scope._mode_for", return_value="production"
                ), patch("core.settings.get_settings_store", return_value=self.store), patch(
                    "core.agent.tool_catalog._mcp_availability", return_value=(True, None)
                ):
                    selection = resolve_selected_tools(
                        "apex", tool_profile_id="saved", model_id="gemma-4-E2B-Q4_K_M.gguf"
                    )
                    offered = selection.diagnostics.offered_tool_names
                    self.assertIn("get_project_desk", offered)
                    self.assertEqual(descriptor.name in offered, admitted and live)

    def test_catalog_groups_render_each_capability_once_without_duplicate_mcp_families(
        self,
    ) -> None:
        catalog = build_tool_catalog("apex", model_id="z-ai/glm-5.3-flash")
        rendered = [tool.name for group in catalog.groups for tool in group.tools]
        self.assertEqual(len(rendered), len(set(rendered)))
        self.assertEqual(set(rendered), {tool.name for tool in catalog.tools})

        groups_by_id = {group.id: group for group in catalog.groups}
        self.assertEqual(len(groups_by_id), len(catalog.groups))
        for group in catalog.groups:
            with self.subTest(group=group.id):
                self.assertTrue(group.tools)
                self.assertTrue(group.id.startswith(("family:", "mcp:")))
                if group.id.startswith("family:"):
                    self.assertTrue(all(tool.origin == "native" for tool in group.tools))
                else:
                    self.assertTrue(all(tool.origin != "native" for tool in group.tools))

        self.assertEqual(
            sum(group.schema_token_subtotal for group in catalog.groups),
            sum(tool.estimated_schema_tokens for tool in catalog.tools),
        )
        self.assertEqual(
            sum(group.tool_count for group in catalog.groups),
            len(catalog.tools),
        )

    def test_exact_local_selection_is_the_only_offered_descriptor(self) -> None:
        with patch(
            "core.agent.tool_catalog._native_availability",
            return_value=(True, None),
        ):
            selection = resolve_selected_tools("apex", ["search_apex_docs"], model_id="gemma-4-E2B-Q4_K_M.gguf")
        self.assertEqual(
            selection.diagnostics.offered_tool_names,
            ["search_apex_docs"],
        )
        self.assertEqual(selection.diagnostics.rejected_tools, [])

    def test_empty_selection_is_tool_free_and_has_zero_schema_tokens(self) -> None:
        selection = resolve_selected_tools("apex", [], model_id="z-ai/glm-5.3-flash")
        self.assertEqual(selection.descriptors, ())
        self.assertEqual(selection.diagnostics.offered_tool_names, [])
        self.assertEqual(selection.diagnostics.selected_schema_tokens, 0)

    def test_invalid_selection_is_structured_and_not_silently_dropped(self) -> None:
        selection = resolve_selected_tools("apex", ["not_registered"], model_id="gemma-4-E2B-Q4_K_M.gguf")
        self.assertEqual(selection.diagnostics.rejected_tool_names, ["not_registered"])
        self.assertEqual(selection.diagnostics.rejected_tools[0].code, "invalid")

    def test_agent_policy_intersects_explicit_selection(self) -> None:
        agent_settings = cloud_settings().model_copy(update={"sandbox_mode": True})
        snapshot = MagicMock()
        snapshot.ask_apex = agent_settings
        with patch("core.settings.get_settings_store") as store, patch(
            "core.agent.tool_catalog.is_dev_mode", return_value=True
        ):
            store.return_value.get_snapshot.return_value = snapshot
            selection = resolve_selected_tools("apex", ["get_upcoming_calendar_events"], model_id="z-ai/glm-5.3-flash")
        self.assertEqual(selection.descriptors, ())
        self.assertEqual(selection.diagnostics.rejected_tools[0].code, "policy")

    def test_execution_partition_keeps_sandbox_policy_after_setting_changes(self) -> None:
        self.store.apply_patch(
            SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": True}})
        )
        self.store.apply_patch(SettingsPatch(features={"calendar": True}))
        accepted_partition = "sandbox"
        self.store.apply_patch(
            SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": False}})
        )

        with patch("core.agent.tool_catalog.is_dev_mode", return_value=True), patch(
            "core.agent.tool_catalog._native_availability", return_value=(True, None)
        ):
            selection = resolve_selected_tools(
                "apex",
                ["get_upcoming_calendar_events"],
                model_id="z-ai/glm-5.3-flash",
                execution_partition=accepted_partition,
            )

        self.assertEqual(selection.descriptors, ())
        self.assertEqual(selection.diagnostics.rejected_tool_names, ["get_upcoming_calendar_events"])
        self.assertEqual(selection.diagnostics.rejected_tools[0].code, "policy")

    def test_sandbox_catalog_disables_personal_native_tools(self) -> None:
        agent_settings = cloud_settings().model_copy(update={"sandbox_mode": True})
        snapshot = MagicMock()
        snapshot.ask_apex = agent_settings
        with patch("core.settings.get_settings_store") as store, patch(
            "core.agent.tool_catalog.is_dev_mode", return_value=True
        ), patch(
            "core.agent.tool_catalog._native_availability",
            return_value=(True, None),
        ):
            store.return_value.get_snapshot.return_value = snapshot
            catalog = build_tool_catalog("apex", model_id="z-ai/glm-5.3-flash")

        calendar = next(
            tool for tool in catalog.tools if tool.name == "get_upcoming_calendar_events"
        )
        self.assertFalse(calendar.available)
        self.assertFalse(calendar.allowed_for_agent)
        self.assertIn("selected Agent policy", calendar.unavailable_reason or "")

    def test_sandbox_allows_local_documentation_search(self) -> None:
        self.assertTrue(is_sandbox_capability_allowed("search_apex_docs"))

    def test_sandbox_catalog_disables_configured_undiscovered_personal_mcp_tools(
        self,
    ) -> None:
        agent_settings = cloud_settings().model_copy(update={"sandbox_mode": True})
        snapshot = MagicMock()
        snapshot.ask_apex = agent_settings
        server = SimpleNamespace(
            tool_risks={"search_repositories": "read"},
        )
        with patch("core.settings.get_settings_store") as store, patch(
            "core.agent.tool_catalog.is_dev_mode", return_value=True
        ), patch(
            "core.agent.tool_catalog._configured_mcp_tools",
            return_value={
                "github_search_repositories": (
                    "github",
                    server,
                    "search_repositories",
                )
            },
        ), patch(
            "core.agent.tool_catalog._mcp_availability",
            return_value=(False, "The MCP tool was not discovered."),
        ):
            store.return_value.get_snapshot.return_value = snapshot
            catalog = build_tool_catalog("apex", model_id="z-ai/glm-5.3-flash")

        github_tool = next(
            tool
            for tool in catalog.tools
            if tool.name == "github_search_repositories"
        )
        self.assertFalse(github_tool.available)
        self.assertFalse(github_tool.allowed_for_agent)
        self.assertIn("selected Agent policy", github_tool.unavailable_reason or "")

    def test_disconnected_mcp_selection_reports_runtime_reason(self) -> None:
        selection = resolve_selected_tools("apex", ["brave_brave_web_search"], model_id="z-ai/glm-5.3-flash")
        self.assertEqual(selection.descriptors, ())
        self.assertIn(
            selection.diagnostics.rejected_tools[0].code,
            {"mcp-disabled", "mcp-disconnected"},
        )

    def test_local_read_tools_get_standard_no_confirmation_guidance(self) -> None:
        descriptor = CapabilityDescriptor(
            name="get_upcoming_calendar_events",
            title="Calendar",
            description="Retrieve upcoming events.",
            input_schema={"type": "object", "properties": {}},
            origin="native",
            risk="read",
            expose_to_agent=True,
            expose_to_mcp_server=False,
            expose_to_client_display=True,
        )

        projected = project_descriptor_for_model("gemma-4-E2B-Q4_K_M.gguf", descriptor)
        self.assertIn("Read-only", projected.description)
        self.assertIn("without asking for confirmation", projected.description)
        self.assertIn("Retrieve upcoming events.", projected.description)

        cloud_projection = project_descriptor_for_model("z-ai/glm-5.3-flash", descriptor)
        self.assertEqual(cloud_projection.description, descriptor.description)

    def test_loop_receives_same_selected_tools_for_local_runtime(self) -> None:
        provider = _AnswerProvider()
        with patch(
            "core.agent.tool_catalog._native_availability",
            return_value=(True, None),
        ):
            selection = resolve_selected_tools("apex", ["search_apex_docs"], model_id="gemma-4-E2B-Q4_K_M.gguf")
            response = run_agent_loop(
                AgentQueryRequest(
                    prompt="Forecast",
                    agent="apex",
                    selected_tool_names=["search_apex_docs"],
                ),
                provider,
                build_provider_profile(native_effort=None, model_id="gemma-4-E2B-Q4_K_M.gguf"),
                selected_tools=list(selection.descriptors),
                tool_selection=selection.diagnostics,
            )
        self.assertEqual(provider.tool_names, [["search_apex_docs"]])
        self.assertEqual(
            response.resolved_tool_selection.offered_tool_names,
            ["search_apex_docs"],
        )

    def test_preflight_uses_selected_schema_estimate_and_local_capacity(self) -> None:
        with patch(
            "core.agent.tool_catalog._native_availability",
            return_value=(True, None),
        ), patch("core.api.cortex.is_dev_mode", return_value=True), patch(
            "core.agent.catalog.is_dev_mode", return_value=True
        ):
            result = build_tool_preflight(
                ToolPreflightRequest(
                    agent="apex",
                    model_id="gemma-4-E2B-Q4_K_M.gguf",
                    prompt="Give me a short answer.",
                    selected_tool_names=["search_apex_docs"],
                )
            )
        self.assertTrue(result.breakdown.is_estimate)
        self.assertGreater(result.breakdown.selected_tool_schemas, 0)
        self.assertIsNotNone(result.breakdown.configured_context_window)
        self.assertGreater(result.breakdown.remaining_estimated_capacity or 0, 0)

    def test_generic_local_overflow_is_a_warning_until_provider_budget_runs(self) -> None:
        history = [
            AgentMessage(role="user", content="Prior question"),
            AgentMessage(role="agent", content="Prior answer " * 15_000),
            AgentMessage(role="user", content="Another prior question"),
            AgentMessage(role="agent", content="Another prior answer " * 15_000),
            AgentMessage(role="user", content="A third prior question"),
            AgentMessage(role="agent", content="A third prior answer " * 15_000),
        ]
        conversation_service = MagicMock()
        conversation_service.active_history.return_value = history
        conversation_service.partition.return_value = "production"
        with patch("core.api.cortex.is_dev_mode", return_value=True), patch(
            "core.agent.catalog.is_dev_mode", return_value=True
        ), patch(
            "core.conversations.get_conversation_service",
            return_value=conversation_service,
        ):
            result = build_tool_preflight(
                ToolPreflightRequest(
                    agent="apex",
                    model_id="gemma-4-E2B-Q4_K_M.gguf",
                    prompt="Current question",
                    conversation_id="00000000-0000-4000-8000-000000000001",
                )
            )

        self.assertTrue(result.can_proceed)
        self.assertLess(result.breakdown.remaining_estimated_capacity or 0, 0)
        self.assertIsNotNone(result.warning)

    def test_preflight_includes_typed_prompt_and_returns_rejections_in_response(self) -> None:
        with patch("core.api.cortex.is_dev_mode", return_value=True), patch(
            "core.agent.catalog.is_dev_mode", return_value=True
        ):
            result = build_tool_preflight(
                ToolPreflightRequest(
                    agent="apex",
                    prompt="This typed prompt must be counted.",
                    selected_tool_names=["not_registered"],
                )
            )
        self.assertFalse(result.can_proceed)
        self.assertGreater(result.breakdown.current_prompt, 0)
        self.assertEqual(result.selection.rejected_tool_names, ["not_registered"])
        self.assertEqual(result.selection.rejected_tools[0].code, "invalid")

    def test_preflight_profile_only_resolution_preserves_empty_and_dynamic_profiles(self) -> None:
        self.enterContext(patch("core.agent.tool_catalog._native_availability", return_value=(True, None)))
        no_tools = build_tool_preflight(
            ToolPreflightRequest(agent="apex", model_id="z-ai/glm-5.3-flash", tool_profile_id="no_tools")
        )
        self.assertTrue(no_tools.can_proceed)
        self.assertEqual(no_tools.selection.requested_tool_names, [])
        self.assertEqual(no_tools.selection.active_profile_id, "no_tools")

        all_allowed = build_tool_preflight(
            ToolPreflightRequest(agent="apex", model_id="z-ai/glm-5.3-flash", tool_profile_id="all_allowed")
        )
        self.assertTrue(all_allowed.can_proceed)
        self.assertEqual(
            set(all_allowed.selection.requested_tool_names),
            set(all_allowed.selection.offered_tool_names),
        )

        explicit_empty = build_tool_preflight(
            ToolPreflightRequest(
                agent="apex",
                selected_tool_names=[],
                tool_profile_id="all_allowed",
            )
        )
        self.assertTrue(explicit_empty.can_proceed)
        self.assertEqual(explicit_empty.selection.offered_tool_names, [])
        self.assertIsNone(explicit_empty.selection.active_profile_id)

    def test_unknown_profile_is_a_structured_preflight_rejection(self) -> None:
        result = build_tool_preflight(
            ToolPreflightRequest(
                agent="apex",
                tool_profile_id="missing_profile",
            )
        )
        self.assertFalse(result.can_proceed)
        self.assertEqual(result.selection.rejected_tools[0].code, "profile-invalid")

    def test_namespaced_catalog_groups_do_not_collide(self) -> None:
        catalog = build_tool_catalog("apex", model_id="z-ai/glm-5.3-flash")
        group_ids = {group.id for group in catalog.groups}
        self.assertTrue(all(group_id.startswith(("family:", "mcp:")) for group_id in group_ids))
        self.assertEqual(len(group_ids), len(catalog.groups))

    def test_custom_profile_persists_explicit_stale_references(self) -> None:
        with tempfile.TemporaryDirectory(prefix="apex_tool_profiles_") as directory:
            root = Path(directory)
            config_path = root / "config.json"
            local_path = root / "config.local.json"
            config_path.write_text(json.dumps({}), encoding="utf-8")
            store = RuntimeSettingsStore(
                config_path=config_path,
                local_config_path=local_path,
            )
            profile = ToolProfile(
                id="stale_research",
                name="Stale Research",
                description="Keeps a missing tool reference.",
                tool_names=("missing_mcp_tool",),
            )
            snapshot = store.apply_patch(
                SettingsPatch(
                    tool_profiles=ToolProfilesPatch(custom_profiles=[profile])
                )
            )
            self.assertEqual(
                snapshot.tool_profiles.custom_profiles[0].tool_names,
                ("missing_mcp_tool",),
            )
            persisted = json.loads(local_path.read_text(encoding="utf-8"))
            self.assertEqual(
                persisted["tool_profiles"]["custom_profiles"][0]["tool_names"],
                ["missing_mcp_tool"],
            )

    def test_profile_only_custom_selection_keeps_stale_references_strict(self) -> None:
        self.enterContext(patch("core.agent.tool_catalog._native_availability", return_value=(True, None)))
        with tempfile.TemporaryDirectory(prefix="apex_tool_profile_resolution_") as directory:
            root = Path(directory)
            config_path = root / "config.json"
            local_path = root / "config.local.json"
            config_path.write_text(json.dumps({}), encoding="utf-8")
            store = RuntimeSettingsStore(
                config_path=config_path,
                local_config_path=local_path,
            )
            profile = ToolProfile(
                id="stale_custom",
                name="Stale Custom",
                tool_names=("search_apex_docs", "missing_mcp_tool"),
            )
            store.apply_patch(
                SettingsPatch(
                    tool_profiles=ToolProfilesPatch(custom_profiles=[profile])
                )
            )
            with patch(
                "core.agent.tool_profiles.get_settings_store",
                return_value=store,
            ):
                selection = resolve_selected_tools(
                    "apex",
                    None,
                    tool_profile_id="stale_custom",
                    model_id="z-ai/glm-5.3-flash",
                )
        self.assertEqual(
            selection.diagnostics.active_profile_id,
            "stale_custom",
        )
        self.assertIn("search_apex_docs", selection.diagnostics.offered_tool_names)
        self.assertEqual(selection.diagnostics.rejected_tool_names, ["missing_mcp_tool"])

    def test_profile_routes_edit_default_and_delete_saved_profiles(self) -> None:
        with tempfile.TemporaryDirectory(prefix="apex_tool_profile_routes_") as directory:
            root = Path(directory)
            config_path = root / "config.json"
            local_path = root / "config.local.json"
            config_path.write_text(json.dumps({}), encoding="utf-8")
            store = RuntimeSettingsStore(
                config_path=config_path,
                local_config_path=local_path,
            )
            with (
                patch(
                    "core.api.routers.cortex.get_settings_store",
                    return_value=store,
                ),
                patch(
                    "core.agent.tool_profiles.get_settings_store",
                    return_value=store,
                ),
            ):
                created = create_tool_profile(
                    ToolProfileCreateRequest(
                        name="Route Profile",
                        tool_names=["missing_mcp_tool"],
                    )
                )
                self.assertTrue(
                    any(profile.id == "route_profile" for profile in created.profiles)
                )
                update_tool_profile(
                    "route_profile",
                    ToolProfileUpdateRequest(name="Renamed Route Profile"),
                )
                defaults = set_tool_profile_default(
                    ToolProfileDefaultRequest(
                        runtime="cloud",
                        profile_id="route_profile",
                    )
                )
                self.assertEqual(
                    defaults.default_profile_by_runtime["cloud"],
                    "route_profile",
                )
                deleted = delete_tool_profile("route_profile")
                self.assertNotIn(
                    "route_profile",
                    {profile.id for profile in deleted.profiles},
                )

    def test_profile_mutations_normalize_names_and_return_stable_ids(self) -> None:
        with tempfile.TemporaryDirectory(prefix="apex_tool_profile_normalize_") as directory:
            root = Path(directory)
            config_path = root / "config.json"
            local_path = root / "config.local.json"
            config_path.write_text(json.dumps({}), encoding="utf-8")
            store = RuntimeSettingsStore(
                config_path=config_path,
                local_config_path=local_path,
            )
            store.apply_patch(SettingsPatch(features={"calendar": True}))
            with (
                patch(
                    "core.api.routers.cortex.get_settings_store",
                    return_value=store,
                ),
                patch(
                    "core.agent.tool_profiles.get_settings_store",
                    return_value=store,
                ),
            ):
                first = create_tool_profile(
                    ToolProfileCreateRequest(
                        id="explicit_one",
                        name="  Shared   Display   Name  ",
                        tool_names=[" get_upcoming_calendar_events ", "get_upcoming_calendar_events", ""],
                    )
                )
                second = create_tool_profile(
                    ToolProfileCreateRequest(
                        id="explicit_two",
                        name="Shared Display Name",
                        tool_names=["search_apex_docs"],
                    )
                )
                resolved_dynamic_names = resolve_profile_names(
                    "all_allowed",
                    available_names={
                        "get_upcoming_calendar_events",
                        "search_apex_docs",
                    },
                )
                dynamic_snapshot = create_tool_profile(
                    ToolProfileCreateRequest(
                        id="dynamic_snapshot",
                        name="Resolved Dynamic Snapshot",
                        tool_names=resolved_dynamic_names,
                    )
                )
                self.assertEqual(first.affected_profile_id, "explicit_one")
                self.assertEqual(second.affected_profile_id, "explicit_two")
                self.assertEqual(dynamic_snapshot.affected_profile_id, "dynamic_snapshot")
                self.assertEqual(
                    next(
                        profile
                        for profile in dynamic_snapshot.profiles
                        if profile.id == "dynamic_snapshot"
                    ).tool_names,
                    resolved_dynamic_names,
                )
                self.assertEqual(
                    {
                        profile.id: profile.name
                        for profile in second.profiles
                        if profile.id in {"explicit_one", "explicit_two"}
                    },
                    {
                        "explicit_one": "Shared Display Name",
                        "explicit_two": "Shared Display Name",
                    },
                )
                with self.assertRaises(HTTPException) as duplicate:
                    create_tool_profile(
                        ToolProfileCreateRequest(
                            id="explicit_one",
                            name="Different Name",
                        )
                    )
                self.assertEqual(duplicate.exception.status_code, 409)
                with self.assertRaises(HTTPException) as blank:
                    create_tool_profile(ToolProfileCreateRequest(name="   "))
                self.assertEqual(blank.exception.status_code, 422)

                updated = update_tool_profile(
                    "explicit_one",
                    ToolProfileUpdateRequest(
                        name="  Updated   Name ",
                        tool_names=[" get_upcoming_calendar_events ", "missing_tool"],
                    ),
                )
                self.assertEqual(updated.affected_profile_id, "explicit_one")
                updated_profile = next(
                    profile
                    for profile in updated.profiles
                    if profile.id == "explicit_one"
                )
                self.assertEqual(updated_profile.name, "Updated Name")
                self.assertEqual(
                    updated_profile.tool_names,
                    ["get_upcoming_calendar_events", "missing_tool"],
                )

                with self.assertRaises(HTTPException) as blank_update:
                    update_tool_profile(
                        "explicit_one",
                        ToolProfileUpdateRequest(name="\t \n"),
                    )
                self.assertEqual(blank_update.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
