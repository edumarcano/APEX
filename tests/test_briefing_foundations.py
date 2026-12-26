"""Compatibility checks for saved briefing rows and cached speech."""

import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from core.briefings.store import BriefingSessionStore, BriefingSessionStoreError
from core.conversations.store import ConversationStore
from core.runs.store import RunStore
from tests.support.briefings import seed_briefing


class BriefingSessionSchemaCompatibilityTests(unittest.TestCase):
    def setUp(self) -> None:
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(root) / "history.db"
        self.conversations = ConversationStore(self.path)
        self.runs = RunStore(self.path)
        self.store = BriefingSessionStore(self.path)
        for store in (self.conversations, self.runs, self.store):
            store.initialize()
            self.addCleanup(store.close)
        self.conn = self.enterContext(closing(sqlite3.connect(self.path)))
        self.conn.execute("PRAGMA foreign_keys=ON")

    def test_saved_local_profiles_comparison_and_evidence_survive_restart(self) -> None:
        rows = [
            (partition, profile, seed_briefing(self.conn, profile, partition=partition))
            for partition in ("production", "sandbox")
            for profile in ("daily", "catch_up", "deep")
        ]
        self.store.close()
        reader = BriefingSessionStore(self.path)
        self.addCleanup(reader.close)
        reader.initialize()
        for partition, profile, session in rows:
            with self.subTest(partition=partition, profile=profile):
                record = reader.get(session, partition)
                self.assertEqual(record.request.profile_id, profile)
                self.assertEqual(record.request.local_reasoning_mode, "focused")
                self.assertEqual(record.configuration.model.provider, "llama_cpp")
                self.assertEqual(record.configuration.model.model_id, record.request.model_id)
                self.assertEqual(record.configuration.profile.id, profile)
                self.assertEqual(record.history.selection.session_ids, [])
                self.assertEqual(record.artifact.comparison, record.history.comparison)
                if profile != "daily":
                    self.assertEqual(record.artifact.comparison.outcome, "compared")
                if profile == "deep":
                    self.assertEqual(record.artifact.investigation.status, "no_read_needed")
                citation = record.artifact.sections[0].items[0].evidence_ids[0]
                self.assertEqual(reader.evidence(session, partition, citation).source, "news")
                self.assertEqual(self.runs.get_run(record.run_id, partition).status, "completed")
                messages = self.conversations.detail(record.conversation_id, partition).messages
                self.assertEqual(messages[-1].status, "completed")

    def test_v2_migration_preserves_unscoped_snapshot(self) -> None:
        session = seed_briefing(self.conn)
        before = self.store.get(session, "production")
        with self.conn:
            self.conn.execute("DROP INDEX idx_briefing_sessions_scope_created")
            self.conn.execute("ALTER TABLE briefing_sessions DROP COLUMN project_scope_key")
            self.conn.execute("UPDATE schema_versions SET version=2 WHERE domain='briefing_sessions'")
        self.store.initialize()
        self.assertEqual(self.store.get(session, "production"), before)

    def test_unsupported_schema_rejected_without_rewriting_history(self) -> None:
        session = seed_briefing(self.conn)
        with self.conn:
            self.conn.execute("UPDATE schema_versions SET version=1 WHERE domain='briefing_sessions'")
        before = list(self.conn.iterdump())
        with self.assertRaises(BriefingSessionStoreError):
            self.store.initialize()
        self.assertEqual(list(self.conn.iterdump()), before)
        self.assertEqual(self.store.get(session, "production").request.profile_id, "daily")

    def test_cached_audio_and_interrupted_speech_survive_restart(self) -> None:
        ready = seed_briefing(self.conn)
        pending = seed_briefing(self.conn)
        with self.conn:
            self.conn.executemany(
                """INSERT INTO briefing_speech
                    (session_id, partition, artifact_sha256, status, updated_at)
                    VALUES (?, 'production', ?, ?, '2026-01-01T12:00:00Z')""",
                [(str(ready), "a" * 64, "ready"), (str(pending), "b" * 64, "preparing")],
            )
            self.conn.executemany(
                """INSERT INTO briefing_speech_audio_chunks
                    (session_id, ordinal, content_type, engine, duration_seconds, audio_blob)
                    VALUES (?, ?, 'audio/wav', 'kokoro', 1, ?)""",
                [(str(ready), 1, b"second"), (str(ready), 0, b"first")],
            )
        self.store.initialize()
        audio = self.store.get_speech_audio(ready, "production")
        self.assertEqual([item["audio"] for item in audio["chunks"]], [b"first", b"second"])
        interrupted = self.store.get_speech_status(pending, "production")
        self.assertEqual(interrupted["status"], "unavailable")
        self.assertEqual(interrupted["error_code"], "speech_interrupted")
        self.assertIsNotNone(self.store.get(pending, "production").artifact)
