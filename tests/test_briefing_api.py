"""Partition, read, and presentation boundaries for saved briefing sessions."""

from __future__ import annotations

import json
import sqlite3
import threading
import unittest
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4
from unittest.mock import MagicMock, patch

from fastapi import FastAPI, Response
from fastapi.testclient import TestClient

from tests.support import LOOPBACK_API_BASE_URL
from tests.support.portfolio import add_version_nine_project_choices, seed_version_eight_projects
from core.api.routers import briefings as briefing_routes
from core.agent.providers.contract import ProviderTurnResult
from core.agent.types import AgentMessage
from core.briefings.daily import generate_briefing_generation
from core.briefings.execution import InvalidBriefingModelOutputError
from core.briefings.models import (
    AVAILABLE_BRIEFING_PROFILES,
    BUILTIN_BRIEFING_PROFILES,
    BriefingCoverage,
    BriefingDraft,
    BriefingEvidence,
    BriefingGenerationConfiguration,
    BriefingGenerationRequest,
    BriefingItemDraft,
    BriefingModelConfiguration,
    BriefingSectionDraft,
    BriefingSessionGenerateRequest,
    build_canonical_artifact,
)
from core.briefings.runtime import resolve_briefing_configuration
from core.briefings.speech import BriefingSpeechService
from core.briefings.service import (
    BriefingGenerationOutput,
    BriefingSessionQueries,
    BriefingService,
)
from core.briefings.store import BriefingSessionNotFoundError, BriefingSessionStore
from core.conversations.store import ConversationStore
from core.portfolio.lynx import get_project_desk
from core.portfolio.models import PortfolioEnrollment, PortfolioPinCreate
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectScope, admit_project, bind_project
from core.runs.coordinator import CortexRunCoordinator
from core.runs.service import RunService
from core.runs.store import RunStore


class BriefingSessionApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.connection = sqlite3.connect(":memory:", check_same_thread=False)
        self.db_lock = threading.RLock()
        self.conversations = ConversationStore(
            None, connection=self.connection, lock=self.db_lock
        )
        self.conversations.initialize()
        self.run_store = RunStore(None, connection=self.connection, lock=self.db_lock)
        self.run_store.initialize()
        self.session_store = BriefingSessionStore(
            None, connection=self.connection, lock=self.db_lock
        )
        self.session_store.initialize()
        self.run_service = RunService(self.run_store)
        self.coordinator = CortexRunCoordinator(self.run_service, max_workers=2)
        self.partition = "production"
        self.queries = BriefingSessionQueries(
            self.session_store, lambda: self.partition
        )
        self.voice_settings = ("manual", "pyttsx3", "female")
        self.user_designation = ""
        self.speech_service = BriefingSpeechService(
            self.session_store,
            partition_getter=lambda: self.partition,
            voice_settings_reader=lambda: self.voice_settings,
            user_designation_reader=lambda: self.user_designation,
        )
        self.speech_patch = patch(
            "core.api.routers.briefings.get_briefing_speech_service",
            return_value=self.speech_service,
        )
        self.speech_patch.start()
        self.query_patch = patch(
            "core.api.routers.briefings.get_briefing_session_queries",
            return_value=self.queries,
        )
        self.query_patch.start()
        app = FastAPI()
        app.include_router(briefing_routes.router)
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL)

    def tearDown(self) -> None:
        self.query_patch.stop()
        self.speech_patch.stop()
        self.speech_service.close(timeout_seconds=2)
        self.coordinator.close(timeout_seconds=2)
        self.session_store.close()
        self.run_store.close()
        self.conversations.close()
        self.connection.close()

    @staticmethod
    def _request() -> BriefingGenerationRequest:
        return BriefingGenerationRequest(
            idempotency_key=uuid4(),
            profile_id="daily",
            model_id="z-ai/glm-5.3-flash",
            reasoning="high",
        )

    @staticmethod
    def _configuration(
        request: BriefingGenerationRequest,
    ) -> BriefingGenerationConfiguration:
        return BriefingGenerationConfiguration(
            profile=BUILTIN_BRIEFING_PROFILES[request.profile_id],
            model=BriefingModelConfiguration(
                model_id=request.model_id,
                provider="openrouter",
                runtime="cloud",
                reasoning="high",
                max_elapsed_seconds=30,
                max_retries=1,
                max_model_turns=1,
                max_tool_calls=1,
                output_token_limit=512,
            ),
            origin=request.origin,
        )

    @staticmethod
    def _output() -> BriefingGenerationOutput:
        evidence = BriefingEvidence(
            source="calendar",
            source_id="event-1",
            trust="observed",
            content="A planning meeting begins at 10:00.",
        )
        return BriefingGenerationOutput(
            draft=BriefingDraft(
                sections=[
                    BriefingSectionDraft(
                        title="Today",
                        items=[
                            BriefingItemDraft(
                                category="observation",
                                title="Planning meeting",
                                body="The meeting begins at 10:00.",
                                evidence_ids=[evidence.id],
                            )
                        ],
                    )
                ]
            ),
            evidence=[evidence],
            coverage=[BriefingCoverage(source="calendar", scope="today", status="complete")],
        )

    def _service(self, executor, resolver=None):
        return BriefingService(
            store=self.session_store,
            conversations=self.conversations,
            runs=self.run_service,
            coordinator=self.coordinator,
            partition_getter=lambda: "production",
            resolve_configuration=resolver or self._configuration,
            execute_generation=executor,
        )

    def _completed_session(self):
        started = self._service(lambda *_args: self._output()).start(self._request())
        assert started.future is not None
        started.future.result(timeout=3)
        return self.session_store.get(started.session.id, "production")

    @contextmanager
    def _patched_daily_generation(
        self, model_call, *, evidence_content="Private evidence fixture."
    ):
        evidence = BriefingEvidence(
            source="reminders",
            source_id="fixture-private-reminder",
            trust="observed",
            content=evidence_content,
        )
        coverage = [
            BriefingCoverage(source="reminders", scope="current reminders", status="complete")
        ]
        profile = SimpleNamespace(maximum_context_window=16_384)
        with ExitStack() as stack:
            stack.enter_context(
                patch("core.briefings.daily._collect_snapshot", return_value=(None, None))
            )
            stack.enter_context(
                patch("core.briefings.daily._telemetry_inputs", return_value=(coverage, [evidence]))
            )
            stack.enter_context(
                patch("core.briefings.daily._personal_inputs", return_value=([], []))
            )
            stack.enter_context(
                patch("core.briefings.daily.get_settings_store", return_value=SimpleNamespace(get_snapshot=lambda: object()))
            )
            stack.enter_context(
                patch("core.briefings.daily.ContextPolicy.from_settings", return_value=SimpleNamespace(permits_retrieval=False))
            )
            stack.enter_context(patch("core.briefings.daily.is_dev_mode", return_value=False))
            stack.enter_context(
                patch("core.briefings.daily.get_visible_model_profile", return_value=profile)
            )
            stack.enter_context(
                patch("core.agent.catalog.build_provider_profile", return_value=SimpleNamespace(system_instruction="Daily fixture system instruction."))
            )
            stack.enter_context(
                patch("core.briefings.daily.execute_single_call", side_effect=model_call)
            )
            yield evidence

    def test_project_sessions_isolate_history_replay_evidence_and_workers(self) -> None:
        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        self.client.app.state.portfolio_store = store
        a, b = [
            store.enroll("production", PortfolioEnrollment(name=name, repository=f"org/{name}"))
            for name in ("Atlas", "Borealis")
        ]
        root = "/api/v1/briefing-sessions"
        scope = ProjectScope(kind="project", project_id=a.id)
        query = {"project_scope": "project", "project_id": a.id}
        body = self._request().model_copy(update={"project_scope": scope})
        legacy = self._completed_session()
        self.queries.mark_presented(legacy.id)
        settings = SimpleNamespace(allow_project_cloud=False, allow_project_search=False)
        service = self._service(generate_briefing_generation)
        result = ProviderTurnResult(message=AgentMessage(
            role="agent", content='{"sections":[],"limitations":["No actionable changes were found."]}',
        ))
        with (
            patch("core.config.DEMO_MODE", False),
            patch("core.config.is_dev_mode", return_value=False),
            patch("core.settings.get_settings_store") as preferences,
            patch("core.api.routers.briefings.get_briefing_service", return_value=service),
            patch("core.briefings.daily.execute_single_call", return_value=result) as model,
            patch("core.briefings.daily._collect_snapshot") as telemetry,
            patch("core.briefings.daily._personal_inputs") as personal,
        ):
            preferences.return_value.get_snapshot.return_value.ask_apex = settings
            self.assertEqual(self.client.post(root, json=body.model_dump(mode="json")).status_code, 403)
            self.assertEqual(self.client.get(root, params=query).json(), [])
            settings.allow_project_cloud = True
            access = admit_project(scope, store)
            started = service.start(body, project_access=access)
            self.assertEqual(started.future.result(timeout=5).status, "completed")
            telemetry.assert_not_called()
            personal.assert_not_called()
            prompt = model.call_args.kwargs["prompt"]
            self.assertIn(a.name, prompt)
            self.assertNotIn(b.name, prompt)
            session = started.session
            url = f"{root}/{session.id}"
            replay = self.client.post(root, json=body.model_dump(mode="json"))
            self.assertEqual(replay.status_code, 200)
            self.assertEqual(replay.json()["id"], str(session.id))
            wrong = body.model_dump(mode="json")
            wrong["project_scope"] = {"kind": "all"}
            self.assertEqual(self.client.post(root, json=wrong).status_code, 409)
            self.assertEqual(session.history.selection.session_ids, [])
            self.assertEqual(self.client.post(url + "/presented", params=query).status_code, 200)
            evidence_id = self.client.get(url, params=query).json()["evidence_ids"][0]
            evidence_url = f"{url}/evidence/{evidence_id}"
            self.assertIn(a.name, self.client.get(evidence_url, params=query).json()["content"])
            for other in ({}, {"project_scope": "all"}, {**query, "project_id": b.id}):
                with self.subTest(other=other):
                    self.assertNotIn(str(session.id), self.client.get(root, params=other).text)
                    for path in (url, evidence_url, url + "/speech"):
                        self.assertEqual(self.client.get(path, params=other).status_code, 404)
                    self.assertEqual(self.client.post(url + "/presented", params=other).status_code, 404)
            with bind_project(access):
                self.assertEqual([item.id for item in self.queries.completed_history()], [session.id])
                self.assertIsNone(self.session_store.find_by_conversation(legacy.conversation_id, "production"))
                record = self.session_store.find_by_conversation(session.conversation_id, "production")
                self.assertEqual(record.id, session.id)
            self.assertIsNone(self.session_store.find_by_conversation(session.conversation_id, "production"))
            second = service.start(body.model_copy(update={
                "idempotency_key": uuid4(), "profile_id": "catch_up",
            }), project_access=access)
            self.assertEqual(second.future.result(timeout=5).status, "completed")
            self.assertEqual(second.session.history.selection.session_ids, [session.id])
            with bind_project(access):
                comparison = self.queries.get(second.session.id).artifact.comparison
                self.assertEqual(comparison.sources[0].baseline_session_id, session.id)
            settings.allow_project_cloud = False
            self.assertEqual(self.client.post(url + "/speech/prepare", params=query).status_code, 403)
            for invalid in ({"project_id": a.id}, {"project_scope": "project"}, {**query, "project_scope": "all"}):
                self.assertEqual(self.client.get(root, params=invalid).status_code, 422)

    def test_scoped_briefing_mode_precondition_precedes_project_lookup_and_admission(self):
        root = "/api/v1/briefing-sessions"
        headers = {"X-APEX-Portfolio-Mode": "sandbox"}
        query = {"project_scope": "project", "project_id": "gone"}
        body = self._request().model_dump(mode="json")
        body["project_scope"] = {"kind": "project", "project_id": "gone"}
        with patch("core.api.routers.briefings.current_mode", return_value="production"):
            self.assertEqual(self.client.post(root, headers=headers, json=body).status_code, 412)
            self.assertEqual(self.client.get(root, headers=headers, params=query).status_code, 412)
            presented = f"{root}/{uuid4()}/presented"
            self.assertEqual(self.client.post(presented, headers=headers, params=query).status_code, 412)
            self.assertEqual(self.client.get(root, headers=headers).status_code, 200)

    def test_scoped_project_cache_survives_change_and_deletion_in_saved_snapshots(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        now = datetime.now(timezone.utc)
        with conn:
            seed_version_eight_projects(conn, now)
            add_version_nine_project_choices(conn)
        store = PortfolioStore(conn)
        self.addCleanup(store.close)
        self.client.app.state.portfolio_store = store
        scope = ProjectScope(kind="project", project_id="beacon")
        pin = store.create_pin("production", "beacon", PortfolioPinCreate(id=uuid4(), text="Confirm launch"), now=now)
        query = {"project_scope": "project", "project_id": "beacon"}
        headers = {"X-APEX-Portfolio-Mode": "production"}
        service = self._service(generate_briefing_generation)
        result = ProviderTurnResult(message=AgentMessage(
            role="agent", content='{"sections":[],"limitations":["No actionable changes were found."]}',
        ))
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        settings = self.enterContext(patch("core.settings.get_settings_store"))
        settings.return_value.get_snapshot.return_value.ask_apex.allow_project_cloud = True
        model = self.enterContext(patch("core.briefings.daily.execute_single_call", return_value=result))
        access = admit_project(scope, store)

        def catch_up():
            body = self._request().model_copy(update={"project_scope": scope, "profile_id": "catch_up"})
            started = service.start(body, project_access=access)
            self.assertEqual(started.future.result(timeout=5).status, "completed")
            return f"/api/v1/briefing-sessions/{started.session.id}"

        def read(url):
            detail = self.client.get(url, params=query, headers=headers).json()
            return [self.client.get(f"{url}/evidence/{key}", params=query, headers=headers).json()
                    for key in detail["evidence_ids"]]

        first = catch_up()
        prompt = model.call_args.kwargs["prompt"]
        self.assertIn("Review pending", prompt)
        self.assertNotIn("example.test", prompt)
        self.assertNotIn("Atlas", prompt)
        baseline = self.client.post(first + "/presented", params=query, headers=headers).json()
        self.assertEqual(baseline["artifact"]["comparison"]["outcome"], "initial")
        self.assertEqual({row["source"] for row in read(first)}, {"projects", "desk", "library", "activity"})
        with conn:
            conn.execute("UPDATE portfolio_references SET title='New plan' WHERE id='saved-plan'")
        second = catch_up()
        rows = read(second)
        self.assertEqual({row["project_id"] for row in rows}, {"beacon"})
        self.assertIn(("pin", pin.id), {(row["item_kind"], row["item_id"]) for row in rows})
        self.assertIn(("github", "beacon-release"), {(row["item_kind"], row["item_id"]) for row in rows})
        pairs = {row["comparison_role"]: row for row in rows
                 if row["source"] == "desk" and row["item_id"] == "saved-plan"}
        self.assertEqual(pairs["current"]["item_kind"], "reference")
        self.assertEqual(pairs["current"]["change_kind"], "changed")
        self.assertEqual(pairs["current"]["comparison_pair_id"], pairs["historical"]["comparison_pair_id"])
        self.assertIn("New plan", pairs["current"]["content"])
        self.assertIn("Original plan", pairs["historical"]["content"])
        revision = store.read_references("production", "beacon").revision
        store.delete_reference("production", "beacon", "saved-plan", revision)
        self.assertEqual(read(second), rows)
        third = catch_up()
        self.assertNotIn("saved-plan", {row["item_id"] for row in read(third)})
        comparison = self.client.get(third, params=query).json()["artifact"]["comparison"]
        self.assertEqual(next(row["status"] for row in comparison["sources"] if row["source"] == "library"), "limited")

    def test_demo_portfolio_brief_cites_cached_projects_without_model_or_telemetry(self):
        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        store.seed_synthetic(datetime.now(timezone.utc))
        scope = ProjectScope(kind="all")
        body = self._request().model_copy(update={"project_scope": scope})
        service = self._service(generate_briefing_generation, resolve_briefing_configuration)
        with (
            patch("core.config.DEMO_MODE", True),
            patch("core.briefings.runtime.DEMO_MODE", True),
            patch("core.briefings.daily.execute_single_call") as model,
            patch("core.briefings.daily._collect_snapshot") as telemetry,
            patch("core.portfolio.lynx.get_project_activity", side_effect=sqlite3.OperationalError("private")),
        ):
            access = admit_project(scope, store)
            started = service.start(body, project_access=access)
            self.assertEqual(started.future.result(timeout=5).status, "completed")
            with bind_project(access):
                record = self.session_store.get(started.session.id, "sandbox")
            model.assert_not_called()
            telemetry.assert_not_called()
            self.assertGreater(len({row.project_id for row in record.evidence}), 1)
            self.assertTrue(record.artifact.sections[0].items[0].evidence_ids)
            coverage = {row.source: row.status for row in record.artifact.coverage}
            self.assertEqual(coverage["activity"], "unavailable")
            self.assertNotIn("private", record.artifact.model_dump_json())

    def test_portfolio_brief_bounds_project_reads_and_reports_missing_details(self):
        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        for index in range(12):
            store.enroll("production", PortfolioEnrollment(name=f"Project {index}", repository=f"org/p{index}"))
        scope = ProjectScope(kind="all")
        body = self._request().model_copy(update={"project_scope": scope})
        service = self._service(generate_briefing_generation)
        result = ProviderTurnResult(message=AgentMessage(
            role="agent", content='{"sections":[],"limitations":["No actionable changes were found."]}',
        ))
        with (
            patch("core.config.DEMO_MODE", False),
            patch("core.config.is_dev_mode", return_value=False),
            patch("core.settings.get_settings_store") as settings,
            patch("core.portfolio.lynx.get_project_desk", wraps=get_project_desk) as desk,
            patch("core.briefings.daily.execute_single_call", return_value=result),
        ):
            settings.return_value.get_snapshot.return_value.ask_apex.allow_project_cloud = True
            access = admit_project(scope, store)
            started = service.start(body, project_access=access)
            self.assertEqual(started.future.result(timeout=5).status, "completed")
            with bind_project(access):
                record = self.session_store.get(started.session.id, "production")
            coverage = {row.source: row for row in record.artifact.coverage}
            self.assertGreater(desk.call_count, 0)
            self.assertLess(desk.call_count, len(record.evidence))
            self.assertEqual(coverage["projects"].status, "complete")
            for source in ("desk", "library", "activity"):
                self.assertTrue(coverage[source].truncated)
                self.assertEqual(coverage[source].status, "partial")

    def test_v2_migration_preserves_legacy_artifact_and_idempotency(self) -> None:
        record = self._completed_session()
        with self.connection:
            self.connection.execute("DROP INDEX idx_briefing_sessions_scope_created")
            self.connection.execute("ALTER TABLE briefing_sessions DROP COLUMN project_scope_key")
            self.connection.execute("UPDATE schema_versions SET version=2 WHERE domain='briefing_sessions'")
        self.session_store.initialize()
        replay = self.session_store.lookup_idempotency("production", record.request)
        self.assertIsNone(replay.project_scope_key)
        self.assertEqual(replay.artifact, record.artifact)
        self.assertEqual(replay.evidence, record.evidence)

    def test_incompatible_context_is_rejected_before_session_admission(self) -> None:
        from types import SimpleNamespace

        from core.briefings.runtime import resolve_briefing_configuration

        profile = SimpleNamespace(
            model_id="test/daily-small-context",
            provider="openrouter",
            runtime="cloud",
            credential_env="OPENROUTER_API_KEY",
            reasoning_options=("high",),
            default_reasoning="high",
            maximum_context_window=4096,
        )
        settings = SimpleNamespace(
            ask_apex=SimpleNamespace(enabled=True),
        )
        service = self._service(
            lambda *_args: self._output(), resolver=resolve_briefing_configuration
        )

        with (
            patch("core.briefings.runtime.DEMO_MODE", False),
            patch("core.briefings.runtime.visible_cloud_models", return_value=[profile]),
            patch("core.briefings.runtime.visible_local_models", return_value=[]),
            patch("core.briefings.runtime.model_has_credentials", return_value=True),
            patch(
                "core.briefings.runtime.get_settings_store",
                return_value=SimpleNamespace(get_snapshot=lambda: settings),
            ),
            patch("core.briefings.daily.get_visible_model_profile", return_value=profile),
            patch(
                "core.agent.catalog.build_provider_profile",
                return_value=SimpleNamespace(system_instruction="x" * 1408),
            ),
            patch(
                "core.api.routers.briefings.get_briefing_service",
                return_value=service,
            ),
        ):
            response = self.client.post(
                "/api/v1/briefing-sessions",
                json={
                    "idempotency_key": str(uuid4()),
                    "profile_id": "daily",
                    "model_id": profile.model_id,
                    "reasoning": "high",
                    "context_window": 4096,
                },
            )

        self.assertEqual(response.status_code, 422)
        self.assertIn("context window is too small", response.json()["detail"])
        self.assertEqual(self.session_store.list("production", limit=10, offset=0), [])
        self.assertEqual(self.run_store.list_runs("production", limit=10), [])

    def test_get_and_evidence_reads_do_not_mark_session_presented(self) -> None:
        started = self._service(lambda *_args: self._output()).start(self._request())
        started.future.result(timeout=3)

        listed_response = self.client.get("/api/v1/briefing-sessions")
        before_response = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}"
        )
        listed = listed_response.json()
        before = before_response.json()
        evidence_id = before["artifact"]["sections"][0]["items"][0]["evidence_ids"][0]
        evidence_response = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}/evidence/{evidence_id}"
        )

        self.assertEqual(listed_response.status_code, 200)
        self.assertEqual(before_response.status_code, 200)
        self.assertEqual(evidence_response.status_code, 200)
        self.assertEqual(len(listed), 1)
        self.assertEqual(evidence_response.json()["id"], evidence_id)
        self.assertIsNone(before["presented_at"])
        self.assertIsNone(
            self.session_store.get(started.session.id, "production").presented_at
        )

        first_ack = self.client.post(
            f"/api/v1/briefing-sessions/{started.session.id}/presented"
        )
        second_ack = self.client.post(
            f"/api/v1/briefing-sessions/{started.session.id}/presented"
        )
        self.assertEqual(first_ack.status_code, 200)
        self.assertEqual(second_ack.status_code, 200)
        self.assertIsNotNone(first_ack.json()["presented_at"])
        self.assertEqual(
            second_ack.json()["presented_at"], first_ack.json()["presented_at"]
        )

    def test_saved_news_evidence_remains_readable_through_session_api(self) -> None:
        evidence = BriefingEvidence(
            source="news",
            source_id="news:historical-article",
            trust="observed",
            content="Historical headline and source details.",
        )
        output = BriefingGenerationOutput(
            draft=BriefingDraft(sections=[
                BriefingSectionDraft(title="Earlier updates", items=[
                    BriefingItemDraft(
                        category="observation",
                        title="Historical headline",
                        body="The saved briefing recorded this article.",
                        evidence_ids=[evidence.id],
                    ),
                ]),
            ]),
            evidence=[evidence],
            coverage=[BriefingCoverage(
                source="news", scope="historical headlines", status="complete"
            )],
        )
        started = self._service(lambda *_args: output).start(self._request())
        assert started.future is not None
        started.future.result(timeout=3)

        detail = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}"
        )
        evidence_response = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}/evidence/{evidence.id}"
        )

        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["artifact"]["coverage"][0]["source"], "news")
        self.assertEqual(evidence_response.status_code, 200)
        self.assertEqual(evidence_response.json()["source"], "news")
        self.assertEqual(
            evidence_response.json()["content"],
            "Historical headline and source details.",
        )

    def test_saved_session_list_excludes_archived_conversations_before_pagination(self) -> None:
        oldest = self._completed_session()
        middle = self._completed_session()
        newest = self._completed_session()
        self.conversations.patch(
            newest.conversation_id, "production", {"archived": True}
        )

        first_page = self.client.get("/api/v1/briefing-sessions?limit=1")
        second_page = self.client.get("/api/v1/briefing-sessions?limit=1&offset=1")
        archived_detail = self.client.get(
            f"/api/v1/briefing-sessions/{newest.id}"
        )

        self.assertEqual(first_page.status_code, 200)
        self.assertEqual(second_page.status_code, 200)
        self.assertEqual([row["id"] for row in first_page.json()], [str(middle.id)])
        self.assertEqual([row["id"] for row in second_page.json()], [str(oldest.id)])
        self.assertEqual(archived_detail.status_code, 200)
        self.assertIn(
            newest.id,
            [record.id for record in self.queries.completed_history(limit=5)],
        )

        self.conversations.patch(
            newest.conversation_id, "production", {"archived": False}
        )
        restored_page = self.client.get("/api/v1/briefing-sessions?limit=1")
        self.assertEqual([row["id"] for row in restored_page.json()], [str(newest.id)])

    def test_profile_catalog_lists_builtins_with_availability(self) -> None:
        response = self.client.get("/api/v1/briefing-profiles")

        self.assertEqual(response.status_code, 200)
        catalog = response.json()
        self.assertEqual([entry["id"] for entry in catalog], list(BUILTIN_BRIEFING_PROFILES))
        for entry in catalog:
            profile = BUILTIN_BRIEFING_PROFILES[entry["id"]]
            self.assertEqual(entry["label"], profile.label)
            self.assertEqual(entry["investigation_required"], profile.investigation_required)
            available = entry["id"] in AVAILABLE_BRIEFING_PROFILES
            self.assertEqual(entry["available"], available)
            if available:
                self.assertIsNone(entry["unavailable_reason"])
            else:
                self.assertTrue(entry["unavailable_reason"])
        self.assertTrue(next(e for e in catalog if e["id"] == "daily")["available"])

    def test_profile_catalog_marks_deep_unavailable_in_demo_mode(self) -> None:
        with patch("core.api.routers.briefings.DEMO_MODE", True):
            response = self.client.get("/api/v1/briefing-profiles")

        self.assertEqual(response.status_code, 200)
        deep = next(entry for entry in response.json() if entry["id"] == "deep")
        self.assertFalse(deep["available"])
        self.assertIn("unavailable in demo mode", deep["unavailable_reason"])

    def test_generation_and_catalog_share_profile_availability(self) -> None:
        unavailable = sorted(set(BUILTIN_BRIEFING_PROFILES) - AVAILABLE_BRIEFING_PROFILES)
        service = self._service(lambda *_args: self._output())
        with patch("core.api.routers.briefings.get_briefing_service", return_value=service):
            for profile_id in unavailable:
                response = self.client.post(
                    "/api/v1/briefing-sessions",
                    json={
                        "idempotency_key": str(uuid4()),
                        "profile_id": profile_id,
                        "model_id": "z-ai/glm-5.3-flash",
                    },
                )
                self.assertEqual(response.status_code, 422, profile_id)

            with patch("core.briefings.models.AVAILABLE_BRIEFING_PROFILES", frozenset()):
                catalog = self.client.get("/api/v1/briefing-profiles").json()
                response = self.client.post(
                    "/api/v1/briefing-sessions",
                    json={
                        "idempotency_key": str(uuid4()),
                        "profile_id": "daily",
                        "model_id": "z-ai/glm-5.3-flash",
                    },
                )

        self.assertFalse(any(entry["available"] for entry in catalog))
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.get("/api/v1/briefing-sessions").json(), [])

    def test_daily_generation_route_returns_saved_session_and_replays_idempotently(self) -> None:
        executing = threading.Event()
        release = threading.Event()

        def wait_for_release(*_args):
            executing.set()
            if not release.wait(timeout=3):
                raise TimeoutError("test release was not signaled")
            return self._output()

        service = self._service(wait_for_release)
        with patch(
            "core.api.routers.briefings.get_briefing_service",
            return_value=service,
        ):
            body = BriefingSessionGenerateRequest(
                idempotency_key=uuid4(),
                profile_id="daily",
                model_id="z-ai/glm-5.3-flash",
                reasoning="high",
            )
            first = self.client.post(
                "/api/v1/briefing-sessions", json=body.model_dump(mode="json")
            )
            self.assertEqual(first.status_code, 202)
            self.assertTrue(executing.wait(timeout=3))
            summary = first.json()
            self.assertEqual(summary["profile_id"], "daily")
            self.assertIn(summary["run_status"], {"queued", "running"})
            self.assertTrue(summary["conversation_id"])
            self.assertTrue(summary["run_id"])

            future = self.coordinator.future_for(UUID(summary["run_id"]))
            self.assertIsNotNone(future)
            release.set()
            assert future is not None
            future.result(timeout=3)

            replay = self.client.post(
                "/api/v1/briefing-sessions", json=body.model_dump(mode="json")
            )

        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json()["id"], summary["id"])
        self.assertEqual(replay.json()["conversation_id"], summary["conversation_id"])

    def test_invalid_daily_draft_can_be_repaired_and_saved(self) -> None:
        calls: list[str] = []
        output_schemas: list[dict[str, Any]] = []

        def model_call(**kwargs):
            prompt = kwargs["prompt"]
            calls.append(prompt)
            output_schemas.append(kwargs["output_schema"])
            if len(calls) == 1:
                return ProviderTurnResult(
                    message=AgentMessage(
                        role="agent", content='{"sections":[],"limitations":[]}'
                    )
                )
            evidence_block = prompt.split("\nEvidence:\n", 1)[1].split(
                "\n\nRepair the previous model response.", 1
            )[0]
            evidence_id = json.loads(evidence_block)[0]["id"]
            output = {
                "sections": [{
                    "title": "Today",
                    "items": [{
                        "category": "observation",
                        "title": "Reminder",
                        "body": "Review the current reminder.",
                        "evidence_ids": [evidence_id],
                    }],
                }],
                "limitations": [],
            }
            return ProviderTurnResult(
                message=AgentMessage(role="agent", content=json.dumps(output))
            )

        service = self._service(generate_briefing_generation)
        with self._patched_daily_generation(model_call) as evidence:
            started = service.start(self._request())
            assert started.future is not None
            run = started.future.result(timeout=3)
            detail_response = self.client.get(
                f"/api/v1/briefing-sessions/{started.session.id}"
            )

        self.assertEqual(run.status, "completed")
        self.assertIsNone(run.error)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(output_schemas), 2)
        for output_schema in output_schemas:
            item_properties = output_schema["$defs"]["BriefingItemDraft"]["properties"]
            self.assertNotIn("record_references", item_properties)
            self.assertNotIn("ExistingRecordReference", output_schema["$defs"])
        self.assertIn("Safe validation feedback", calls[1])
        self.assertIn("empty result with usable evidence", calls[1])
        self.assertEqual(detail_response.status_code, 200)
        detail = detail_response.json()
        self.assertEqual(detail["run_status"], "completed")
        self.assertIsNone(detail["run_error_code"])
        self.assertEqual(
            detail["artifact"]["sections"][0]["items"][0]["evidence_ids"],
            [str(evidence.id)],
        )

    def test_persistent_invalid_daily_output_has_safe_error_and_is_not_logged(self) -> None:
        model_response = "PRIVATE_MODEL_RESPONSE_SENTINEL"
        evidence_content = "PRIVATE_EVIDENCE_SENTINEL"

        def model_call(**_kwargs):
            return ProviderTurnResult(
                message=AgentMessage(
                    role="agent",
                    content=json.dumps({"unexpected": model_response}),
                )
            )

        service = self._service(generate_briefing_generation)
        with self.assertLogs("core.briefings.daily", level="WARNING") as captured:
            with self._patched_daily_generation(
                model_call, evidence_content=evidence_content
            ) as evidence:
                started = service.start(self._request())
                assert started.future is not None
                run = started.future.result(timeout=3)
                detail_response = self.client.get(
                    f"/api/v1/briefing-sessions/{started.session.id}"
                )

        self.assertEqual(run.status, "failed")
        self.assertEqual(run.stop_reason, "provider_error")
        self.assertEqual(run.error.code if run.error else None, "invalid_model_output")
        self.assertEqual(detail_response.status_code, 200)
        self.assertEqual(detail_response.json()["run_error_code"], "invalid_model_output")
        log_text = "\n".join(captured.output)
        self.assertIn("Briefing synthesis output remained invalid after one repair attempt", log_text)
        self.assertIn(f"run_id={run.id}", log_text)
        self.assertIn("stage=draft_validation", log_text)
        self.assertIn("first_failure=draft_schema_invalid", log_text)
        self.assertIn("repair_failure=draft_schema_invalid", log_text)
        self.assertNotIn(model_response, log_text)
        self.assertNotIn(evidence_content, log_text)
        self.assertNotIn(model_response, "\n".join(self.connection.iterdump()))
        self.assertNotIn(evidence_content, "\n".join(self.connection.iterdump()))

    def test_unknown_evidence_reference_is_reported_without_logging_model_content(self) -> None:
        unknown_evidence_id = uuid4()
        model_content = "PRIVATE_UNKNOWN_REFERENCE_MODEL_CONTENT"
        evidence_content = "PRIVATE_UNKNOWN_REFERENCE_EVIDENCE_CONTENT"

        def model_call(**_kwargs):
            return ProviderTurnResult(
                message=AgentMessage(
                    role="agent",
                    content=json.dumps({
                        "sections": [{
                            "title": "Today",
                            "items": [{
                                "category": "observation",
                                "title": "Private item",
                                "body": model_content,
                                "evidence_ids": [str(unknown_evidence_id)],
                            }],
                        }],
                        "limitations": [],
                    }),
                )
            )

        service = self._service(generate_briefing_generation)
        with self.assertLogs("core.briefings.daily", level="WARNING") as captured:
            with self._patched_daily_generation(
                model_call, evidence_content=evidence_content
            ):
                started = service.start(self._request())
                assert started.future is not None
                run = started.future.result(timeout=3)

        self.assertEqual(run.status, "failed")
        self.assertEqual(run.error.code if run.error else None, "invalid_model_output")
        log_text = "\n".join(captured.output)
        self.assertIn("first_failure=unknown_evidence_ids", log_text)
        self.assertIn("repair_failure=unknown_evidence_ids", log_text)
        self.assertNotIn(model_content, log_text)
        self.assertNotIn(str(unknown_evidence_id), log_text)
        self.assertNotIn(evidence_content, log_text)

    def test_persistent_provider_output_error_is_classified_at_safe_stage(self) -> None:
        def reject_provider_output(**_kwargs):
            raise InvalidBriefingModelOutputError("empty")

        service = self._service(generate_briefing_generation)
        with self.assertLogs("core.briefings.daily", level="WARNING") as captured:
            with self._patched_daily_generation(reject_provider_output):
                started = service.start(self._request())
                assert started.future is not None
                run = started.future.result(timeout=3)

        self.assertEqual(run.status, "failed")
        self.assertEqual(run.error.code if run.error else None, "invalid_model_output")
        log_text = "\n".join(captured.output)
        self.assertIn(f"run_id={run.id}", log_text)
        self.assertIn("stage=provider_output", log_text)
        self.assertNotIn("No response content", log_text)

    def test_session_and_evidence_reads_are_partition_scoped(self) -> None:
        started = self._service(lambda *_args: self._output()).start(self._request())
        started.future.result(timeout=3)
        detail = self.client.get(f"/api/v1/briefing-sessions/{started.session.id}").json()
        evidence_id = detail["artifact"]["sections"][0]["items"][0]["evidence_ids"][0]
        self.partition = "sandbox"

        self.assertEqual(self.client.get("/api/v1/briefing-sessions").json(), [])
        session_response = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}"
        )
        evidence_response = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}/evidence/{evidence_id}"
        )
        self.assertEqual(session_response.status_code, 404)
        self.assertEqual(evidence_response.status_code, 404)

    def test_pending_and_failed_sessions_cannot_be_presented_or_read_as_complete(self) -> None:
        executing = threading.Event()
        release = threading.Event()

        def fail_after_release(*_args):
            executing.set()
            if not release.wait(timeout=3):
                raise TimeoutError("test release was not signaled")
            raise RuntimeError("provider failure")

        started = self._service(fail_after_release).start(self._request())
        self.assertTrue(executing.wait(timeout=3))

        pending_response = self.client.post(
            f"/api/v1/briefing-sessions/{started.session.id}/presented"
        )
        evidence_response = self.client.get(
            f"/api/v1/briefing-sessions/{started.session.id}/evidence/{uuid4()}"
        )
        self.assertEqual(pending_response.status_code, 409)
        self.assertEqual(evidence_response.status_code, 409)

        release.set()
        started.future.result(timeout=3)
        failed_response = self.client.post(
            f"/api/v1/briefing-sessions/{started.session.id}/presented"
        )
        self.assertEqual(failed_response.status_code, 409)



if __name__ == "__main__":
    unittest.main()
