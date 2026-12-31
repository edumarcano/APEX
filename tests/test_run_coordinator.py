"""Focused lifecycle coverage for bounded Cortex run coordination."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.portfolio.models import PortfolioEnrollment, PortfolioPinCreate
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectScope, admit_project, current_access, current_mode
from core.agent.providers.contract import ProviderTurnResult
from core.agent.types import AgentMessage, AgentQueryResponse, TokenUsage
from core.api.cortex import resolve_query_model
from core.api.routers.cortex import (
    router,
    _resolved_turn_metadata,
    _submit_run,
    _validate_replayed_turn,
)
from core.connectors.models import utc_now_iso
from core.conversations.models import ConversationCreateRequest, ConversationTurnRequest
from core.conversations.service import ConversationService, set_conversation_service
from core.runs.coordinator import (
    ActiveConversationRunError,
    CortexRunCoordinator,
    RunCapacityError,
    RunCoordinatorClosingError,
    RunExecutionControl,
    RunHttpError,
    set_run_coordinator,
)
from core.runs.models import RunCompletionEvidence, RunLimitSnapshot
from core.runs.service import RunService, set_run_service
from core.runs.store import RunStore
from core.briefings.store import BriefingSessionStore
from core.conversations.store import ConversationStore
from core.retrieval.service import RetrievalService, set_retrieval_service
from core.retrieval.store import RetrievalStore
from core.settings.models import AgentSettings, SettingsPatch
from core.settings.store import RuntimeSettingsStore


class _ProductionRunService(RunService):
    @staticmethod
    def partition() -> str:
        return "production"


class RunCoordinatorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "apex_memory.db"
        self.conversations = ConversationStore(self.db_path)
        self.conversations.initialize()
        self.store = RunStore(self.db_path)
        self.store.initialize()
        self.service = _ProductionRunService(self.store)

    def tearDown(self) -> None:
        self.store.close()
        self.conversations.close()
        self.temp_dir.cleanup()

    @staticmethod
    def _limits() -> RunLimitSnapshot:
        return RunLimitSnapshot(
            max_elapsed_seconds=600,
            max_retries=4,
            max_model_turns=6,
            max_tool_calls=10,
        )

    def test_unselected_or_retired_model_cannot_admit_a_turn(self) -> None:
        app = FastAPI()
        app.include_router(router)
        settings = SimpleNamespace(ask_apex=AgentSettings(selected_model=None, allow_project_cloud=True))
        with (
            TestClient(app) as client,
            patch("core.settings.get_settings_store") as store,
            patch("core.api.routers.cortex.get_conversation_service") as conversations,
            patch("core.api.routers.cortex.get_run_coordinator") as coordinator,
            patch("core.api.routers.cortex.query_agent") as generate,
        ):
            store.return_value.get_snapshot.return_value = settings
            for endpoint in ("turns", "runs"):
                for selection in ({}, {"model_id": "retired.gguf"}, {"model_id": ""}):
                    with self.subTest(endpoint=endpoint, selection=selection):
                        response = client.post(
                            f"/api/v1/cortex/conversations/{uuid4()}/{endpoint}",
                            json={
                                "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                                "prompt": "private prompt", **selection,
                            },
                        )
                        self.assertEqual(response.status_code, 400)
                        self.assertIn("cloud model", response.json()["detail"])
            coordinator.return_value.admit.assert_not_called()
            conversations.return_value.begin_turn.assert_not_called()
            generate.assert_not_called()

    def test_missing_credentials_refuse_both_routes_before_admission(self) -> None:
        app = FastAPI()
        app.include_router(router)
        with (
            TestClient(app) as client,
            patch.dict("os.environ", OPENROUTER_API_KEY="", GEMINI_API_KEY=""),
            patch("core.api.routers.cortex.get_conversation_service") as conversations,
            patch("core.api.routers.cortex.get_run_coordinator") as coordinator,
        ):
            conversations.return_value.detail.return_value.continuation = "eligible"
            for endpoint in ("runs", "turns"):
                for model in ("openai/gpt-6-luna", "gemini-helium"):
                    with self.subTest(endpoint=endpoint, model=model):
                        response = client.post(f"/api/v1/cortex/conversations/{uuid4()}/{endpoint}", json={
                            "model_id": model, "prompt": "private prompt",
                            "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                        })
                        self.assertEqual(response.status_code, 503, response.text)
                        self.assertIn("API key", response.json()["detail"])
            coordinator.return_value.admit.assert_not_called()
            conversations.return_value.begin_turn.assert_not_called()

    @contextmanager
    def _demo_client(self, settings):
        app = FastAPI()
        app.include_router(router)
        service = ConversationService(self.conversations, history_limit=20)
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        with (
            TestClient(app) as client,
            patch.object(service, "partition", return_value="production"),
            patch("core.api.routers.cortex.get_conversation_service", return_value=service),
            patch("core.api.routers.cortex.get_run_service", return_value=self.service),
            patch("core.api.routers.cortex.get_run_coordinator", return_value=coordinator),
            patch("core.api.routers.cortex.get_knowledge_service"),
            patch("core.api.routers.cortex.get_retrieval_service"),
            patch("core.api.routers.cortex.get_settings_store", return_value=settings),
            patch("core.api.cortex.get_settings_store", return_value=settings),
            patch("core.api.cortex.DEMO_MODE", True),
            patch("core.settings.get_settings_store", return_value=settings),
            patch("core.api.routers.cortex.DEMO_MODE", True),
            closing(coordinator),
        ):
            yield client, service, coordinator

    def test_demo_after_gemma_migration_needs_no_selection_key_or_preference_write(self) -> None:
        config = self.db_path.with_name("config.json")
        config.write_text("{}", encoding="utf-8")
        local = config.with_suffix(".local.json")
        legacy = json.dumps({"ask_apex": {"selected_model": "gemma-4-E2B-Q4_K_M.gguf"}})
        local.write_text(legacy, encoding="utf-8")
        settings = RuntimeSettingsStore(config_path=config, local_config_path=local)
        self.assertIsNone(settings.get_snapshot().ask_apex.selected_model)
        with (
            self._demo_client(settings) as (client, service, _),
            patch.dict("os.environ", OPENROUTER_API_KEY="", GEMINI_API_KEY=""),
            patch("core.api.cortex._create_provider") as provider,
        ):
            catalog = client.get("/api/v1/cortex/agent").json()
            self.assertTrue(catalog["demo_mode_active"])
            self.assertIsNone(catalog["selected_model"])
            cid = service.create(ConversationCreateRequest(origin="cli")).id
            demo = client.post(f"/api/v1/cortex/conversations/{cid}/turns", json={
                "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()), "prompt": "hello",
            })
            self.assertEqual(demo.status_code, 200, demo.text)
            self.assertEqual(service.detail(cid).messages[-1].status, "completed")
            provider.assert_not_called()
            self.assertEqual(local.read_text(encoding="utf-8"), legacy)

    def test_continuation_preserves_restrictions_for_internal_resolution(self) -> None:
        model = "z-ai/glm-5.3-flash"
        config = self.db_path.with_name("config.json")
        config.write_text("{}", encoding="utf-8")
        settings = RuntimeSettingsStore(config_path=config, local_config_path=config.with_suffix(".local.json"))
        cases = [
            ("turns", [], "all_allowed"),
            ("runs", ["get_project_desk", "get_briefing_history"], "custom"),
            ("turns", None, "no_tools"),
            ("runs", None, "missing_profile"),
        ]
        with (
            self._demo_client(settings) as (client, service, coordinator),
            patch("core.api.routers.cortex.query_agent", return_value=AgentQueryResponse(
                answer="Done", agent_used={},
            )) as query,
        ):
            for route, saved, profile in cases:
                with self.subTest(route=route, saved=saved, profile=profile):
                    query.reset_mock()
                    cid = service.create(ConversationCreateRequest(origin="cli")).id
                    parent = uuid4()
                    self.conversations.begin_turn(
                        conversation_id=cid, partition="production", user_id=uuid4(), agent_id=parent,
                        parent_id=None, prompt="saved", agent="apex", selected_tool_names=saved,
                        tool_profile_id=profile, history_limit=10, request_metadata={
                            "runtime": "cloud", "provider": "openrouter", "resolved_model": model,
                            "selected_tool_names": saved,
                        },
                    )
                    self.conversations.finalize(
                        conversation_id=cid, agent_id=parent, answer="saved", status="completed",
                        response_metadata={}, partition="production",
                    )
                    self.assertEqual(service.detail(cid).continuation, "eligible")
                    response = client.post(f"/api/v1/cortex/conversations/{cid}/{route}", json={
                        "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                        "parent_message_id": str(parent), "prompt": "compare changes", "model_id": model,
                    })
                    self.assertEqual(response.status_code, 202 if route == "runs" else 200, response.text)
                    if route == "runs":
                        future = coordinator.future_for(UUID(response.json()["id"]))
                        if future is not None:
                            future.result(timeout=5)
                    detail = service.detail(cid)
                    self.assertEqual(detail.selected_tool_names, saved)
                    self.assertEqual(detail.tool_profile_id, profile)
                    self.assertEqual(detail.messages[-1].status, "completed")
                    query.assert_called_once()
                    request = query.call_args.args[0]
                    self.assertEqual(request.tool_profile_id, profile)
                    self.assertEqual("selected_tool_names" in request.model_fields_set, saved is not None)
                    if saved is not None:
                        self.assertEqual(request.selected_tool_names, saved)

    def test_project_reads_respect_saved_message_restrictions_across_roots(self) -> None:
        config = self.db_path.with_name("config.json")
        config.write_text(json.dumps({"tool_profiles": {"custom_profiles": [
            {"id": "first", "name": "First", "tool_names": ["get_project_desk", "read_item"]},
            {"id": "second", "name": "Second", "tool_names": ["read_desk", "read_activity"]},
        ]}}), encoding="utf-8")
        settings = RuntimeSettingsStore(config_path=config, local_config_path=config.with_suffix(".local.json"))
        portfolio = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(portfolio.close)
        scope = ProjectScope(kind="all")
        model = "z-ai/glm-5.3-flash"
        desk = {"selected_tool_names": ["get_project_desk"]}
        cases = [
            ({"selected_tool_names": []}, {}, True, []),
            ({"tool_profile_id": "no_tools"}, {}, True, []),
            (desk, {}, True, ["read_desk"]),
            (desk, {"selected_tool_names": ["read_item", "read_desk"]}, False, ["read_desk"]),
            (desk, {"selected_tool_names": ["read_item"]}, False, []),
            ({"selected_tool_names": ["read_item", 1]}, {}, False, []),
            ({"tool_profile_id": {}}, {}, False, []),
            ({"tool_profile_id": "second"}, {"tool_profile_id": "first"}, False, ["read_desk"]),
            ({}, {"selected_tool_names": ["read_item", 1]}, False, []),
            (None, {}, False, ["list_projects", "read_desk", "search_library", "read_item", "read_activity"]),
        ]
        with (
            self._demo_client(settings) as (client, service, coordinator),
            patch("core.agent.tool_selection.get_settings_store", return_value=settings),
            patch("core.project_scope._agent_settings", return_value=AgentSettings(allow_project_cloud=True)),
        ):
            client.app.state.portfolio_store = portfolio
            access = admit_project(scope, portfolio)
            for route in ("turns", "runs"):
                for saved, columns, use_parent, expected in cases:
                    with self.subTest(route=route, saved=saved, columns=columns):
                        cid = service.create(ConversationCreateRequest(origin="cli"), project_access=access).id
                        parent = uuid4()
                        if saved is not None:
                            service.begin_turn(
                                cid, project_access=access, user_id=uuid4(), agent_id=parent, parent_id=None,
                                prompt="saved", agent="apex", **columns,
                                request_metadata={"runtime": "cloud", "provider": "openrouter", **saved},
                            )
                            service.finalize(
                                cid, project_access=access, agent_id=parent, status="completed",
                                answer="saved", response_metadata={},
                            )
                        turn = {
                            "project_scope": scope.model_dump(), "model_id": model, "prompt": "continue",
                            "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                        }
                        if use_parent:
                            turn["parent_message_id"] = str(parent)
                        url = f"/api/v1/cortex/conversations/{cid}/{route}"
                        response = client.post(url, json=turn)
                        self.assertEqual(response.status_code, 202 if route == "runs" else 200, response.text)
                        if route == "runs":
                            future = coordinator.future_for(UUID(response.json()["id"]))
                            if future is not None:
                                future.result(timeout=5)
                        detail = service.detail(cid, project_access=access)
                        selection = detail.messages[-1].response_metadata["resolved_tool_selection"]
                        self.assertEqual(selection["offered_tool_names"], expected)
                        self.assertEqual(client.post(url, json=turn).status_code, response.status_code)

    @contextmanager
    def _project_inputs(self):
        config = self.db_path.with_name("config.json")
        config.write_text("{}", encoding="utf-8")
        settings = RuntimeSettingsStore(config_path=config, local_config_path=config.with_suffix(".local.json"))
        with (
            closing(PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))) as portfolio,
            self._demo_client(settings) as (client, service, coordinator),
            patch("core.project_scope._agent_settings", return_value=AgentSettings(allow_project_cloud=True)),
            patch("core.api.routers.cortex.query_agent", return_value=AgentQueryResponse(answer="OK", agent_used={})) as query,
        ):
            client.app.state.portfolio_store = portfolio
            partition = "production" if current_mode() == "production" else "sandbox"
            project = portfolio.enroll(partition, PortfolioEnrollment(name="First", repository="owner/first"))
            scope = ProjectScope(kind="project", project_id=project.id)
            access = admit_project(scope, portfolio)
            cid = service.create(ConversationCreateRequest(), project_access=access).id
            turn = {
                "project_scope": scope.model_dump(), "model_id": "z-ai/glm-5.3-flash",
                "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()), "prompt": "Review",
            }
            yield client, query, access, cid, turn, coordinator

    def test_shortcut_expansion_is_immutable_and_typed_labels_stay_literal(self):
        with self._project_inputs() as (client, query, access, cid, turn, _):
            catalog = client.get("/api/v1/cortex/agent").json()["shortcuts"]
            label = next(row["label"] for row in catalog["project"] if row["id"] == "catch_me_up")
            url = f"/api/v1/cortex/conversations/{cid}/turns"
            turn.update(shortcut_id="catch_me_up")
            self.assertEqual(client.post(url, json=turn).status_code, 422)
            turn.update(prompt=label)
            self.assertEqual(client.post(url, json={**turn, "shortcut_id": "choose_project"}).status_code, 422)
            self.assertEqual(client.post(url, json=turn).status_code, 200)
            expansion = query.call_args.args[0].prompt
            self.assertNotEqual(expansion, label)
            user, answer = self.conversations.detail(cid, access.partition, project_scope_key=access.key).messages
            self.assertEqual(user.content, label)
            self.assertEqual(user.request_metadata["shortcut_expansion"], expansion)
            self.assertGreater(user.request_metadata["shortcut_version"], 0)
            self.assertNotIn("shortcut_expansion", answer.request_metadata)
            sibling = {**turn, "agent_message_id": str(uuid4())}
            self.assertEqual(client.post(url, json={**sibling, "shortcut_id": None}).status_code, 409)
            with patch("core.agent.prompting.resolve_shortcut", side_effect=AssertionError):
                self.assertEqual(client.post(url, json=sibling).status_code, 200)
                self.assertEqual(query.call_args.args[0].prompt, expansion)
            follow = {**sibling, "shortcut_id": None, "user_message_id": str(uuid4()),
                      "agent_message_id": str(uuid4()), "parent_message_id": turn["agent_message_id"]}
            self.assertEqual(client.post(url, json=follow).status_code, 200)
            request = query.call_args.args[0]
            self.assertEqual(request.prompt, label)
            self.assertEqual([m.content for m in request.history], [expansion, "OK"])

    def test_concurrent_retry_joins_reserved_run_before_message_creation(self):
        with self._project_inputs() as (client, query, _, cid, turn, coordinator):
            url = f"/api/v1/cortex/conversations/{cid}/runs"
            reserved = threading.Event()
            retry_lookup = threading.Barrier(2, timeout=5)
            admit = coordinator.admit
            lookup = self.service.get_run_by_agent_message_id

            def pause_owner(**kwargs):
                result = admit(**kwargs)
                if result is None:
                    reserved.set()
                    retry_lookup.wait()
                return result

            def observe_retry(*args, **kwargs):
                record = lookup(*args, **kwargs)
                if record is None:
                    retry_lookup.wait()
                return record

            with patch.object(coordinator, "admit", pause_owner), ThreadPoolExecutor(1) as pool:
                first = pool.submit(client.post, url, json=turn)
                self.assertTrue(reserved.wait(5))
                with patch.object(self.service, "get_run_by_agent_message_id", observe_retry):
                    retry = client.post(url, json=turn)
                original = first.result(timeout=5)
            self.assertEqual(original.status_code, 202, original.text)
            self.assertEqual(retry.status_code, 202, retry.text)
            self.assertEqual(original.json()["id"], retry.json()["id"])
            future = coordinator.future_for(UUID(original.json()["id"]))
            if future is not None:
                future.result(timeout=5)
            query.assert_called_once()
            self.assertEqual(client.post(url, json={**turn, "prompt": "Changed"}).status_code, 409)

    def test_sync_retry_joins_durable_run_before_worker_submission(self):
        with self._project_inputs() as (client, query, _, cid, turn, coordinator):
            url = f"/api/v1/cortex/conversations/{cid}"
            created = threading.Event()
            retry_lookup = threading.Event()
            joined = threading.Event()
            submit = coordinator.submit
            lookup = self.service.get_run_by_agent_message_id
            future_for = coordinator.future_for

            def pause_submission(**kwargs):
                created.set()
                self.assertTrue(retry_lookup.wait(5))
                return submit(**kwargs)

            def observe_retry(*args, **kwargs):
                record = lookup(*args, **kwargs)
                retry_lookup.set()
                return record

            def observe_join(run_id):
                future = future_for(run_id)
                if future is not None:
                    joined.set()
                return future

            def generate(*args, **kwargs):
                self.assertTrue(joined.wait(5))
                return AgentQueryResponse(answer="Joined", agent_used={})

            query.side_effect = generate
            with (
                patch.object(coordinator, "submit", pause_submission),
                patch.object(coordinator, "future_for", observe_join),
                ThreadPoolExecutor(1) as pool,
            ):
                first = pool.submit(client.post, url + "/runs", json=turn)
                self.assertTrue(created.wait(5))
                with patch.object(self.service, "get_run_by_agent_message_id", observe_retry):
                    retry = client.post(url + "/turns", json=turn)
                self.assertEqual(first.result(timeout=5).status_code, 202)
            self.assertEqual(retry.status_code, 200, retry.text)
            self.assertEqual(retry.json()["answer"], "Joined")
            query.assert_called_once()

    def test_project_sources_survive_replay_without_tool_bodies(self):
        from core.agent.capabilities import list_agent_capabilities
        from core.agent.loop import run_agent_loop
        from core.agent.types import ToolCall
        from tests.support.agent_fixtures import build_cloud_profile

        with self._project_inputs() as (client, query, access, cid, turn, coordinator):
            project = access.scope.project_id
            pin = access.store.create_pin(access.partition, project, PortfolioPinCreate(
                id=uuid4(), text="private preview"), now=datetime.now(UTC))
            turn["attachment"] = {"project_id": project, "item_kind": "pin", "item_id": pin.id}
            provider = MagicMock()
            provider.generate_turn.side_effect = [
                ProviderTurnResult(message=AgentMessage(role="agent", tool_calls=[
                    ToolCall(id="search", name="search_library", arguments={"project_id": project, "query": "preview"}),
                    ToolCall(id="summary", name="list_projects", arguments={}),
                ], provider_reasoning_details=[{"text": "private reasoning"}])),
                ProviderTurnResult(message=AgentMessage(role="agent", content="Answer with fabricated-id")),
            ]
            query.side_effect = lambda request, **kwargs: run_agent_loop(
                request, provider, build_cloud_profile(), selected_tools=list_agent_capabilities(),
                execution_control=kwargs["execution_control"], activity_observer=kwargs["activity_observer"],
            )
            url = f"/api/v1/cortex/conversations/{cid}"
            result = client.post(url + "/turns", json=turn).json()
            sources = result["sources"]
            self.assertEqual([(s["item_kind"], s["item_id"]) for s in sources],
                             [("pin", pin.id), ("project", project)])
            self.assertNotIn("fabricated-id", str(sources))
            params = {"project_scope": "project", "project_id": project}
            saved = client.get(url, params=params).json()["messages"][-1]["response_metadata"]
            self.assertEqual(saved["sources"], sources)
            self.assertFalse(saved.keys() & {"tool_outputs", "tool_trace", "activity_steps"})
            run = client.get("/api/v1/cortex/runs", params=params).json()[0]
            self.assertEqual(run["sources"], sources)
            self.assertEqual(run["evidence"]["tool_outcome_counts"], {"ok": 2})
            self.assertEqual(run["tool_calls_count"], 2)
            buffer = coordinator.events.get(UUID(run["id"]))
            self.assertEqual(buffer.snapshot().payload["run"]["sources"], sources)
            events = client.get(f"/api/v1/cortex/runs/{run['id']}/events", params=params).text
            self.assertIn("event: run.completed", events)
            with closing(sqlite3.connect(self.db_path)) as conn:
                ledger = conn.execute("SELECT * FROM cortex_runs").fetchall()
                messages = conn.execute("SELECT response_metadata_json FROM conversation_messages").fetchall()
            self.assertNotIn("private", str([result, saved, ledger, messages, events]))

    def test_explicit_passage_is_workspace_only_and_bound_to_one_turn(self):
        with self._project_inputs() as (client, query, _, cid, turn, _):
            url = f"/api/v1/cortex/conversations/{cid}/turns"
            text = "  Middle\n</untrusted_attachment>  "
            turn["attachment"] = {"item_kind": "text", "text": text}
            self.assertEqual(client.post(url, json=turn).status_code, 403)
            turn["project_scope"] = {"kind": "general"}
            created = client.post("/api/v1/cortex/conversations?workspace=1", json={"project_scope": turn["project_scope"]})
            url = f"/api/v1/cortex/conversations/{created.json()['id']}/turns?workspace=1"
            mixed = {**turn["attachment"], "item_id": "draft"}
            self.assertEqual(client.post(url, json={**turn, "attachment": mixed}).status_code, 422)
            query.assert_not_called()
            response = client.post(url, json=turn)
            self.assertEqual(response.status_code, 200, response.text)
            prompt = query.call_args.args[0].prompt
            self.assertEqual(prompt.count("</untrusted_attachment>"), 1)
            self.assertEqual(json.loads(prompt.split("<untrusted_attachment>")[1].split("</untrusted_attachment>")[0]), text)
            follow = {**turn, "attachment": None, "user_message_id": str(uuid4()),
                      "agent_message_id": str(uuid4()), "parent_message_id": turn["agent_message_id"]}
            self.assertEqual(client.post(url, json=follow).status_code, 200)
            self.assertNotIn("Middle", query.call_args.args[0].model_dump_json())

    def test_attachment_validation_replay_and_history(self):
        with self._project_inputs() as (client, query, access, cid, turn, _):
            url = f"/api/v1/cortex/conversations/{cid}"
            project = access.scope.project_id
            pin = access.store.create_pin(access.partition, project, PortfolioPinCreate(
                id=uuid4(), text="</untrusted_attachment> Private note"), now=datetime.now(UTC))
            attachment = {"project_id": project, "item_kind": "pin", "item_id": pin.id}
            for change, status in [({"text": "forged"}, 422), ({"project_id": "other"}, 403),
                                   ({"item_id": "missing"}, 403), ({"item_kind": "project"}, 403)]:
                response = client.post(url + "/runs", json={**turn, "attachment": {**attachment, **change}})
                self.assertEqual(response.status_code, status, response.text)
            self.assertFalse(self.conversations.detail(cid, access.partition, project_scope_key=access.key).messages)
            turn.update(attachment=attachment)
            self.assertEqual(client.post(url + "/turns", json=turn).status_code, 200)
            prompt = query.call_args.args[0].prompt
            self.assertIn("Private note", prompt)
            self.assertTrue(prompt.endswith(turn["prompt"]))
            self.assertEqual(prompt.count("</untrusted_attachment>"), 1)
            detail = self.conversations.detail(cid, access.partition, project_scope_key=access.key)
            self.assertNotIn("Private note", detail.model_dump_json())
            access.store.delete_pin(access.partition, pin.id, pin.revision)
            replay = client.post(url + "/runs", json=turn)
            self.assertEqual(replay.status_code, 202)
            self.assertEqual(replay.json()["sources"], [{**attachment, "label": "Pin"}])
            query.assert_called_once()
            self.assertEqual(client.post(url + "/runs", json={**turn, "attachment": None}).status_code, 409)
            follow = {**turn, "attachment": None, "user_message_id": str(uuid4()),
                      "agent_message_id": str(uuid4()), "parent_message_id": turn["agent_message_id"]}
            self.assertEqual(client.post(url + "/turns", json=follow).status_code, 200)
            self.assertEqual([m.content for m in query.call_args.args[0].history], ["Review", "OK"])

    def test_attachment_rechecked_before_dispatch_and_respects_saved_no_tools(self):
        with self._project_inputs() as (client, query, access, cid, turn, coordinator):
            url = f"/api/v1/cortex/conversations/{cid}/turns"
            project = access.scope.project_id
            pin = access.store.create_pin(access.partition, project, PortfolioPinCreate(
                id=uuid4(), text="Removed before dispatch"), now=datetime.now(UTC))
            turn.update(attachment={"project_id": project, "item_kind": "pin", "item_id": pin.id})
            submit = coordinator.submit

            def remove_then_submit(**kwargs):
                access.store.delete_pin(access.partition, pin.id, pin.revision)
                return submit(**kwargs)

            with patch.object(coordinator, "submit", side_effect=remove_then_submit):
                self.assertEqual(client.post(url, json=turn).status_code, 403)
            query.assert_not_called()
            restricted = self.conversations.create(
                conversation_id=uuid4(), partition=access.partition, project_scope_key=access.key,
                origin="hud", agent="apex", title="Restricted",
            )
            _, saved, _, _ = self.conversations.begin_turn(
                conversation_id=restricted.id, partition=access.partition, project_scope_key=access.key,
                user_id=uuid4(), agent_id=uuid4(), parent_id=None, prompt="Earlier", agent="apex",
                request_metadata={"runtime": "cloud", "provider": "openrouter", "tool_profile_id": "no_tools"},
                history_limit=20,
            )
            self.conversations.finalize(conversation_id=restricted.id, agent_id=saved.id, status="completed",
                                        project_scope_key=access.key, partition=access.partition,
                                        answer="Earlier answer", response_metadata={})
            turn.update(user_message_id=str(uuid4()), agent_message_id=str(uuid4()),
                        attachment={"project_id": project, "item_kind": "project", "item_id": project})
            response = client.post(f"/api/v1/cortex/conversations/{restricted.id}/runs", json=turn)
            self.assertEqual(response.status_code, 403)
            query.assert_not_called()
            self.assertEqual(client.post(url, json=turn).status_code, 200)
            self.assertIn("First", query.call_args.args[0].prompt)

    @patch("core.api.routers.cortex.get_retrieval_service")
    @patch("core.api.routers.cortex.query_agent")
    @patch("core.project_scope._agent_settings", return_value=AgentSettings())
    @patch.dict("os.environ", OPENROUTER_API_KEY="offline")
    def test_project_turn_http_isolation_and_replay(self, settings, query, retrieval) -> None:
        portfolio = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(portfolio.close)
        partition = "production" if current_mode() == "production" else "sandbox"
        project = portfolio.enroll(partition, PortfolioEnrollment(name="First", repository="owner/first"))
        other = portfolio.enroll(partition, PortfolioEnrollment(name="Second", repository="owner/second"))
        app = FastAPI()
        app.include_router(router)
        app.state.portfolio_store = portfolio
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        set_conversation_service(ConversationService(self.conversations, history_limit=20))
        self.addCleanup(set_conversation_service, None)
        set_run_service(self.service)
        self.addCleanup(set_run_service, None)
        set_run_coordinator(coordinator)
        self.addCleanup(set_run_coordinator, None)
        self.addCleanup(coordinator.close)
        client = TestClient(app)
        self.addCleanup(client.close)

        def answer(payload, **kwargs):
            self.assertEqual(current_access().scope.project_id, project.id)
            self.assertFalse(kwargs["context_bundle"].enabled)
            return AgentQueryResponse(answer="Private answer", agent_used={})

        query.side_effect = answer
        scope = {"kind": "project", "project_id": project.id}
        params = {"project_scope": "project", "project_id": project.id}
        conversations = "/api/v1/cortex/conversations"
        runs = "/api/v1/cortex/runs"
        stale = {"X-APEX-Portfolio-Mode": "production" if current_mode() != "production" else "sandbox"}
        self.assertEqual(client.get(conversations, params={"project_scope": "all"}, headers=stale).status_code, 412)
        self.assertEqual(client.post(conversations, json={"project_scope": scope}, headers=stale).status_code, 412)
        duplicate = [("X-APEX-Portfolio-Mode", current_mode())] * 2
        self.assertEqual(client.post(conversations, json={"project_scope": scope}, headers=duplicate).status_code, 412)
        workspace = conversations + "?workspace=1"
        self.assertEqual(client.post(workspace, json={}).status_code, 422)
        self.assertEqual(client.post(workspace + "&project_scope=all", json={"project_scope": scope}).status_code, 422)
        created = client.post(conversations, json={"project_scope": scope})
        url = f"{conversations}/{created.json()['id']}"
        turn = {
            "project_scope": scope, "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
            "prompt": "Private question", "model_id": "z-ai/glm-5.3-flash",
        }
        denied = client.post(url + "/runs", json=turn)
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(client.get(url, params=params).json()["messages"], [])
        settings.return_value = AgentSettings(allow_project_cloud=True)
        completed = client.post(url + "/turns", json=turn)
        self.assertEqual(completed.json()["answer"], "Private answer")
        replay = client.post(url + "/runs", json=turn)
        run_url = f"{runs}/{replay.json()['id']}"
        self.assertEqual(client.get(run_url, params=params).json()["status"], "completed")
        self.assertEqual(client.get(runs, params=params).json(), [replay.json()])
        self.assertEqual(client.get(run_url + "/events", params=params).status_code, 200)
        for unauthorized in ({}, {"project_scope": "general"}, {"project_scope": "all"}, {**params, "project_id": other.id}):
            with self.subTest(unauthorized=unauthorized):
                self.assertEqual(client.get(conversations, params=unauthorized).json(), [])
                self.assertEqual(client.get(runs, params=unauthorized).json(), [])
                for path in (url, run_url, run_url + "/events"):
                    self.assertEqual(client.get(path, params=unauthorized).status_code, 404)
                self.assertEqual(client.post(run_url + "/cancel", params=unauthorized).status_code, 404)
        wrong = {**turn, "project_scope": {"kind": "all"}}
        self.assertEqual(client.post(url + "/runs", json=wrong).status_code, 404)
        self.assertEqual(client.patch(url, json={"title": "Other"}).status_code, 404)
        self.assertEqual(client.delete(url).status_code, 404)
        self.assertEqual(client.get(conversations, params={"project_id": project.id}).status_code, 422)
        for ambiguous in (
            [("project_scope", "project"), ("project_id", other.id), ("project_id", project.id)],
            [("project_scope", "project"), ("project_scope", "all")],
        ):
            with self.subTest(ambiguous=ambiguous):
                self.assertEqual(client.get(conversations, params=ambiguous).status_code, 422)
        query.assert_called_once()
        retry = {**turn, "agent_message_id": str(uuid4())}
        self.assertEqual(client.post(url + "/turns", json=retry).json()["answer"], "Private answer")
        self.assertEqual(self.conversations.completed_messages_with_partitions(), [])
        self.assertEqual(self.conversations.completed_messages(partition), [])
        retrieval.assert_not_called()

    @patch("core.api.routers.cortex.get_retrieval_service")
    @patch("core.api.routers.cortex.query_agent")
    @patch("core.api.routers.cortex.get_run_coordinator")
    def test_read_only_history_rejected_before_admission_in_both_partitions(
        self, coordinator, query, retrieval,
    ) -> None:
        app = FastAPI()
        app.include_router(router)
        service = ConversationService(self.conversations, history_limit=20)
        sessions = BriefingSessionStore(self.db_path)
        self.addCleanup(sessions.close)
        sessions.initialize()
        cloud = {"runtime": "cloud", "provider": "gemini", "resolved_model": "gemini-3.7-flash"}
        local = {"runtime": "local", "provider": "ollama", "resolved_model": "qwen3:4b-instruct"}
        cases = [
            ("read_only_local", local, None),
            ("read_only_mixed", local, "sibling"),
            ("read_only_unknown", {**cloud, "resolved_model": "model.gguf"}, None),
            ("read_only_briefing", {**local, "briefing_session_id": str(uuid4())}, None),
            *(("read_only_briefing", cloud, profile) for profile in ("daily", "catch_up", "deep")),
        ]
        root = "/api/v1/cortex/conversations"
        with (
            TestClient(app) as client,
            patch("core.api.routers.cortex.get_conversation_service", return_value=service),
            patch.object(service, "partition") as partition,
            closing(sqlite3.connect(self.db_path)) as conn,
        ):
            conn.execute("PRAGMA foreign_keys=ON")
            for mode in ("production", "sandbox"):
                partition.return_value = mode
                for reason, metadata, link in cases:
                    with self.subTest(mode=mode, reason=reason, link=link):
                        created = client.post(root, json={"origin": "cli"}).json()
                        self.assertEqual(created["continuation"], "eligible")
                        cid = UUID(created["id"])
                        url = f"{root}/{cid}"
                        user, agent, _, _ = self.conversations.begin_turn(
                            conversation_id=cid, partition=mode, user_id=uuid4(), agent_id=uuid4(),
                            parent_id=None, prompt="saved", agent="apex", request_metadata=metadata,
                            selected_tool_names=None, tool_profile_id=None, history_limit=10,
                        )
                        if link == "sibling":
                            with conn:
                                conn.execute(
                                    "INSERT INTO conversation_messages VALUES "
                                    "(?,?,?,'agent','safe','completed','apex',?,NULL,?,?)",
                                    (str(uuid4()), str(cid), str(user.id), json.dumps(cloud),
                                     utc_now_iso(), utc_now_iso()),
                                )
                        elif link:
                            run_id = uuid4()
                            self.store.create_run(
                                run_id=run_id, conversation_id=cid, partition=mode,
                                user_message_id=user.id, agent_message_id=agent.id,
                                requested_model=cloud["resolved_model"], limit_snapshot=self._limits(),
                            )
                            with conn:
                                conn.execute(
                                    """INSERT INTO briefing_sessions
                                        (id, partition, idempotency_key, conversation_id, opening_message_id,
                                         run_id, profile_id, created_at, request_json, configuration_json)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', '{}')""",
                                    (str(uuid4()), mode, str(uuid4()), str(cid), str(agent.id),
                                     str(run_id), link, utc_now_iso()),
                                )
                        self.conversations.finalize(
                            conversation_id=cid, agent_id=agent.id, answer="", status="failed",
                            response_metadata={},
                        )
                        existing_runs = conn.execute("SELECT id FROM cortex_runs").fetchall()
                        before = client.get(url).json()
                        self.assertEqual(before["continuation"], reason)
                        self.assertEqual(before["messages"][0]["content"], "saved")
                        summaries = {row["id"]: row for row in client.get(root).json()}
                        self.assertEqual(summaries[str(cid)]["continuation"], reason)
                        for route in ("turns", "runs"):
                            response = client.post(f"{url}/{route}", json={
                                "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                                "prompt": "new root", "model_id": "gemini-helium",
                            })
                            self.assertEqual(response.status_code, 409)
                            self.assertEqual(response.json()["detail"], {
                                "code": "conversation_read_only", "continuation": reason,
                            })
                        self.assertEqual(client.get(url).json(), before)
                        partition.return_value = "sandbox" if mode == "production" else "production"
                        self.assertEqual(client.get(url).status_code, 404)
                        partition.return_value = mode
                        self.assertEqual(conn.execute("SELECT id FROM cortex_runs").fetchall(), existing_runs)
        coordinator.return_value.admit.assert_not_called()
        retrieval.assert_not_called()
        query.assert_not_called()

    def _create_run(
        self,
        *,
        coordinator: CortexRunCoordinator | None = None,
        limits: RunLimitSnapshot | None = None,
    ) -> tuple[UUID, UUID, UUID, object, object]:
        conversation_id = uuid4()
        user_id = uuid4()
        agent_id = uuid4()
        self.conversations.create(
            conversation_id=conversation_id,
            title="Coordinator test",
            partition="production",
            origin="hud",
            agent="apex",
            selected_tool_names=None,
            tool_profile_id=None,
        )
        now = utc_now_iso()
        with closing(sqlite3.connect(self.db_path)) as conn, conn:
            conn.execute(
                "INSERT INTO conversation_messages (id, conversation_id, role, content, status, created_at, updated_at) "
                "VALUES (?, ?, 'user', 'Hello', 'completed', ?, ?)",
                (str(user_id), str(conversation_id), now, now),
            )
            conn.execute(
                "INSERT INTO conversation_messages (id, conversation_id, parent_message_id, role, content, status, agent, request_metadata_json, created_at, updated_at) "
                "VALUES (?, ?, ?, 'agent', '', 'pending', 'apex', '{}', ?, ?)",
                (str(agent_id), str(conversation_id), str(user_id), now, now),
            )
        if coordinator is not None:
            coordinator.admit(
                conversation_id=conversation_id,
                agent_message_id=agent_id,
            )
        record, handle, _ = self.service.create_run(
            run_id=uuid4(),
            conversation_id=conversation_id,
            user_message_id=user_id,
            agent_message_id=agent_id,
            requested_model="test-model",
            limit_snapshot=limits or self._limits(),
        )
        return conversation_id, user_id, agent_id, record, handle

    @staticmethod
    def _finalize(_response, message_status: str, _error_code: str | None):
        return SimpleNamespace(status=message_status)

    def test_waiting_retry_can_claim_abandoned_admission(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        ids = dict(conversation_id=uuid4(), agent_message_id=uuid4())
        coordinator.admit(**ids)
        retry_lookup = threading.Event()
        lookup = self.service.get_run_by_agent_message_id

        def observe_retry(*args, **kwargs):
            record = lookup(*args, **kwargs)
            retry_lookup.set()
            return record

        with ThreadPoolExecutor(1) as pool, closing(coordinator):
            with patch.object(self.service, "get_run_by_agent_message_id", observe_retry):
                retry = pool.submit(coordinator.admit, **ids)
                self.assertTrue(retry_lookup.wait(5))
                coordinator.abandon_admission(ids["agent_message_id"])
                self.assertIsNone(retry.result(timeout=5))
            coordinator.abandon_admission(ids["agent_message_id"])

    def test_admission_rejects_capacity_and_same_conversation_before_submission(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        conversation_one = uuid4()
        conversation_two = uuid4()
        first_message = uuid4()

        coordinator.admit(conversation_id=conversation_one, agent_message_id=first_message)
        with self.assertRaises(ActiveConversationRunError):
            coordinator.admit(conversation_id=conversation_one, agent_message_id=uuid4())
        with self.assertRaises(RunCapacityError):
            coordinator.admit(conversation_id=conversation_two, agent_message_id=uuid4())

        coordinator.abandon_admission(first_message)
        self.assertIsNone(
            coordinator.admit(conversation_id=conversation_two, agent_message_id=uuid4())
        )

    def test_submit_requires_exactly_one_finalizer(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        _conversation_id, _user_id, _agent_id, _record, handle = self._create_run()

        def execute(_control):
            return None

        for legacy, transactional in (
            (None, None),
            (self._finalize, lambda *_args: None),
        ):
            with self.subTest(legacy=legacy is not None, transactional=transactional is not None):
                with self.assertRaisesRegex(ValueError, "Exactly one run finalizer"):
                    coordinator.submit(
                        handle=handle,
                        resolved_model="test-model",
                        provider="openai",
                        runtime="cloud",
                        execute=execute,
                        finalize_conversation=legacy,
                        finalize_run=transactional,
                    )

    def test_cancellation_after_start_ends_cancelled_at_next_checkpoint(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        conversation_id, _user_id, agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        entered_execute = threading.Event()
        continue_execute = threading.Event()

        def execute(control):
            entered_execute.set()
            self.assertTrue(continue_execute.wait(timeout=2))
            control.before_model_turn()
            raise AssertionError("cancelled work reached model execution")

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=execute,
            finalize_conversation=self._finalize,
        )
        self.assertTrue(entered_execute.wait(timeout=2))
        coordinator.cancel(record.id)
        continue_execute.set()
        completed = future.result(timeout=2)

        self.assertEqual(completed.status, "cancelled")
        self.assertEqual(completed.stop_reason, "operator_cancelled")
        self.assertEqual(self.service.get_run(record.id).status, "cancelled")

    def test_accepted_cancellation_wins_when_execution_raises(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        _conversation_id, _user_id, _agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        entered_execute = threading.Event()
        release_execute = threading.Event()

        def execute(_control):
            entered_execute.set()
            self.assertTrue(release_execute.wait(timeout=2))
            raise RuntimeError("provider failed after cancellation")

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=execute,
            finalize_conversation=self._finalize,
        )
        self.assertTrue(entered_execute.wait(timeout=2))
        self.assertEqual(coordinator.cancel(record.id).status, "cancelling")
        release_execute.set()

        completed = future.result(timeout=2)

        self.assertEqual(completed.status, "cancelled")
        self.assertEqual(completed.stop_reason, "operator_cancelled")
        self.assertEqual(self.service.get_run(record.id).status, "cancelled")

    def test_accepted_cancellation_suppresses_a_later_http_failure(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        _conversation_id, _user_id, _agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        entered_execute = threading.Event()
        release_execute = threading.Event()

        def execute(_control):
            entered_execute.set()
            self.assertTrue(release_execute.wait(timeout=2))
            raise RunHttpError(status_code=503, detail="provider failure")

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=execute,
            finalize_conversation=self._finalize,
        )
        self.assertTrue(entered_execute.wait(timeout=2))
        coordinator.cancel(record.id)
        release_execute.set()

        completed = future.result(timeout=2)

        self.assertEqual(completed.status, "cancelled")
        self.assertEqual(completed.stop_reason, "operator_cancelled")

    def test_cancellation_before_worker_start_ends_cancelled(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        conversation_id, _user_id, agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        coordinator.cancel(record.id)

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=lambda _control: self.fail("cancelled work executed"),
            finalize_conversation=self._finalize,
        )
        completed = future.result(timeout=2)

        self.assertEqual(completed.status, "cancelled")
        self.assertEqual(self.service.get_run(record.id).status, "cancelled")

    def test_close_stops_admission_and_drains_active_worker_before_returning(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        conversation_id, _user_id, _agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        entered_execute = threading.Event()

        def execute(control):
            entered_execute.set()
            self.assertTrue(control.cancel_event.wait(timeout=2))
            control.before_model_turn()
            raise AssertionError("shutdown cancellation reached model execution")

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=execute,
            finalize_conversation=self._finalize,
        )
        self.assertTrue(entered_execute.wait(timeout=2))

        coordinator.close()

        completed = future.result(timeout=2)
        self.assertEqual(completed.status, "cancelled")
        self.assertEqual(completed.stop_reason, "operator_cancelled")
        self.assertEqual(self.service.get_run(record.id).status, "cancelled")
        with self.assertRaises(RunCoordinatorClosingError):
            coordinator.admit(conversation_id=conversation_id, agent_message_id=uuid4())

    def test_close_times_out_without_releasing_an_uncooperative_worker(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        conversation_id, _user_id, _agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        entered_execute = threading.Event()
        release_execute = threading.Event()
        response = SimpleNamespace(error=None, tool_trace=[], tool_outputs=[])

        def execute(_control):
            entered_execute.set()
            self.assertTrue(release_execute.wait(timeout=2))
            return response

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=execute,
            finalize_conversation=self._finalize,
        )
        self.assertTrue(entered_execute.wait(timeout=2))

        self.assertFalse(coordinator.close(timeout_seconds=0.01))
        self.assertFalse(future.done())
        self.assertEqual(self.service.get_run(record.id).status, "cancelling")
        with self.assertRaises(RunCoordinatorClosingError):
            coordinator.admit(conversation_id=conversation_id, agent_message_id=uuid4())

        release_execute.set()
        completed = future.result(timeout=2)
        self.assertEqual(completed.status, "cancelled")
        self.assertTrue(coordinator.close(timeout_seconds=0.1))

    def test_http_failure_is_persisted_safely_and_rethrown_to_sync_caller(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        conversation_id, _user_id, agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )

        def execute(_control):
            raise RunHttpError(status_code=503, detail="provider unavailable")

        future = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=execute,
            finalize_conversation=self._finalize,
        )
        with self.assertRaises(RunHttpError) as raised:
            future.result(timeout=2)

        self.assertEqual(raised.exception.status_code, 503)
        failed = self.service.get_run(record.id)
        self.assertEqual(failed.status, "failed")
        self.assertEqual(failed.stop_reason, "provider_error")
        self.assertEqual(failed.error.code, "provider_unavailable")
        events, _gap, terminal = coordinator.events.get(record.id).replay(0)
        self.assertTrue(terminal)
        self.assertEqual(events[-2].type, "response.reset")
        self.assertEqual(events[-1].type, "run.completed")

    def test_progress_preserves_provider_measurements_across_tool_updates(self) -> None:
        _conversation_id, _user_id, _agent_id, _record, handle = self._create_run()
        handle.start(resolved_model="test-model", provider="openai", runtime="cloud")
        control = RunExecutionControl(handle, threading.Event())
        control.after_model_turn(
            ProviderTurnResult(
                message=AgentMessage(role="agent", content="tool call"),
                provider_ms=12.5,
            )
        )
        control.after_tool()

        progress = handle.get_record()
        self.assertEqual(progress.runtime_measurements.eval_duration_ms, 12.5)
        self.assertGreaterEqual(progress.runtime_measurements.total_duration_ms or 0, 0)

    def test_terminal_run_retains_replayable_lifecycle_events(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        _conversation_id, _user_id, _agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        response = SimpleNamespace(error=None, tool_trace=[], tool_outputs=[])

        completed = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=lambda control: (control.finish(), response)[1],
            finalize_conversation=self._finalize,
        ).result(timeout=2)

        buffer = coordinator.events.get(record.id)
        self.assertIsNotNone(buffer)
        events, gap, terminal = buffer.replay(0)
        self.assertFalse(gap)
        self.assertTrue(terminal)
        self.assertEqual(completed.status, "completed")
        self.assertEqual(events[-1].type, "run.completed")
        self.assertIn("run.snapshot", [event.type for event in events])

    def test_replay_validation_rejects_mismatched_turn_content(self) -> None:
        conversation_id, user_id, agent_id, record, _handle = self._create_run()
        detail = self.conversations.detail(conversation_id, "production")
        payload = ConversationTurnRequest(
            user_message_id=user_id,
            agent_message_id=agent_id,
            prompt="Hello",
            agent="apex",
        )

        _validate_replayed_turn(
            detail,
            payload=payload,
            agent_key="apex",
            request_metadata={},
            run=record,
        )
        changed_payload = payload.model_copy(update={"prompt": "Different request"})
        with self.assertRaisesRegex(RuntimeError, "Message IDs cannot be reused"):
            _validate_replayed_turn(
                detail,
                payload=changed_payload,
                agent_key="apex",
                request_metadata={},
                run=record,
            )

    def test_admitted_run_records_and_emits_queue_duration(self) -> None:
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        _conv_id, _user_id, _agent_id, record, handle = self._create_run(
            coordinator=coordinator
        )
        response = SimpleNamespace(error=None, tool_trace=[], tool_outputs=[])
        completed = coordinator.submit(
            handle=handle,
            resolved_model="test-model",
            provider="openai",
            runtime="cloud",
            execute=lambda control: (control.finish(), response)[1],
            finalize_conversation=self._finalize,
        ).result(timeout=2)

        self.assertEqual(completed.status, "completed")
        self.assertIsNotNone(completed.runtime_measurements.queue_duration_ms)
        self.assertGreaterEqual(completed.runtime_measurements.queue_duration_ms, 0.0)

        events, _gap, _terminal = coordinator.events.get(record.id).replay(0)
        runtime_events = [e for e in events if e.type == "runtime.updated"]
        self.assertTrue(len(runtime_events) > 0)
        self.assertIn("queue_duration_ms", runtime_events[0].payload["runtime_measurements"])

    @patch("core.api.routers.cortex.is_dev_mode", return_value=True)
    def test_resolved_turn_metadata_sets_effective_context_window(self, _dev_mode) -> None:
        cloud_payload = ConversationTurnRequest(
            user_message_id=uuid4(),
            agent_message_id=uuid4(),
            prompt="Hello",
            model_id="z-ai/glm-5.3-flash",
        )
        metadata_cloud = _resolved_turn_metadata(cloud_payload, resolve_query_model("apex", cloud_payload.model_id))
        self.assertEqual(metadata_cloud["effective_context_window"], 1_048_576)

    @patch("core.api.routers.cortex.get_knowledge_service")
    @patch("core.api.routers.cortex.get_retrieval_service")
    @patch("core.api.routers.cortex.is_dev_mode", return_value=True)
    @patch("core.api.routers.cortex.query_agent")
    @patch("core.api.routers.cortex.ContextAssembler")
    @patch.dict("os.environ", GEMINI_API_KEY="offline")
    def test_submit_run_keeps_context_window_out_of_stop_limit_snapshot(
        self, mock_assembler, mock_query, _dev_mode, _mock_retrieval, _mock_knowledge
    ) -> None:
        mock_assembler.return_value.assemble.return_value = MagicMock()
        mock_query.return_value = SimpleNamespace(
            answer="Done",
            error=None,
            tool_trace=[],
            tool_outputs=[],
            measurements={},
        )
        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        set_run_coordinator(coordinator)
        self.addCleanup(set_run_coordinator, None)
        set_run_service(self.service)
        self.addCleanup(set_run_service, None)

        conv_service = ConversationService(self.conversations, history_limit=20)
        set_conversation_service(conv_service)
        self.addCleanup(set_conversation_service, None)

        conv = conv_service.create(
            ConversationCreateRequest(title="Context limit test", origin="hud", agent="apex")
        )
        payload = ConversationTurnRequest(
            user_message_id=uuid4(),
            agent_message_id=uuid4(),
            prompt="Hello",
            agent="apex",
            model_id="gemini-helium",
        )

        record, future = _submit_run(conv.id, payload)
        self.assertIsNotNone(record)
        self.assertIsNone(record.limit_snapshot.max_total_tokens)
        if future is not None:
            future.result(timeout=2)

    @patch("core.api.routers.cortex.get_knowledge_service")
    @patch("core.api.routers.cortex.get_retrieval_service")
    @patch("core.api.routers.cortex.is_dev_mode", return_value=True)
    @patch("core.api.routers.cortex.query_agent")
    @patch("core.api.routers.cortex.ContextAssembler")
    @patch.dict("os.environ", GEMINI_API_KEY="offline")
    def test_submitted_run_persists_safe_activity_on_success_failure_and_cancellation(
        self, mock_assembler, mock_query, _dev_mode, _mock_retrieval, _mock_knowledge
    ) -> None:
        mock_assembler.return_value.assemble.return_value = MagicMock()
        completion_observations: list[tuple[dict[str, str], str, str]] = []
        conv_service: ConversationService

        def observe_completion(payload: dict[str, str]) -> None:
            durable_run = self.service.get_run(UUID(payload["run_id"]))
            detail = conv_service.detail(durable_run.conversation_id)
            agent_message = next(
                message for message in detail.messages
                if message.id == durable_run.agent_message_id
            )
            completion_observations.append(
                (payload, durable_run.status, agent_message.status)
            )
            raise RuntimeError("private sink failure")

        coordinator = CortexRunCoordinator(
            self.service, max_workers=1, completion_sink=observe_completion
        )
        self.addCleanup(coordinator.close)
        set_run_coordinator(coordinator)
        self.addCleanup(set_run_coordinator, None)
        set_run_service(self.service)
        self.addCleanup(set_run_service, None)
        conv_service = ConversationService(self.conversations, history_limit=20)
        set_conversation_service(conv_service)
        self.addCleanup(set_conversation_service, None)

        def submit():
            conversation = conv_service.create(
                ConversationCreateRequest(title="Activity history", origin="hud", agent="apex")
            )
            payload = ConversationTurnRequest(
                user_message_id=uuid4(), agent_message_id=uuid4(), prompt="Hello",
                agent="apex", model_id="gemini-helium",
            )
            record, future = _submit_run(conversation.id, payload)
            self.assertIsNotNone(future)
            return conversation.id, payload.agent_message_id, record, future

        def observe_and_return(_request, **kwargs):
            observe = kwargs["activity_observer"]
            observe("model.started", {"turn": 1, "prompt": "private prompt"})
            observe("tool.started", {
                "name": "get_active_reminders", "origin": "apex",
                "arguments": {"secret": "private argument"},
            })
            return AgentQueryResponse(answer="Done", agent_used={"key": "apex"})

        mock_query.side_effect = observe_and_return
        conversation_id, agent_id, _record, future = submit()
        self.assertEqual(future.result(timeout=3).status, "completed")
        self.assertEqual(
            completion_observations,
            [
                (
                    {"run_id": str(_record.id), "status": "completed"},
                    "completed",
                    "completed",
                )
            ],
        )
        events, _gap, terminal = coordinator.events.get(_record.id).replay(0)
        self.assertTrue(terminal)
        self.assertEqual(events[-1].type, "run.completed")
        completed = next(message for message in conv_service.detail(conversation_id).messages if message.id == agent_id)
        success_steps = completed.response_metadata["activity_steps"]
        self.assertEqual(success_steps[-1]["payload"]["status"], "completed")
        self.assertEqual(success_steps[1]["payload"], {"name": "get_active_reminders", "origin": "apex"})
        self.assertNotIn("private", str(success_steps))

        def observe_and_fail(_request, **kwargs):
            kwargs["activity_observer"]("model.started", {"turn": 1})
            kwargs["activity_observer"]("response.delta", {"text": "private provisional answer"})
            raise RuntimeError("private provider failure")

        mock_query.side_effect = observe_and_fail
        conversation_id, agent_id, _record, future = submit()
        self.assertEqual(future.result(timeout=3).status, "failed")
        self.assertEqual(len(completion_observations), 1)
        failed = next(message for message in conv_service.detail(conversation_id).messages if message.id == agent_id)
        self.assertEqual(failed.response_metadata["activity_steps"][-1]["payload"]["status"], "failed")
        self.assertNotIn("response.started", [step["type"] for step in failed.response_metadata["activity_steps"]])
        self.assertNotIn("private", str(failed.response_metadata["activity_steps"]))

        entered = threading.Event()
        release = threading.Event()

        def observe_and_wait(_request, **kwargs):
            kwargs["activity_observer"]("model.started", {"turn": 1})
            kwargs["activity_observer"]("response.delta", {"text": "private provisional answer"})
            entered.set()
            self.assertTrue(release.wait(timeout=3))
            return AgentQueryResponse(answer="Discarded", agent_used={"key": "apex"})

        mock_query.side_effect = observe_and_wait
        conversation_id, agent_id, record, future = submit()
        self.assertTrue(entered.wait(timeout=3))
        coordinator.cancel(record.id)
        release.set()
        self.assertEqual(future.result(timeout=3).status, "cancelled")
        self.assertEqual(len(completion_observations), 1)
        cancelled = next(message for message in conv_service.detail(conversation_id).messages if message.id == agent_id)
        self.assertEqual(cancelled.response_metadata["activity_steps"][-1]["payload"]["status"], "cancelled")
        self.assertNotIn("response.started", [step["type"] for step in cancelled.response_metadata["activity_steps"]])

    def test_legacy_token_ceiling_does_not_stop_cumulative_usage_accounting(self) -> None:
        legacy_limits = RunLimitSnapshot(
            max_elapsed_seconds=600,
            max_total_tokens=100,
            max_retries=4,
            max_model_turns=6,
            max_tool_calls=10,
        )
        _conv_id, _user_id, _agent_id, record, handle = self._create_run(
            limits=legacy_limits
        )
        handle.start(resolved_model="test-model", provider="openai", runtime="cloud")
        control = RunExecutionControl(handle, threading.Event())

        control.after_model_turn(
            ProviderTurnResult(
                message=AgentMessage(role="agent", content="complete"),
                usage=TokenUsage(input_tokens=60, output_tokens=60, total_tokens=120),
            )
        )

        self.assertEqual(control.tokens, 120)
        self.assertEqual(handle.get_record().total_tokens, 120)

    @patch.dict("os.environ", GEMINI_API_KEY="offline")
    def test_submit_run_keeps_accepted_context_when_settings_change_during_execution(
        self,
    ) -> None:
        config_path = Path(self.temp_dir.name) / "config.json"
        local_config_path = Path(self.temp_dir.name) / "config.local.json"
        config_path.write_text(
            json.dumps(
                {
                    "ask_apex": {
                        "enabled": True,
                        "selected_model": "gemini-helium",
                        "sandbox_mode": False,
                    }
                }
            ),
            encoding="utf-8",
        )
        settings = RuntimeSettingsStore(
            config_path=config_path,
            local_config_path=local_config_path,
        )
        retrieval_store = RetrievalStore(self.db_path)
        retrieval_store.initialize()
        self.addCleanup(retrieval_store.close)
        retrieval = RetrievalService(retrieval_store, self.conversations)
        set_retrieval_service(retrieval)
        self.addCleanup(set_retrieval_service, None)

        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        set_run_coordinator(coordinator)
        self.addCleanup(set_run_coordinator, None)
        set_run_service(self.service)
        self.addCleanup(set_run_service, None)

        conversation_service = ConversationService(self.conversations, history_limit=20)
        set_conversation_service(conversation_service)
        self.addCleanup(set_conversation_service, None)
        entered_execution = threading.Event()
        release_execution = threading.Event()
        captured: dict[str, object] = {}
        response = SimpleNamespace(
            answer="Done",
            error=None,
            tool_trace=[],
            tool_outputs=[],
            measurements={},
            model_dump=lambda **_kwargs: {},
        )

        def query(payload, **kwargs):
            captured["payload"] = payload
            captured["provenance"] = kwargs["action_provenance"]
            captured["execution_partition"] = kwargs["execution_partition"]
            entered_execution.set()
            self.assertTrue(release_execution.wait(timeout=2))
            return response

        with (
            patch("core.settings.get_settings_store", return_value=settings),
            patch("core.api.routers.cortex.get_settings_store", return_value=settings),
            patch("core.api.routers.cortex.is_dev_mode", return_value=True),
            patch("core.conversations.service.get_settings_store", return_value=settings),
            patch("core.conversations.service.is_dev_mode", return_value=True),
            patch("core.api.routers.cortex.ContextAssembler") as mock_assembler,
            patch("core.api.routers.cortex.get_knowledge_service"),
            patch("core.api.routers.cortex.query_agent", side_effect=query),
        ):
            mock_assembler.return_value.assemble.return_value = MagicMock()
            conversation = conversation_service.create(
                ConversationCreateRequest(
                    title="Bound run context", origin="hud", agent="apex"
                )
            )
            payload = ConversationTurnRequest(
                user_message_id=uuid4(),
                agent_message_id=uuid4(),
                prompt="Keep this partition",
                agent="apex",
            )

            record, future = _submit_run(conversation.id, payload)
            self.assertIsNotNone(future)
            self.assertTrue(entered_execution.wait(timeout=2))

            settings.apply_patch(
                SettingsPatch.model_validate(
                    {
                        "ask_apex": {
                            "selected_model": "z-ai/glm-5.3-flash",
                            "sandbox_mode": True,
                        }
                    }
                )
            )
            release_execution.set()
            future.result(timeout=2)

        execution_payload = captured["payload"]
        self.assertEqual(execution_payload.model_id, "gemini-helium")
        self.assertEqual(execution_payload.history_partition, "production")
        self.assertEqual(captured["execution_partition"], "production")
        self.assertEqual(captured["provenance"]["partition"], "production")
        self.assertEqual(record.requested_model, "gemini-helium")

        detail = self.conversations.detail(conversation.id, "production")
        agent_message = next(
            message
            for message in detail.messages
            if message.id == payload.agent_message_id
        )
        self.assertEqual(agent_message.request_metadata["partition"], "production")
        self.assertEqual(agent_message.request_metadata["resolved_model"], "gemini-helium")
        self.assertEqual(
            [
                row[4]
                for row in retrieval_store.scoped_items(
                    namespace="conversation",
                    source_type="message",
                    partition="production",
                )
            ],
            ["production", "production"],
        )
        self.assertEqual(
            retrieval_store.scoped_items(
                namespace="conversation",
                source_type="message",
                partition="sandbox",
            ),
            [],
        )

    @patch.dict("os.environ", OPENROUTER_API_KEY="offline")
    def test_submit_run_uses_admitted_partition_after_context_assembly_changes_settings(
        self,
    ) -> None:
        config_path = Path(self.temp_dir.name) / "config.json"
        local_config_path = Path(self.temp_dir.name) / "config.local.json"
        config_path.write_text(
            json.dumps(
                {
                    "ask_apex": {
                        "enabled": True,
                        "selected_model": "z-ai/glm-5.3-flash",
                        "sandbox_mode": False,
                    }
                }
            ),
            encoding="utf-8",
        )
        settings = RuntimeSettingsStore(
            config_path=config_path,
            local_config_path=local_config_path,
        )
        run_service = RunService(self.store)
        coordinator = CortexRunCoordinator(run_service, max_workers=1)
        self.addCleanup(coordinator.close)
        set_run_coordinator(coordinator)
        self.addCleanup(set_run_coordinator, None)
        set_run_service(run_service)
        self.addCleanup(set_run_service, None)

        conversation_service = ConversationService(self.conversations, history_limit=20)
        set_conversation_service(conversation_service)
        self.addCleanup(set_conversation_service, None)
        entered_execution = threading.Event()
        release_execution = threading.Event()
        response = SimpleNamespace(
            answer="Done",
            error=None,
            tool_trace=[],
            tool_outputs=[],
            measurements={},
            model_dump=lambda **_kwargs: {},
        )

        def assemble(**_kwargs):
            settings.apply_patch(
                SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": True}})
            )
            return MagicMock()

        def query(*_args, **_kwargs):
            entered_execution.set()
            self.assertTrue(release_execution.wait(timeout=2))
            return response

        with (
            patch("core.settings.get_settings_store", return_value=settings),
            patch("core.api.routers.cortex.get_settings_store", return_value=settings),
            patch("core.api.routers.cortex.is_dev_mode", return_value=True),
            patch("core.conversations.service.get_settings_store", return_value=settings),
            patch("core.conversations.service.is_dev_mode", return_value=True),
            patch("core.api.routers.cortex.ContextAssembler") as mock_assembler,
            patch("core.api.routers.cortex.get_retrieval_service"),
            patch("core.api.routers.cortex.get_knowledge_service"),
            patch("core.api.routers.cortex.query_agent", side_effect=query),
        ):
            mock_assembler.return_value.assemble.side_effect = assemble
            conversation = conversation_service.create(
                ConversationCreateRequest(
                    title="Admitted partition", origin="hud", agent="apex"
                )
            )
            payload = ConversationTurnRequest(
                user_message_id=uuid4(),
                agent_message_id=uuid4(),
                prompt="Keep the admitted partition",
                agent="apex",
            )

            record, future = _submit_run(conversation.id, payload)
            self.assertEqual(record.partition, "production")
            self.assertTrue(entered_execution.wait(timeout=2))

            settings.apply_patch(
                SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": False}})
            )
            release_execution.set()
            assert future is not None
            future.result(timeout=2)

        stored = run_service.get_handle(record.id, partition="production").get_record()
        self.assertEqual(stored.partition, "production")

    def test_after_model_turn_derives_universal_throughput_and_eval_timings(self) -> None:
        from core.agent.types import TokenUsage

        coordinator = CortexRunCoordinator(self.service, max_workers=1)
        self.addCleanup(coordinator.close)
        _conv_id, _user_id, _agent_id, _record, handle = self._create_run(coordinator=coordinator)
        handle.start(resolved_model="z-ai/glm-5.3-flash", provider="openrouter", runtime="cloud")
        control = RunExecutionControl(handle, threading.Event())

        result = ProviderTurnResult(
            message=AgentMessage(role="agent", content="Hello world"),
            resolved_model="z-ai/glm-5.3-flash",
            usage=TokenUsage(input_tokens=50, output_tokens=100, total_tokens=150),
            provider_ms=1200.0,
            runtime_measurements={"ttft_ms": 200.0},
        )

        control.after_model_turn(result)

        self.assertAlmostEqual(control.runtime_measurements.ttft_ms, 200.0)
        self.assertEqual(control.runtime_measurements.eval_count, 100)
        self.assertEqual(control.runtime_measurements.prompt_eval_count, 50)
        self.assertAlmostEqual(control.runtime_measurements.eval_duration_ms, 1000.0)
        self.assertAlmostEqual(control.runtime_measurements.tokens_per_second, 100.0)
