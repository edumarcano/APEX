"""Unit tests verifying Gemini provider configuration and loop caps."""

from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from core.agent.catalog import build_provider_profile, resolve_effort
from core.agent.capabilities import CapabilityDescriptor
from core.agent.loop import run_agent_loop
from core.agent.model_catalog import get_model_profile
from core.agent.providers.gemini import GeminiProvider
from core.agent.providers.contract import ProviderTurnResult
from core.agent.types import AgentMessage, AgentQueryRequest, ToolCall
from core.config import CORTEX_RUNS_MAX_TOOL_CALLS, CORTEX_RUNS_MAX_MODEL_TURNS


def _concrete_profile(model_id: str):
    model_profile = get_model_profile(model_id)
    assert model_profile is not None
    native = resolve_effort(model_profile, None)
    return build_provider_profile(
        native_effort=native,
        model_id=model_id,
    )


class GeminiProviderTemperatureTests(unittest.TestCase):
    def test_cloud_agents_apply_quota_aware_loop_caps(self) -> None:
        for model_id in (
            "meta/muse-ember-1.1",
            "openai/gpt-6-luna",
            "gemini-helium",
            "z-ai/glm-5.3-flash",
        ):
            with self.subTest(model=model_id):
                profile = get_model_profile(model_id)
                assert profile is not None
                self.assertGreaterEqual(profile.max_tool_turns, 2)
                self.assertGreaterEqual(profile.max_tool_calls, profile.max_tool_turns)
                self.assertLessEqual(profile.max_tool_turns, CORTEX_RUNS_MAX_MODEL_TURNS)
                self.assertLessEqual(profile.max_tool_calls, CORTEX_RUNS_MAX_TOOL_CALLS)

    def test_parallel_batch_reserves_an_answer_and_rejects_final_calls(self) -> None:
        from core.agent.prompting import LOOKUP_BUDGET_INSTRUCTION
        from core.agent.tools import project_descriptor
        from core.project_scope import ProjectScope, admit_project, bind_project

        settings = self.enterContext(patch("core.project_scope._agent_settings"))
        settings.return_value.allow_project_cloud = True
        self.enterContext(bind_project(admit_project(ProjectScope(kind="all"), MagicMock())))
        profile = _concrete_profile("gemini-helium").model_copy(
            update={"max_tool_turns": 5, "max_tool_calls": 2}
        )
        calls = [
            ToolCall(id="allowed", name="list_projects", arguments={}),
            ToolCall(id="unoffered", name="read_desk", arguments={}),
            ToolCall(id="over", name="list_projects", arguments={}),
        ]
        provider = MagicMock()
        provider.generate_turn.return_value = ProviderTurnResult(
            message=AgentMessage(role="agent", tool_calls=calls)
        )
        dispatcher = MagicMock(return_value={"projects": []})
        control = MagicMock()
        response = run_agent_loop(
            AgentQueryRequest(prompt="What is waiting?", agent="apex"),
            provider, profile, tools_dispatcher=dispatcher,
            system_instruction_override="scope", execution_control=control,
            selected_tools=[project_descriptor("list_projects")],
        )
        dispatcher.assert_called_once_with("list_projects", {})
        self.assertEqual(control.before_tool.call_count, 2)
        self.assertIsNotNone(response.error)
        first, final = provider.generate_turn.call_args_list
        self.assertEqual(first.kwargs["system_instruction_override"], "scope")
        self.assertEqual(final.args[1], [])
        self.assertEqual(final.kwargs["system_instruction_override"],
                         "scope\n\n" + LOOKUP_BUDGET_INSTRUCTION)
        results = final.args[0][-2].tool_results
        self.assertEqual([result.id for result in results], [call.id for call in calls])
        self.assertEqual(results[1].output["error_category"], "unavailable")
        self.assertIn("error", results[2].output)

    def test_loop_leaves_a_final_answer_turn(self) -> None:
        profile = build_provider_profile(
            native_effort=None,
            model_id="gemini-helium",
        ).model_copy(update={"max_tool_turns": 2, "max_tool_calls": 1})
        from core.agent.tools import project_descriptor
        from core.project_scope import ProjectScope, admit_project, bind_project

        settings = self.enterContext(patch("core.project_scope._agent_settings"))
        settings.return_value.allow_project_cloud = True
        self.enterContext(bind_project(admit_project(ProjectScope(kind="all"), MagicMock())))
        descriptor = project_descriptor("list_projects")

        class Provider:
            def __init__(self) -> None:
                self.offered_tools: list[list[CapabilityDescriptor]] = []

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
                del system_instruction_override, execution_control, stream_observer, output_schema
                self.offered_tools.append(tools)
                if tools:
                    return ProviderTurnResult(
                        message=AgentMessage(
                            role="agent",
                            tool_calls=[
                                ToolCall(
                                    id="projects-1",
                                    name="list_projects",
                                    arguments={},
                                )
                            ],
                        )
                    )
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="Beacon is tracked.")
                )

        provider = Provider()
        dispatched: list[str] = []
        response = run_agent_loop(
            AgentQueryRequest(prompt="Which projects are tracked?", agent="apex"),
            provider,
            profile,
            tools_dispatcher=lambda name, _arguments: dispatched.append(name) or "Beacon",
            selected_tools=[descriptor],
        )

        self.assertEqual(response.answer, "Beacon is tracked.")
        self.assertIsNone(response.error)
        self.assertEqual(dispatched, ["list_projects"])
        self.assertEqual(provider.offered_tools, [[descriptor], []])

    @patch("core.agent.providers.gemini.genai.Client")
    def test_gemini_provider_config_omits_temperature(
        self, mock_client_cls: MagicMock
    ) -> None:
        """Verify GeminiProvider does not pass temperature to GenerateContentConfig."""
        mock_client = MagicMock()
        mock_client_cls.return_value = mock_client
        mock_part = MagicMock()
        mock_part.text = "Test response"
        mock_part.thought = False
        mock_part.function_call = None
        mock_candidate = MagicMock()
        mock_candidate.content.parts = [mock_part]
        mock_chunk = MagicMock()
        mock_chunk.candidates = [mock_candidate]
        mock_client.models.generate_content_stream.return_value = [mock_chunk]

        provider = GeminiProvider(api_key="test-api-key")
        profile = _concrete_profile("gemini-helium")
        messages = [AgentMessage(role="user", content="Hello")]

        provider.generate_turn(messages=messages, tools=[], profile=profile)

        mock_client.models.generate_content_stream.assert_called_once()
        _args, kwargs = mock_client.models.generate_content_stream.call_args
        config = kwargs["config"]
        self.assertFalse(hasattr(config, "temperature") and config.temperature is not None)
        self.assertEqual(kwargs["model"], "gemini-helium")


if __name__ == "__main__":
    unittest.main()
