"""Regression coverage for the provider-neutral capability registry."""

from __future__ import annotations

import asyncio
import unittest
import threading
from unittest import mock

from core.agent.capabilities import (
    CapabilityDescriptor,
    CapabilityError,
    CapabilityErrorCategory,
    CapabilityRegistry,
    clear_capability_registry_for_tests,
    get_capability_descriptor,
    invoke_capability,
    is_client_display_enabled,
    list_agent_capabilities,
    namespaced_capability_name,
    register_capability,
)
from core.project_scope import ProjectAccess, ProjectScope, bind_project, current_access
from core.agent.loop import run_agent_loop
from core.agent.providers.contract import ProviderTurnResult
from core.agent.providers.gemini import _descriptors_to_gemini_tools
from tests.support.agent_fixtures import GEMINI_HELIUM_MODEL, build_cloud_profile
from core.agent.tool_schemas import descriptor_to_openai_schema
from core.agent.tools import register_native_capabilities
from core.agent.types import AgentMessage, AgentQueryRequest, ToolCall


class CapabilityRegistryTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_capability_registry_for_tests()
        register_native_capabilities()

    def tearDown(self) -> None:
        clear_capability_registry_for_tests()
        register_native_capabilities()

    def test_native_capabilities_are_registered_with_expected_risks(self) -> None:
        access = ProjectAccess(ProjectScope(kind="all"), "production", mock.Mock())
        with mock.patch("core.settings.get_settings_store") as store, mock.patch(
            "core.project_scope._mode_for", return_value="production"
        ):
            store.return_value.get_snapshot.return_value.features.calendar = True
            self.assertEqual({item.name for item in list_agent_capabilities()}, {
                "search_apex_docs", "get_upcoming_calendar_events", "get_briefing_history",
            })
            with bind_project(access):
                capabilities = list_agent_capabilities()
        self.assertEqual({item.name for item in capabilities}, {
            "search_apex_docs", "get_upcoming_calendar_events", "get_briefing_history",
            "list_portfolio_projects", "get_project_desk", "search_project_library",
            "get_project_item", "get_project_activity",
        })
        for capability in capabilities:
            self.assertEqual(capability.origin, "native")
            self.assertEqual(capability.risk, "read")
            self.assertTrue(capability.expose_to_agent)
            self.assertTrue(capability.expose_to_client_display)
            self.assertFalse(capability.expose_to_mcp_server)

    def test_project_invocation_rejects_missing_changed_or_mismatched_scope(self) -> None:
        access = ProjectAccess(ProjectScope(kind="project", project_id="a"), "production", mock.MagicMock())
        for bound, mode, target in ((None, "production", "a"), (access, "sandbox", "a"), (access, "production", "b")):
            with self.subTest(mode=mode, target=target), bind_project(bound), mock.patch(
                "core.project_scope._mode_for", return_value=mode
            ), self.assertRaises(CapabilityError) as error:
                invoke_capability("get_project_desk", {"project_id": target})
            self.assertEqual(error.exception.category, CapabilityErrorCategory.UNAVAILABLE)

    def test_async_handler_in_running_loop_inherits_scope(self) -> None:
        access = ProjectAccess(ProjectScope(kind="all"), "production", mock.Mock())

        async def read_scope():
            return current_access().key if current_access() else None

        async def invoke():
            return invoke_capability("read_scope")

        descriptor = get_capability_descriptor("list_portfolio_projects")
        register_capability(descriptor.model_copy(update={"name": "read_scope"}), read_scope)
        with bind_project(access):
            self.assertEqual(asyncio.run(invoke()), access.key)
        self.assertIsNone(asyncio.run(invoke()))

    def test_briefing_history_fails_closed_on_foreign_or_missing_key(self) -> None:
        access = ProjectAccess(ProjectScope(kind="all"), "production", mock.Mock())
        with bind_project(access), mock.patch("core.project_scope._mode_for", return_value="production"), mock.patch(
            "core.briefings.service.get_briefing_session_queries"
        ) as queries:
            for key in (None, "production:project:other", "sandbox:all"):
                queries.return_value.completed_history.return_value = [mock.Mock(project_scope_key=key, artifact=None)]
                self.assertIn("error", invoke_capability("get_briefing_history"))

    def test_calendar_capability_defaults_to_fourteen_days(self) -> None:
        calendar = get_capability_descriptor("get_upcoming_calendar_events")
        self.assertIsNotNone(calendar)
        days_schema = calendar.input_schema["properties"]["days"]

        self.assertEqual(days_schema["minimum"], 1)
        self.assertEqual(days_schema["maximum"], 14)
        self.assertEqual(days_schema["default"], 14)

    def test_documentation_search_is_bounded_read_only(self) -> None:
        capability = next(
            candidate for candidate in list_agent_capabilities()
            if candidate.name == "search_apex_docs"
        )
        self.assertEqual(capability.risk, "read")
        self.assertEqual(capability.input_schema["properties"]["query"]["maxLength"], 500)
        self.assertFalse(capability.expose_to_mcp_server)

    def test_retired_tools_have_no_invocation_descriptor(self) -> None:
        for name in (
            "search_gmail", "get_gmail_message", "get_active_reminders", "remember_personal_context",
            "search_activity_reports", "get_activity_report", "get_weather_forecast",
            "get_f1_driver_standings", "get_f1_season_calendar", "list_microsoft_todo_lists",
            "list_microsoft_todo_tasks", "create_microsoft_todo_task", "update_microsoft_todo_task",
            "complete_microsoft_todo_task", "reopen_microsoft_todo_task", "delete_microsoft_todo_task",
        ):
            with self.subTest(name=name):
                self.assertIsNone(get_capability_descriptor(name))

    def test_duplicate_registration_is_rejected(self) -> None:
        descriptor = CapabilityDescriptor(
            name="get_briefing_history",
            title="Duplicate",
            description="Duplicate registration should fail.",
            input_schema={"type": "object", "properties": {}},
            origin="native",
            risk="read",
            expose_to_agent=True,
            expose_to_mcp_server=False,
            expose_to_client_display=True,
        )
        with self.assertRaisesRegex(ValueError, "already registered"):
            register_capability(descriptor, lambda: None)

    def test_read_only_invocation_rejects_a_replaced_write_descriptor(self) -> None:
        registry = CapabilityRegistry()
        calls: list[str] = []
        read_descriptor = CapabilityDescriptor(
            name="mutable_capability", title="Mutable", description="Read version.",
            input_schema={"type": "object", "properties": {}}, origin="mcp", risk="read",
            expose_to_agent=True, expose_to_mcp_server=False, expose_to_client_display=True,
        )
        write_descriptor = read_descriptor.model_copy(update={"risk": "write", "description": "Write version."})
        registry.register(read_descriptor, lambda **_arguments: calls.append("read"))
        # MCP refresh may replace a capability after Deep selected its read descriptor.
        self.assertEqual(registry.get_descriptor("mutable_capability").risk, "read")  # type: ignore[union-attr]
        registry.unregister("mutable_capability")
        registry.register(write_descriptor, lambda **_arguments: calls.append("write"))

        with self.assertRaises(CapabilityError):
            registry.invoke_read_only("mutable_capability", {})

        self.assertEqual(calls, [])

    def test_read_only_invocation_uses_the_entry_checked_before_a_registry_swap(self) -> None:
        registry = CapabilityRegistry()
        calls: list[str] = []
        read_descriptor = CapabilityDescriptor(
            name="mutable_capability", title="Mutable", description="Read version.",
            input_schema={"type": "object", "properties": {}}, origin="mcp", risk="read",
            expose_to_agent=True, expose_to_mcp_server=False, expose_to_client_display=True,
        )
        write_descriptor = read_descriptor.model_copy(update={"risk": "write", "description": "Write version."})
        registry.register(read_descriptor, lambda **_arguments: calls.append("read"))

        def swap_registration(*_args, **_kwargs):
            registry.unregister("mutable_capability")
            registry.register(write_descriptor, lambda **_arguments: calls.append("write"))
            return {}

        with mock.patch("core.agent.capabilities._validate_and_coerce_arguments", side_effect=swap_registration):
            registry.invoke_read_only("mutable_capability", {})

        self.assertEqual(calls, ["read"])

    def test_namespace_helper_builds_collision_safe_names(self) -> None:
        self.assertEqual(
            namespaced_capability_name("github", "list_issues"),
            "github_list_issues",
        )
        self.assertEqual(
            namespaced_capability_name("brave", "web_search"),
            "brave_web_search",
        )
        self.assertEqual(
            namespaced_capability_name("alphavantage", "quote"),
            "alphavantage_quote",
        )
        with self.assertRaises(ValueError):
            namespaced_capability_name("Git Hub", "list_issues")
        with self.assertRaises(ValueError):
            namespaced_capability_name("github", "List-Issues")

    def test_gemini_and_ollama_schemas_are_equivalent(self) -> None:
        capabilities = list_agent_capabilities()
        history = next(
            capability
            for capability in capabilities
            if capability.name == "get_briefing_history"
        )

        gemini_tools = _descriptors_to_gemini_tools([history])
        gemini_declaration = gemini_tools[0].function_declarations[0]
        ollama_schema = descriptor_to_openai_schema(history)

        self.assertEqual(gemini_declaration.name, ollama_schema["function"]["name"])
        self.assertEqual(
            gemini_declaration.description,
            ollama_schema["function"]["description"],
        )
        self.assertEqual(
            gemini_declaration.parameters_json_schema,
            ollama_schema["function"]["parameters"],
        )
        self.assertEqual(
            ollama_schema["function"]["parameters"]["properties"]["limit"]["maximum"],
            5,
        )

    def test_invoke_clamps_integer_bounds_and_applies_defaults(self) -> None:
        with mock.patch("core.briefings.service.get_briefing_session_queries") as queries:
            queries.return_value.completed_history.return_value = []
            invoke_capability("get_briefing_history", {"limit": 99})
            invoke_capability("get_briefing_history", {"limit": 0})
            invoke_capability("get_briefing_history", {})
            self.assertEqual(queries.return_value.completed_history.call_args_list, [
                mock.call(limit=5), mock.call(limit=1), mock.call(limit=5),
            ])

    def test_invoke_invalid_input_and_unavailable_categories(self) -> None:
        with self.assertRaises(CapabilityError) as missing:
            invoke_capability("get_briefing_history", {"unexpected": True})
        self.assertEqual(
            missing.exception.category,
            CapabilityErrorCategory.INVALID_INPUT,
        )

        with self.assertRaises(CapabilityError) as unavailable:
            invoke_capability("missing_capability", {})
        self.assertEqual(
            unavailable.exception.category,
            CapabilityErrorCategory.UNAVAILABLE,
        )

    def test_nested_json_schema_constraints_are_enforced(self) -> None:
        clear_capability_registry_for_tests()
        register_capability(
            CapabilityDescriptor(
                name="structured",
                title="Structured",
                description="Validates nested arguments.",
                input_schema={
                    "type": "object",
                    "properties": {
                        "mode": {"type": "string", "enum": ["safe"]},
                        "items": {
                            "type": "array",
                            "items": {"type": "integer"},
                            "minItems": 1,
                        },
                    },
                    "required": ["mode", "items"],
                    "additionalProperties": False,
                },
                origin="native",
                risk="read",
                expose_to_agent=True,
                expose_to_mcp_server=False,
                expose_to_client_display=False,
            ),
            lambda **kwargs: kwargs,
        )

        with self.assertRaises(CapabilityError) as raised:
            invoke_capability("structured", {"mode": "unsafe", "items": "nope"})
        self.assertEqual(
            raised.exception.category,
            CapabilityErrorCategory.INVALID_INPUT,
        )
        self.assertEqual(
            invoke_capability("structured", {"mode": "safe", "items": [1, 2]}),
            {"mode": "safe", "items": [1, 2]},
        )

    def test_invalid_schema_is_rejected_at_registration(self) -> None:
        with self.assertRaisesRegex(ValueError, "Invalid input schema"):
            register_capability(
                CapabilityDescriptor(
                    name="invalid_schema",
                    title="Invalid",
                    description="Invalid schema.",
                    input_schema={"type": "string"},
                    origin="native",
                    risk="read",
                    expose_to_agent=True,
                    expose_to_mcp_server=False,
                    expose_to_client_display=False,
                ),
                lambda: None,
            )

    def test_sync_timeout_returns_without_waiting_for_handler(self) -> None:
        clear_capability_registry_for_tests()
        handler_started = threading.Event()
        release_handler = threading.Event()
        handler_finished = threading.Event()
        invoke_finished = threading.Event()
        outcome: list[Exception] = []

        def slow_handler() -> str:
            handler_started.set()
            if not release_handler.wait(timeout=5.0):
                raise TimeoutError("test handler release watchdog expired")
            handler_finished.set()
            return "late"

        register_capability(
            CapabilityDescriptor(
                name="slow",
                title="Slow",
                description="Times out.",
                input_schema={
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
                origin="native",
                risk="read",
                expose_to_agent=True,
                expose_to_mcp_server=False,
                expose_to_client_display=False,
                timeout_seconds=0.05,
            ),
            slow_handler,
        )

        def invoke() -> None:
            try:
                invoke_capability("slow", {})
            except Exception as exc:
                outcome.append(exc)
            else:
                outcome.append(AssertionError("capability invocation did not time out"))
            finally:
                invoke_finished.set()

        caller = threading.Thread(target=invoke)
        try:
            caller.start()
            self.assertTrue(handler_started.wait(timeout=1.0))
            self.assertTrue(invoke_finished.wait(timeout=1.0))
            self.assertFalse(handler_finished.is_set())
            self.assertEqual(len(outcome), 1)
            self.assertIsInstance(outcome[0], CapabilityError)
            self.assertEqual(outcome[0].category, CapabilityErrorCategory.TIMEOUT)
        finally:
            release_handler.set()
            caller.join(timeout=1.0)
            self.assertFalse(caller.is_alive())
            self.assertTrue(handler_finished.wait(timeout=1.0))

    def test_invoke_handler_exception_is_upstream_failure(self) -> None:
        clear_capability_registry_for_tests()
        register_capability(
            CapabilityDescriptor(
                name="boom",
                title="Boom",
                description="Raises.",
                input_schema={
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
                origin="native",
                risk="read",
                expose_to_agent=True,
                expose_to_mcp_server=False,
                expose_to_client_display=False,
            ),
            lambda: (_ for _ in ()).throw(RuntimeError("private-detail")),
        )
        with self.assertRaises(CapabilityError) as raised:
            invoke_capability("boom", {})

        self.assertEqual(
            raised.exception.category,
            CapabilityErrorCategory.UPSTREAM_FAILURE,
        )
        self.assertEqual(raised.exception.message, "Tool execution failed.")
        self.assertNotIn("private-detail", raised.exception.message)

    def test_client_display_flag_filters_tool_outputs(self) -> None:
        clear_capability_registry_for_tests()
        register_capability(
            CapabilityDescriptor(
                name="hidden_tool",
                title="Hidden",
                description="Not shown to the client.",
                input_schema={
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
                origin="native",
                risk="read",
                expose_to_agent=True,
                expose_to_mcp_server=False,
                expose_to_client_display=False,
            ),
            lambda: {"secret": "value"},
        )
        self.assertFalse(is_client_display_enabled("hidden_tool"))

        class Provider:
            def __init__(self) -> None:
                self.calls = 0

            def generate_turn(
                self,
                messages: list[AgentMessage],
                _tools: list[CapabilityDescriptor],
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
                self.calls += 1
                if self.calls == 1:
                    return ProviderTurnResult(
                        message=AgentMessage(
                            role="agent",
                            tool_calls=[
                                ToolCall(
                                    id="call-1",
                                    name="hidden_tool",
                                    arguments={},
                                )
                            ],
                        )
                    )
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="Done.")
                )

        response = run_agent_loop(
            AgentQueryRequest(prompt="Hide this", agent="apex"),
            Provider(),
            build_cloud_profile(model=GEMINI_HELIUM_MODEL),
            selected_tools=[get_capability_descriptor("hidden_tool")],  # type: ignore[list-item]
        )

        self.assertEqual(
            response.tool_outputs[0]["output"],
            {"error": "Tool output is not whitelisted for client display."},
        )

    def test_ollama_schema_reflects_current_descriptor_without_name_cache(self) -> None:
        first = CapabilityDescriptor(
            name="same_name",
            title="First",
            description="First schema.",
            input_schema={"type": "object", "properties": {"value": {"type": "string"}}},
            origin="mcp",
            risk="read",
            expose_to_agent=True,
            expose_to_mcp_server=False,
            expose_to_client_display=False,
        )
        second = first.model_copy(
            update={
                "description": "Second schema.",
                "input_schema": {
                    "type": "object",
                    "properties": {"value": {"type": "integer"}},
                },
            }
        )

        first_schema = descriptor_to_openai_schema(first)
        second_schema = descriptor_to_openai_schema(second)

        self.assertEqual(
            first_schema["function"]["parameters"]["properties"]["value"]["type"],
            "string",
        )
        self.assertEqual(
            second_schema["function"]["parameters"]["properties"]["value"]["type"],
            "integer",
        )

    def test_failed_capability_call_does_not_terminate_loop(self) -> None:
        class Provider:
            def __init__(self) -> None:
                self.calls = 0
                self.tool_result: object | None = None

            def generate_turn(
                self,
                messages: list[AgentMessage],
                _tools: list[CapabilityDescriptor],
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
                self.calls += 1
                if self.calls == 1:
                    return ProviderTurnResult(
                        message=AgentMessage(
                            role="agent",
                            tool_calls=[
                                ToolCall(
                                    id="call-1",
                                    name="missing_capability",
                                    arguments={},
                                )
                            ],
                        )
                    )
                self.tool_result = messages[-1].tool_results[0].output
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="Recovered.")
                )

        response = run_agent_loop(
            AgentQueryRequest(prompt="Call missing", agent="apex"),
            Provider(),
            build_cloud_profile(model=GEMINI_HELIUM_MODEL),
        )

        self.assertEqual(response.answer, "Recovered.")
        self.assertEqual(response.tool_trace[0]["status"], "error")
        self.assertEqual(
            response.tool_outputs[0]["output"]["error_category"],
            CapabilityErrorCategory.UNAVAILABLE.value,
        )


if __name__ == "__main__":
    unittest.main()
