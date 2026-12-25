"""Regression coverage for the DEMO_MODE assistant fixture."""

from __future__ import annotations

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import mock

from core.agent.model_catalog import get_model_profile
from core.agent.types import AgentQueryRequest
from core.api.demo import load_mock_agent_responses, run_demo_agent_query


class DemoAssistantTests(unittest.TestCase):
    def test_comparison_prompts_do_not_simulate_retired_briefing_history(self) -> None:
        model = "z-ai/glm-5.3-flash"
        for prompt in ("changes", "compare"):
            with self.subTest(prompt=prompt):
                response = run_demo_agent_query(
                    AgentQueryRequest(prompt=prompt, model_id=model),
                    model_profile=get_model_profile(model), resolved_effort=None,
                )
                self.assertFalse(response.tool_trace)
                self.assertFalse(response.tool_outputs)

    def test_demo_assistant_is_read_from_runtime_resource_path(self) -> None:
        with TemporaryDirectory() as temp_dir:
            assistant = Path(temp_dir) / "core" / "mock" / "assistant.json"
            assistant.parent.mkdir(parents=True)
            assistant.write_text(
                '{"responses": [], "fallback": {"answer": "fallback", "tool_trace": []}}',
                encoding="utf-8",
            )
            with mock.patch(
                "core.api.demo.get_runtime_paths",
                return_value=SimpleNamespace(demo_assistant_path=assistant),
            ):
                responses, fallback = load_mock_agent_responses()

        self.assertEqual(responses, [])
        self.assertEqual(fallback["answer"], "fallback")
