"""Regression coverage for the DEMO_MODE assistant fixture."""

from __future__ import annotations

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import mock

from core.api.demo import load_mock_agent_responses


class DemoAssistantTests(unittest.TestCase):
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
