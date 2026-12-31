"""Project consent at the model and network boundaries."""

import sqlite3
import unittest
from itertools import product
from types import SimpleNamespace
from unittest.mock import Mock, patch

from openai import APIConnectionError

from core.agent.capabilities import CapabilityError, CapabilityDescriptor, list_agent_capabilities, get_capability_descriptor, invoke_read_only_capability
from core.agent.loop import run_agent_loop
from core.agent.providers.gemini import GeminiProvider
from core.agent.providers.gemini_models import GeminiModelProfile
from core.agent.providers.openrouter import OpenRouterProvider
from core.agent.types import AgentMessage, AgentQueryRequest
from core.api.cortex import query_agent
from core.context import ContextBundle
from core.portfolio.models import PortfolioEnrollment, PortfolioProjectPatch
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectScope, admit_project, bind_project
from tests.support.agent_fixtures import GEMINI_HELIUM_MODEL, build_cloud_profile


class ProjectProviderPrivacyTests(unittest.TestCase):
    def setUp(self):
        store = self.enterContext(patch("core.settings.get_settings_store"))
        self.settings = store.return_value.get_snapshot.return_value.ask_apex
        self.settings.sandbox_mode = False
        self.settings.cloud.hosted_tools.google_search = True
        self.settings.cloud.hosted_tools.google_maps = True
        self.messages = [AgentMessage(role="user", content="private pin")]
        self.search = CapabilityDescriptor(
            name="demo_echo", title="Echo", description="Echo", origin="mcp",
            risk="read", input_schema={"type": "object", "properties": {}},
            expose_to_agent=True, expose_to_mcp_server=False, expose_to_client_display=False,
        )
        self.gemini = GeminiModelProfile(
            display_name="Gemini", api_model="gemini", thinking_level="low",
            system_instruction="", hosted_tools=frozenset({"google_search", "google_maps"}),
        )

    def scope(self, cloud, search):
        self.settings.allow_project_cloud = cloud
        self.settings.allow_project_search = search
        portfolio = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(portfolio.close)
        return bind_project(admit_project(ProjectScope(kind="all"), portfolio))

    def test_query_rejects_cloud_before_preparing_history(self):
        with (
            self.scope(False, True),
            patch("core.api.cortex.get_settings_store") as settings,
            patch("core.api.cortex._prepare_agent_payload") as prepare,
            patch("core.api.cortex.model_has_credentials", return_value=True),
            patch("core.api.cortex._execute_agent_turn") as execute,
        ):
            settings.return_value.get_snapshot.return_value.agent_display_name = "Lynx"
            with self.assertRaises(PermissionError):
                query_agent(AgentQueryRequest(
                    model_id=GEMINI_HELIUM_MODEL, prompt="continue", history=self.messages,
                ))
            prepare.assert_not_called()
            execute.assert_not_called()

    def test_preparing_prompt_does_not_replay_attached_sources(self):
        from core.project_scope import current_access
        from core.api.cortex import _request_context, authorize_project_turn, resolve_query_model
        with self.scope(True, False):
            access = current_access()
            check = Mock(return_value=True)
            access.guard(check)
            resolve_query_model("apex", GEMINI_HELIUM_MODEL)
            authorize_project_turn(access, "cloud")
            _request_context(access, "", True)
            check.assert_not_called()

    def test_cancellation_during_source_check_prevents_both_transports(self):
        from core.agent.loop import ExecutionCancelled
        from core.project_scope import current_access
        for kind in ("gemini", "openrouter"):
            with (
                self.subTest(kind=kind), self.scope(True, False),
                patch("core.agent.providers.gemini.genai.Client") as gemini,
                patch("core.agent.providers.openrouter.OpenAI") as router,
            ):
                control = Mock()
                control.remaining_seconds.return_value = 10
                def cancel():
                    control.before_provider_attempt.side_effect = ExecutionCancelled()
                    return True
                current_access().guard(cancel)
                provider, profile = ((GeminiProvider("fixture"), self.gemini) if kind == "gemini"
                                     else (OpenRouterProvider("fixture"), build_cloud_profile()))
                with self.assertRaises(ExecutionCancelled):
                    provider.generate_turn(self.messages, [], profile, execution_control=control)
                gemini.return_value.models.generate_content_stream.assert_not_called()
                router.return_value.chat.completions.create.assert_not_called()

    def test_scoped_provider_payloads(self):
        router = build_cloud_profile()
        for cloud, search in product((False, True), repeat=2):
            with (
                self.subTest(cloud=cloud, search=search),
                self.scope(cloud, search),
                patch("core.agent.providers.gemini.genai.Client") as gemini,
                patch("core.agent.providers.openrouter.OpenAI") as openai,
            ):
                tools = [self.search, self.search.model_copy(update={"name": "demo_write", "risk": "write"})]
                expected = ["list_projects", "read_desk", "search_library", "read_item", "read_activity"]
                tools.extend(list_agent_capabilities())
                tools.append(tools[-1].model_copy(update={"origin": "mcp"}))

                stream = gemini.return_value.models.generate_content_stream
                create = openai.return_value.chat.completions.create
                part = SimpleNamespace(text="ok", function_call=None)
                stream.return_value = [SimpleNamespace(candidates=[
                    SimpleNamespace(content=SimpleNamespace(parts=[part]))
                ])]
                create.return_value = [{"choices": [{"delta": {"content": "ok"}}]}]
                if not cloud:
                    with self.assertRaises(PermissionError):
                        GeminiProvider("fixture").generate_turn(self.messages, tools, self.gemini)
                    with self.assertRaises(PermissionError):
                        OpenRouterProvider("fixture").generate_turn(self.messages, tools, router)
                    stream.assert_not_called()
                    create.assert_not_called()
                    continue

                GeminiProvider("fixture").generate_turn(self.messages, tools, self.gemini)
                self.assertIn("private pin", str(stream.call_args.kwargs["contents"]))
                offered = stream.call_args.kwargs["config"].tools or []
                self.assertEqual(any(t.google_search is not None for t in offered), False)
                self.assertEqual(any(t.google_maps is not None for t in offered), False)
                self.assertEqual([f.name for t in offered for f in t.function_declarations or []], expected)
                OpenRouterProvider("fixture").generate_turn(self.messages, tools, router)
                request = create.call_args.kwargs
                self.assertIn("private pin", str(request["messages"]))
                self.assertEqual([t["function"]["name"] for t in request.get("tools", [])], expected)

    def test_unscoped_transports_ignore_project_and_hosted_tools(self):
        with (
            bind_project(None),
            patch("core.agent.providers.gemini.genai.Client") as gemini,
            patch("core.agent.providers.openrouter.OpenAI") as router,
        ):
            tools = [get_capability_descriptor("list_projects"), self.search]
            stream = gemini.return_value.models.generate_content_stream
            part = SimpleNamespace(text="ok", function_call=None)
            stream.return_value = [SimpleNamespace(candidates=[
                SimpleNamespace(content=SimpleNamespace(parts=[part]))
            ])]
            create = router.return_value.chat.completions.create
            create.return_value = [{"choices": [{"delta": {"content": "ok"}}]}]
            GeminiProvider("fixture").generate_turn(self.messages, tools, self.gemini)
            OpenRouterProvider("fixture").generate_turn(self.messages, tools, build_cloud_profile())
            self.assertFalse(stream.call_args.kwargs["config"].tools)
            self.assertNotIn("tools", create.call_args.kwargs)

    def test_gemini_cloud_revocation_blocks_unary_fallback(self):
        def empty_stream(**kwargs):
            self.settings.allow_project_cloud = False
            part = SimpleNamespace(text="", function_call=None)
            return [SimpleNamespace(candidates=[SimpleNamespace(
                content=SimpleNamespace(parts=[part]), finish_reason=SimpleNamespace(name="STOP"),
            )])]

        with self.scope(True, True), patch("core.agent.providers.gemini.genai.Client") as client:
            models = client.return_value.models
            models.generate_content_stream.side_effect = empty_stream
            with self.assertRaises(PermissionError):
                GeminiProvider("fixture").generate_turn(self.messages, [], self.gemini)
            models.generate_content_stream.assert_called_once()
            models.generate_content.assert_not_called()

    def test_openrouter_rechecks_cloud_after_retry_wait(self):
        control = Mock()
        control.remaining_seconds.return_value = 60
        control.wait_retry.side_effect = lambda delay: setattr(self.settings, "allow_project_cloud", False)
        with self.scope(True, False), patch("core.agent.providers.openrouter.OpenAI") as client:
            create = client.return_value.chat.completions.create
            create.side_effect = APIConnectionError(request=Mock())
            with self.assertRaises(PermissionError):
                OpenRouterProvider("fixture").generate_turn(
                    self.messages, [], build_cloud_profile(), execution_control=control,
                )
            control.wait_retry.assert_called_once()
            create.assert_called_once()

    def test_all_projects_retry_revalidates_cached_contributors_without_schemas(self):
        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        project = store.enroll("production", PortfolioEnrollment(name="Sample", repository="example/sample"))
        self.settings.allow_project_cloud = True
        control = Mock()
        control.remaining_seconds.return_value = 60
        control.wait_retry.side_effect = lambda delay: store.update(
            "production", project.id, PortfolioProjectPatch(tracked=False),
        )
        with (
            bind_project(admit_project(ProjectScope(kind="all"), store)),
            patch("core.agent.providers.openrouter.OpenAI") as client,
        ):
            result = invoke_read_only_capability("list_projects")
            self.assertEqual([row["project_id"] for row in result["projects"]], [project.id])
            create = client.return_value.chat.completions.create
            create.side_effect = APIConnectionError(request=Mock())
            with self.assertRaises(PermissionError):
                OpenRouterProvider("fixture").generate_turn(
                    [AgentMessage(role="user", content=str(result))], [], build_cloud_profile(),
                    execution_control=control,
                )
            create.assert_called_once()
            with self.assertRaises(CapabilityError) as denied:
                invoke_read_only_capability("list_projects")
            self.assertEqual(denied.exception.category.value, "unavailable")

    def test_cloud_revocation_after_tool_result_prevents_followup(self):
        def dispatch(name, arguments):
            self.settings.allow_project_cloud = False
            return "private tool result"

        with self.scope(True, True), patch("core.agent.providers.openrouter.OpenAI") as client:
            create = client.return_value.chat.completions.create
            create.return_value = [{"choices": [{"delta": {"tool_calls": [{
                "index": 0, "id": "read", "function": {"name": "list_projects", "arguments": "{}"},
            }]}}]}]
            response = run_agent_loop(
                AgentQueryRequest(prompt="search"), OpenRouterProvider("fixture"),
                build_cloud_profile(), selected_tools=[get_capability_descriptor("list_projects")], tools_dispatcher=dispatch,
            )
            self.assertFalse(self.settings.allow_project_cloud)
            self.assertTrue(response.error)
            create.assert_called_once()

    def test_cloud_only_query_sends_history_without_hosted_tool_instructions(self):
        with (
            self.scope(True, False),
            patch("core.api.cortex.get_settings_store") as store,
            patch("core.api.cortex.model_has_credentials", return_value=True),
            patch("core.api.cortex.record_cloud_request_success"),
            patch("core.api.cortex.DEMO_MODE", False),
            patch("core.agent.providers.gemini.genai.Client") as client,
        ):
            snapshot = store.return_value.get_snapshot.return_value
            snapshot.ask_apex = self.settings
            snapshot.agent_display_name = "Lynx"
            snapshot.user_designation = ""
            stream = client.return_value.models.generate_content_stream
            part = SimpleNamespace(text="ok", function_call=None)
            stream.return_value = [SimpleNamespace(candidates=[
                SimpleNamespace(content=SimpleNamespace(parts=[part]))
            ])]
            result = query_agent(AgentQueryRequest(
                model_id=GEMINI_HELIUM_MODEL, prompt="continue",
                history=[*self.messages, AgentMessage(role="agent", content="previous answer")],
                selected_tool_names=[],
            ), context_bundle=ContextBundle(rendered="unrelated personal context"))
            self.assertIsNone(result.error)
            request = stream.call_args.kwargs
            self.assertIn("private pin", str(request["contents"]))
            self.assertNotIn("unrelated personal context", str(request["contents"]))
            self.assertFalse(request["config"].tools)
            self.assertNotIn("google_search", request["config"].system_instruction)
            self.assertNotIn("google_maps", request["config"].system_instruction)
