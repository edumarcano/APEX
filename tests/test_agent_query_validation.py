"""Validation and safety boundaries for APEX Agent queries."""

from __future__ import annotations

import unittest
from unittest import mock

from fastapi import HTTPException
from fastapi.testclient import TestClient

from tests.support import LOOPBACK_API_BASE_URL
from core.agent.model_catalog import get_model_profile
from core.agent.types import (
    AgentMessage,
    AgentQueryRequest,
    AgentQueryResponse,
    ToolSelectionDiagnostics,
)
from core.api.cortex import query_agent
from core.api.demo import run_demo_agent_query
from core.project_scope import ProjectAccess, ProjectScope, bind_project


class ModelSelectionTests(unittest.TestCase):
    def test_project_demo_uses_fixture_without_cloud_consent_or_provider_execution(self) -> None:
        access = ProjectAccess(ProjectScope(kind="all"), "demo", mock.Mock())
        with (
            mock.patch("core.config.DEMO_MODE", True),
            mock.patch("core.api.cortex.DEMO_MODE", True),
            mock.patch("core.api.cortex._execute_agent_turn") as execute,
            mock.patch("core.api.cortex.run_demo_agent_query", wraps=run_demo_agent_query) as fixture,
            bind_project(access),
        ):
            response = query_agent(AgentQueryRequest(
                prompt="Open PRs", model_id="z-ai/glm-5.3-flash", selected_tool_names=[],
            ))
        fixture.assert_called_once()
        execute.assert_not_called()
        self.assertTrue(response.answer)

    def test_retired_model_is_rejected_before_inference(self) -> None:
        with mock.patch("core.api.cortex.DEMO_MODE", False), mock.patch(
            "core.api.cortex.is_dev_mode", return_value=True
        ), mock.patch(
            "core.agent.catalog.is_dev_mode", return_value=True
        ), mock.patch("core.api.cortex.get_settings_store") as store_mock:
            store_mock.return_value.get_snapshot.return_value.ask_apex.enabled = True
            with self.assertRaises(HTTPException) as ctx:
                query_agent(
                    AgentQueryRequest(
                        prompt="hello",
                        agent="apex",
                        model_id="gemma-4-E2B-Q4_K_M.gguf",
                    )
                )
        self.assertEqual(ctx.exception.status_code, 400)

    def test_demo_metadata_uses_explicit_cloud_model_instead_of_saved_model(self) -> None:
        saved_cloud_model = get_model_profile("openai/gpt-6-luna")
        assert saved_cloud_model is not None
        settings = mock.Mock()
        settings.ask_apex.enabled = True
        settings.user_designation = ""
        settings.agent_display_name = ""
        with (
            mock.patch("core.api.cortex.DEMO_MODE", True),
            mock.patch("core.api.cortex.get_settings_store") as store_mock,
            mock.patch(
                "core.agent.catalog.resolve_selected_model_profile",
                return_value=saved_cloud_model,
            ),
            mock.patch(
                "core.api.cortex.resolve_selected_tools",
                return_value=mock.Mock(
                    failures=[],
                    descriptors=[],
                    diagnostics=ToolSelectionDiagnostics(),
                ),
            ),
        ):
            store_mock.return_value.get_snapshot.return_value = settings
            response = query_agent(
                AgentQueryRequest(
                    prompt="hello",
                    agent="apex",
                    model_id="gemini-helium",
                )
            )

        self.assertEqual(response.agent_used["configured_model"], "gemini-helium")
        self.assertEqual(response.agent_used["resolved_model"], "gemini-helium")
        self.assertEqual(response.agent_used["runtime"], "cloud")


class SandboxPolicyTests(unittest.TestCase):
    def test_unknown_agent_key_is_rejected(self) -> None:
        from core.api.app import app

        client = TestClient(app, base_url=LOOPBACK_API_BASE_URL, raise_server_exceptions=True)
        with mock.patch("core.api.cortex.is_dev_mode", return_value=False):
            response = client.post(
                "/api/v1/cortex/query",
                json={"prompt": "hello", "agent": "unknown"},
            )
            self.assertEqual(response.status_code, 404)

    def test_sandbox_cloud_model_rejects_production_history_and_uses_safe_tools(self) -> None:
        captured: dict[str, object] = {}
        selected_model = get_model_profile("openai/gpt-6-luna")
        assert selected_model is not None

        def capture_execution(payload, *_args, **kwargs):
            captured.update(
                {
                    "history": list(payload.history),
                    "tools": kwargs["selected_tools"],
                }
            )
            return AgentQueryResponse(answer="ok", agent_used={})

        ask_apex = mock.Mock()
        ask_apex.enabled = True
        ask_apex.sandbox_mode = True
        with (
            mock.patch("core.api.cortex.DEMO_MODE", False),
            mock.patch("core.api.cortex.is_dev_mode", return_value=True),
            mock.patch("core.api.cortex.get_settings_store") as store_mock,
            mock.patch(
                "core.api.cortex._execute_agent_turn", side_effect=capture_execution
            ),
            mock.patch(
                "core.api.cortex.resolve_selected_model_profile",
                return_value=selected_model,
            ),
            mock.patch(
                "core.agent.catalog.resolve_selected_model_profile",
                return_value=selected_model,
            ),
            mock.patch("core.api.cortex.model_has_credentials", return_value=True),
        ):
            snapshot = store_mock.return_value.get_snapshot.return_value
            snapshot.ask_apex = ask_apex
            snapshot.user_designation = ""
            snapshot.agent_display_name = ""
            query_agent(
                AgentQueryRequest(
                    prompt="hello",
                    agent="apex",
                    model_id="openai/gpt-6-luna",
                    history=[
                        AgentMessage(role="user", content="prior production turn")
                    ],
                )
            )

        self.assertEqual(captured.get("history"), [])
        self.assertEqual(captured["tools"], [])
