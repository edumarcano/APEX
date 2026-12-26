"""Rehearse a local-generation profile upgrade on a disposable copy."""

import json
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.api.routers import briefings, cortex, system
from core.briefings.service import BriefingSessionQueries
from core.briefings.store import BriefingSessionStore
from core.conversations.service import ConversationService
from core.conversations.store import ConversationStore
from core.knowledge.service import KnowledgeService
from core.knowledge.store import KnowledgeStore
from core.retrieval.embedding import FastEmbedAdapter
from core.retrieval.service import RetrievalService
from core.retrieval.store import RetrievalStore
from core.runs.coordinator import CortexRunCoordinator
from core.runs.service import RunService
from core.runs.store import RunStore
from core.settings.store import RuntimeSettingsStore
from tests.support.briefings import seed_briefing


LOCAL = "gemma-4-E2B-Q4_K_M.gguf"
CLOUD = "z-ai/glm-5.3-flash"
CHATS = "/api/v1/cortex/conversations"
MEMORY = "Orchid private notebook"


@contextmanager
def stores(profile):
    with ExitStack() as stack:
        def open_store(kind):
            store = stack.enter_context(closing(kind(profile / "apex_memory.db")))
            store.initialize()
            return store

        yield (open_store(ConversationStore), open_store(RunStore), open_store(BriefingSessionStore),
               open_store(KnowledgeStore), open_store(RetrievalStore))


@contextmanager
def open_profile(profile):
    with stores(profile) as (chats, runs, sessions, knowledge, index), ExitStack() as stack:
        settings = RuntimeSettingsStore(
            config_path=profile / "config.json", local_config_path=profile / "config.local.json",
        )
        conversations = ConversationService(chats, history_limit=20)
        service = RunService(runs)
        coordinator = CortexRunCoordinator(service, max_workers=1)
        retrieval = RetrievalService(index, chats, adapter=FastEmbedAdapter(profile / "cache"))
        for target, instance in (
            ("core.settings.store._STORE", settings),
            ("core.conversations.service._service", conversations),
            ("core.runs.service._service", service),
            ("core.runs.coordinator._coordinator", coordinator),
            ("core.knowledge.service._service", KnowledgeService(knowledge)),
            ("core.retrieval.service._service", retrieval),
            ("core.briefings.service._queries", BriefingSessionQueries(sessions, conversations.partition)),
        ):
            stack.enter_context(patch(target, instance))
        stack.callback(retrieval.close, timeout_seconds=5)
        stack.callback(coordinator.close)
        app = FastAPI()
        for module in (system, cortex, briefings):
            app.include_router(module.router)
        yield stack.enter_context(TestClient(app))


def seed(profile):
    profile.mkdir()
    (profile / "config.json").write_text("{}", encoding="utf-8")
    (profile / "config.local.json").write_text(json.dumps({
        "user_designation": "Navigator",
        "modules": {"football": True},
        "llama_cpp": {"managed": True},
        "ask_apex": {
            "selected_model": LOCAL, "local": {"personal_context_enabled": True},
            "cloud": {"personal_context_enabled": False},
        },
    }), encoding="utf-8")
    mixed, cloud = uuid4(), uuid4()
    with stores(profile) as (chats, _, _, knowledge, _), closing(sqlite3.connect(profile / "apex_memory.db")) as conn:
        session = seed_briefing(conn)
        artifact, sources = conn.execute(
            "SELECT artifact_json, evidence_json FROM briefing_sessions WHERE id=?", (str(session),),
        ).fetchone()
        body = json.loads(artifact)["sections"][0]["items"][0]["body"]
        evidence = json.loads(sources)[0]
        source = knowledge.create_source(
            kind="manual", partition="production", locator="manual/orchid", original_text=MEMORY,
        )
        record = knowledge.create_record(
            partition="production", kind="note", text=MEMORY, source_ids=[source.id],
        )
        for cid, answer in ((mixed, "Orchid mixed branch"), (cloud, "Saved cloud reply")):
            chats.create(conversation_id=cid, partition="production", origin="hud", title=answer, agent="apex")
            user, agent, _, _ = chats.begin_turn(
                conversation_id=cid, partition="production", user_id=uuid4(), agent_id=uuid4(),
                parent_id=None, prompt="Earlier question", agent="apex", history_limit=20,
                request_metadata={"runtime": "cloud", "provider": "openrouter", "resolved_model": CLOUD},
            )
            chats.finalize(conversation_id=cid, agent_id=agent.id, answer=answer,
                           status="completed", response_metadata={})
            if cid == mixed:
                # The cloud reply stays active. A retired sibling must still block continuation.
                with conn:
                    conn.execute(
                        """INSERT INTO conversation_messages
                           (id, conversation_id, parent_message_id, role, content, status, agent,
                            request_metadata_json, created_at, updated_at)
                           VALUES (?, ?, ?, 'agent', 'Orchid local sibling', 'completed', 'apex', ?, ?, ?)""",
                        (str(uuid4()), str(cid), str(user.id),
                         json.dumps({"runtime": "local", "provider": "llama_cpp", "resolved_model": LOCAL}),
                         agent.created_at.isoformat(), agent.created_at.isoformat()),
                    )
    return str(mixed), str(cloud), session, body, evidence, str(record.id)


class LynxUpgradeTests(unittest.TestCase):
    def test_upgrade_preserves_history_and_keeps_local_data_off_cloud(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        original = root / "original"
        mixed, cloud, session, body, evidence, memory = seed(original)
        baseline = {path: path.read_bytes() for path in original.iterdir()}
        profile = shutil.copytree(original, root / "upgrade")
        self.enterContext(patch.dict("os.environ", OPENROUTER_API_KEY="fixture", GEMINI_API_KEY=""))
        self.enterContext(patch("core.agent.providers.cloud_verification._CACHE", {}))
        sdk = self.enterContext(patch("core.agent.providers.openrouter.OpenAI"))
        send = sdk.return_value.chat.completions.create
        send.return_value = [{"choices": [{"delta": {"content": "Continued"}}]}]

        with open_profile(profile) as client:
            before = client.get("/api/v1/settings").json()["settings"]
            self.assertIsNone(before["ask_apex"]["selected_model"])
            self.assertEqual(before["user_designation"], "Navigator")
            result = client.patch("/api/v1/settings", json={"user_designation": "Pilot"})
            self.assertEqual(result.status_code, 200)

        for reopen in range(2):
            with self.subTest(reopen=reopen), open_profile(profile) as client:
                settings = client.get("/api/v1/settings").json()["settings"]
                self.assertIsNone(settings["ask_apex"]["selected_model"])
                self.assertFalse(settings["ask_apex"]["cloud"]["personal_context_enabled"])
                self.assertEqual(settings["user_designation"], "Pilot")
                self.assertTrue(settings["modules"]["football"])
                records = client.get("/api/v1/cortex/context", params={"q": "Orchid"}).json()
                self.assertIn((memory, MEMORY), [(r["id"], r["text"]) for r in records])
                unrelated = client.get("/api/v1/cortex/context", params={"q": "Dahlia"}).json()
                self.assertNotIn(memory, [r["id"] for r in unrelated])
                url = f"/api/v1/briefing-sessions/{session}"
                saved = client.get(url).json()
                self.assertEqual(saved["artifact"]["sections"][0]["items"][0]["body"], body)
                source = client.get(f"{url}/evidence/{evidence['id']}").json()
                self.assertEqual(source["content"], evidence["content"])
                history = client.get(f"{CHATS}/{mixed}").json()
                self.assertEqual(history["continuation"], "read_only_mixed")
                self.assertIn("Orchid local sibling", [m["content"] for m in history["messages"]])
                eligible = client.get(f"{CHATS}/{cloud}").json()
                self.assertEqual(eligible["continuation"], "eligible")
                if reopen == 1:
                    self.assertIn("Continued", [m["content"] for m in eligible["messages"]])
                    continue

                for route in ("turns", "runs"):
                    for cid, model, status in (
                        (cloud, {}, 400), (mixed, {"model_id": CLOUD}, 409),
                        (saved["conversation_id"], {"model_id": CLOUD}, 409),
                    ):
                        rejected = client.post(f"{CHATS}/{cid}/{route}", json={
                            "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                            "prompt": "Blocked request", **model,
                        })
                        self.assertEqual(rejected.status_code, status, rejected.text)
                sdk.assert_not_called()
                turn = {
                    "user_message_id": str(uuid4()), "agent_message_id": str(uuid4()),
                    "parent_message_id": eligible["active_leaf_message_id"],
                    "prompt": "Continue Orchid", "model_id": CLOUD,
                }
                submitted = client.post(f"{CHATS}/{cloud}/runs", json=turn)
                self.assertEqual(submitted.status_code, 202, submitted.text)
                # The synchronous replay joins the same durable run, even if it already finished.
                completed = client.post(f"{CHATS}/{cloud}/turns", json=turn)
                self.assertEqual(completed.status_code, 200, completed.text)
                self.assertEqual(completed.json()["answer"], "Continued")
        send.assert_called_once()
        request = send.call_args.kwargs
        messages = [(m["role"], m["content"]) for m in request["messages"]]
        self.assertIn(("assistant", "Saved cloud reply"), messages)
        self.assertIn(("user", turn["prompt"]), messages)
        for private in (MEMORY, "Orchid local sibling", "Orchid mixed branch", body, evidence["content"]):
            self.assertNotIn(private, str(request))
        self.assertEqual({path: path.read_bytes() for path in original.iterdir()}, baseline)
