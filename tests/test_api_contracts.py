"""Package and HTTP contract coverage for the public API."""

from __future__ import annotations

import importlib
import runpy
import unittest
from types import SimpleNamespace
from unittest import mock
from uuid import uuid4

from fastapi.testclient import TestClient

from tests.support import LOOPBACK_API_BASE_URL
from core.agent.types import AgentQueryResponse
from core.api import app
from core.api.models import (
    CortexAgentResponse,
    CloudModelVerificationResponse,
)


class ApiPackageContractTests(unittest.TestCase):
    def test_module_entrypoint_calls_main(self) -> None:
        app_module = importlib.import_module("core.api.app")
        with mock.patch.object(app_module, "main") as main_mock:
            runpy.run_module("core.api", run_name="__main__")

        main_mock.assert_called_once_with()

    def test_public_api_defined_names_remain_importable(self) -> None:
        import core.api as api

        self.assertEqual(
            {name for name in api.__all__ if not hasattr(api, name)},
            set(),
        )


class ApiHttpContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL, raise_server_exceptions=True)

    def test_conversation_projection_keeps_canonical_diagnostics_and_old_json(self) -> None:
        from core.api.routers.cortex import _turn_result

        saved_metadata = {
            "resolved_tool_selection": {
                "requested_tool_names": ["get_active_reminders"],
                "offered_tool_names": ["get_active_reminders"],
                "rejected_tool_names": [],
                "selected_schema_tokens": 12,
                "active_profile_id": "personal_ops",
                "active_profile_name": "Personal Ops",
                "rejected_tools": [],
            },
            "requested_tool_names": ["get_active_reminders"],
            "offered_tool_names": ["get_active_reminders"],
            "rejected_tool_names": [],
            "selected_schema_tokens": 12,
            "active_tool_profile_id": "personal_ops",
            "active_tool_profile_name": "Personal Ops",
            "session_id": "retired-temporary-id",
            "metadata": {"retired": True},
            "tool_trace": [{"name": "get_active_reminders", "status": "ok"}],
            "activity_steps": [{"sequence": 1, "type": "run.started"}],
        }
        original_metadata = dict(saved_metadata)
        user = SimpleNamespace(id=uuid4())
        agent = SimpleNamespace(
            id=uuid4(),
            status="completed",
            content="Done.",
            response_metadata=saved_metadata,
        )

        result = _turn_result(uuid4(), user, agent)
        body = result.model_dump(mode="json")

        self.assertEqual(agent.response_metadata, original_metadata)
        self.assertEqual(body["resolved_tool_selection"], saved_metadata["resolved_tool_selection"])
        self.assertEqual(body["tool_trace"], saved_metadata["tool_trace"])
        for field in (
            "requested_tool_names",
            "offered_tool_names",
            "rejected_tool_names",
            "selected_schema_tokens",
            "active_tool_profile_id",
            "active_tool_profile_name",
            "session_id",
            "metadata",
        ):
            self.assertNotIn(field, body)

    def test_retired_briefing_routes_are_absent_from_the_api_contract(self) -> None:
        paths = app.openapi()["paths"]
        for path in (
            "/api/v1/status",
            "/api/v1/trigger",
            "/api/v1/briefings/generate",
            "/api/v1/briefings/history",
            "/api/v1/briefings/targets",
        ):
            with self.subTest(path=path):
                self.assertNotIn(path, paths)
        root = "/api/v1/briefing-sessions"
        self.assertNotIn("/api/v1/briefing-profiles", paths)
        self.assertEqual(
            {path: set(methods) for path, methods in paths.items() if path.startswith(root)},
            {
                root: {"get"},
                root + "/{session_id}": {"get"},
                root + "/{session_id}/evidence/{evidence_id}": {"get"},
            },
        )

    def test_retired_routes_are_absent_from_the_public_api(self) -> None:
        response = self.client.get("/openapi.json")
        self.assertEqual(response.status_code, 200)
        paths = response.json()["paths"]
        self.assertIn("/api/v1/actions", paths)
        self.assertIn("/api/v1/portfolio", paths)
        for path in paths:
            self.assertFalse(path.startswith((
                "/api/v1/activity/", "/api/v1/market", "/api/v1/preflight", "/api/v1/microsoft",
                "/api/v1/reminders", "/api/v1/telemetry", "/api/v1/voice/",
            )), path)
            self.assertNotIn("/speech", path)

    def test_ember_catalog_poll_is_passive_and_verification_requires_vertex(self) -> None:
        from core.agent.providers.cloud_verification import clear_cloud_status_cache

        self.addCleanup(clear_cloud_status_cache)
        model = "meta/muse-ember-1.1"
        with (
            mock.patch.dict("os.environ", OPENROUTER_API_KEY="fixture"),
            mock.patch("core.api.cortex.DEMO_MODE", False),
            mock.patch("core.agent.providers.cloud_verification.requests.get") as get,
        ):
            catalog = self.client.get("/api/v1/cortex/agent").json()["model_catalog"]
            entry = next(row for row in catalog if row["model_id"] == model)
            self.assertEqual(entry["default_reasoning"], "low")
            self.assertNotIn("none", entry["reasoning_options"])
            get.assert_not_called()
            get.return_value.json.return_value = {"data": [{"model_id": model, "tag": "meta"}]}
            response = self.client.post("/api/v1/cortex/models/verify", json={"model_id": model})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["status"], "model_unavailable")
            self.client.get("/api/v1/cortex/agent")
            get.assert_called_once()

    def test_tool_interfaces_are_retired(self) -> None:
        for method, path in (
            ("GET", "tool-catalog"), ("POST", "tool-preflight"),
            ("GET", "tool-profiles"), ("POST", "tool-profiles"),
            ("PATCH", "tool-profiles/custom"), ("DELETE", "tool-profiles/custom"),
            ("POST", "tool-profiles/default"),
        ):
            with self.subTest(method=method, path=path):
                self.assertEqual(self.client.request(method, f"/api/v1/cortex/{path}").status_code, 404)

    def test_conversation_writes_reject_client_tool_overrides(self) -> None:
        root = "/api/v1/cortex/conversations"
        detail = f"{root}/{uuid4()}"
        turn = {"prompt": "Hello", "user_message_id": str(uuid4()), "agent_message_id": str(uuid4())}
        overrides = {
            "selected_tool_names": [], "tool_profile_id": "all_allowed",
            "snapshot_id": None, "hosted_tools": {"google_search": True},
            "allow_project_search": True, "context_window": 4096, "local_reasoning_mode": "focused",
        }
        for method, url, payload in (
            ("POST", root, {}), ("PATCH", detail, {}),
            ("POST", f"{detail}/turns", turn), ("POST", f"{detail}/runs", turn),
        ):
            with self.subTest(url=url):
                response = self.client.request(method, url, json={**payload, **overrides})
                self.assertEqual(response.status_code, 422)
                self.assertEqual({e["loc"][-1] for e in response.json()["detail"]}, set(overrides))

    def test_cortex_routes_delegate_and_preserve_payloads(self) -> None:
        response = self.client.get("/api/v1/cortex/agent")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["key"], "apex")

        for method, route in (
            ("POST", "/api/v1/cortex/local-model/load"),
            ("POST", "/api/v1/cortex/local-model/unload"),
            ("GET", "/api/v1/llama-cpp/status"),
        ):
            with self.subTest(route=route):
                self.assertEqual(self.client.request(method, route).status_code, 404)

        verification = CloudModelVerificationResponse(
            model_id="z-ai/glm-5.3-flash",
            status="verified",
            checked_at="2026-08-02T12:00:00Z",
        )
        with mock.patch(
            "core.api.routers.cortex.verify_cloud_model_endpoint",
            return_value=verification,
        ) as verify:
            response = self.client.post("/api/v1/cortex/models/verify", json={"model_id": "z-ai/glm-5.3-flash"})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "verified")
        verify.assert_called_once_with("z-ai/glm-5.3-flash")

        service = mock.Mock()
        conversation_id = "00000000-0000-4000-8000-000000000001"
        with mock.patch(
            "core.api.routers.cortex.get_conversation_service", return_value=service,
        ):
            deleted = self.client.delete(f"/api/v1/cortex/conversations/{conversation_id}")
        self.assertEqual(deleted.status_code, 204)
        service.delete.assert_called_once()

    def test_removed_agent_routes_and_profile_payload_are_rejected(self) -> None:
        self.assertEqual(self.client.get("/api/v1/agent/profiles").status_code, 404)
        self.assertEqual(self.client.post("/api/v1/agent/query").status_code, 404)
        self.assertEqual(self.client.post("/api/v1/cortex/query", json={"prompt": "Status?"}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
