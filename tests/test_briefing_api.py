"""Partition, scope and read-only boundaries for saved briefing sessions."""

import sqlite3
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.api.routers import briefings
from core.briefings.service import BriefingSessionQueries
from core.briefings.store import BriefingSessionStore
from core.conversations.store import ConversationStore
from core.portfolio.models import PortfolioEnrollment
from core.portfolio.store import PortfolioStore
from core.runs.store import RunStore
from tests.support import LOOPBACK_API_BASE_URL
from tests.support.briefings import seed_briefing

ROOT = "/api/v1/briefing-sessions"


class BriefingSessionApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.connection = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(self.connection.close)
        self.conversations = ConversationStore(None, connection=self.connection)
        self.conversations.initialize()
        RunStore(None, connection=self.connection).initialize()
        self.session_store = BriefingSessionStore(None, connection=self.connection)
        self.session_store.initialize()
        self.partition = "production"
        queries = BriefingSessionQueries(self.session_store, lambda: self.partition)
        self.enterContext(patch.object(briefings, "get_briefing_session_queries", return_value=queries))
        app = FastAPI()
        app.include_router(briefings.router)
        self.client = self.enterContext(TestClient(app, base_url=LOOPBACK_API_BASE_URL))

    def test_history_is_read_only_and_retired_endpoints_are_unavailable(self) -> None:
        session = seed_briefing(self.connection)
        changes = self.connection.total_changes
        path = f"{ROOT}/{session}"
        self.assertEqual(self.client.get("/api/v1/briefing-profiles").status_code, 404)
        self.assertEqual(self.client.post(ROOT, json={}).status_code, 405)
        self.assertEqual(self.client.post(f"{path}/presented").status_code, 404)
        self.assertEqual(self.client.get(ROOT).json()[0]["id"], str(session))
        detail = self.client.get(path).json()
        self.assertIsNone(detail["presented_at"])
        evidence = detail["artifact"]["sections"][0]["items"][0]["evidence_ids"][0]
        result = self.client.get(f"{path}/evidence/{evidence}").json()
        self.assertEqual(result["id"], evidence)
        self.assertEqual(result["source"], "news")
        self.assertEqual(result["content"], "Historical headline and source details.")
        self.assertEqual(self.connection.total_changes, changes)

    def test_project_and_partition_isolation(self) -> None:
        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        self.client.app.state.portfolio_store = store
        self.enterContext(patch("core.project_scope._mode_for", side_effect=lambda _: self.partition))
        project = store.enroll("production", PortfolioEnrollment(name="Atlas", repository="org/atlas"))
        query = {"project_scope": "project", "project_id": project.id}
        session = seed_briefing(self.connection, "deep", scope_key=f"production:project:{project.id}")
        sandbox = seed_briefing(self.connection, "catch_up", partition="sandbox")
        path = f"{ROOT}/{session}"
        detail = self.client.get(path, params=query).json()
        evidence = f"{path}/evidence/{detail['evidence_ids'][0]}"
        self.assertEqual(self.client.get(evidence, params=query).status_code, 200)
        self.assertEqual(self.client.get(ROOT, params=query).json()[0]["id"], str(session))
        for other in ({}, {"project_scope": "all"}):
            self.assertEqual(self.client.get(ROOT, params=other).json(), [])
            self.assertEqual(self.client.get(path, params=other).status_code, 404)
            self.assertEqual(self.client.get(evidence, params=other).status_code, 404)
        self.assertEqual(self.client.get(f"{ROOT}/{sandbox}").status_code, 404)
        self.partition = "sandbox"
        self.assertEqual(self.client.get(ROOT).json()[0]["id"], str(sandbox))
        self.assertEqual(self.client.get(f"{ROOT}/{sandbox}").status_code, 200)

    def test_mode_precondition_precedes_project_lookup(self) -> None:
        headers = {"X-APEX-Portfolio-Mode": "sandbox"}
        query = {"project_scope": "project", "project_id": "gone"}
        with patch.object(briefings, "current_mode", return_value="production"):
            self.assertEqual(self.client.get(ROOT, headers=headers, params=query).status_code, 412)
            self.assertEqual(self.client.get(ROOT, headers=headers).status_code, 200)

    def test_incomplete_sessions_cannot_expose_saved_content(self) -> None:
        session = seed_briefing(self.connection)
        path = f"{ROOT}/{session}"
        evidence = self.client.get(path).json()["evidence_ids"][0]
        for status in ("queued", "failed", "interrupted"):
            with self.connection:
                self.connection.execute("UPDATE cortex_runs SET status = ?", (status,))
            detail = self.client.get(path).json()
            self.assertIsNone(detail["artifact"])
            self.assertEqual(detail["evidence_ids"], [])
            self.assertEqual(self.client.get(f"{path}/evidence/{evidence}").status_code, 409)

    def test_archive_filter_precedes_pagination_and_preserves_detail(self) -> None:
        oldest, middle, newest = [seed_briefing(self.connection) for _ in range(3)]
        record = self.session_store.get(newest, "production")
        self.conversations.patch(record.conversation_id, "production", {"archived": True})
        self.assertEqual(self.client.get(f"{ROOT}?limit=1").json()[0]["id"], str(middle))
        self.assertEqual(self.client.get(f"{ROOT}?limit=1&offset=1").json()[0]["id"], str(oldest))
        self.assertEqual(self.client.get(f"{ROOT}/{newest}").status_code, 200)
        self.conversations.patch(record.conversation_id, "production", {"archived": False})
        self.assertEqual(self.client.get(f"{ROOT}?limit=1").json()[0]["id"], str(newest))
