"""Additive SQLite persistence for immutable briefing session snapshots."""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Iterator
from uuid import UUID

from core.connectors.models import utc_now_iso
from core.persistence_schema import validate_table_columns, validate_versioned_schema
from core.project_scope import current_access
from core.runs.models import SAFE_ERROR_MESSAGES
from core.briefings.models import (
    BriefingEvidence,
    BriefingGenerationConfiguration,
    BriefingGenerationRequest,
    BriefingSessionHistory,
    BriefingSessionRecord,
    CanonicalBriefingArtifact,
)


def briefing_partition(partition_getter: Callable[[], str]) -> str:
    access = current_access()
    if access:
        access.validate()
        return access.partition
    return partition_getter()


def _scope_key() -> str | None:
    access = current_access()
    return access.key if access else None


class BriefingSessionStoreError(RuntimeError):
    """Base class for briefing-session persistence failures."""


class BriefingSessionNotFoundError(BriefingSessionStoreError):
    """A session is absent from the caller's partition."""


class BriefingSessionConflictError(BriefingSessionStoreError):
    """An idempotency key or immutable session transition conflicts."""


def _decode(value: str | None) -> Any:
    if value is None:
        return None
    return json.loads(value)


class BriefingSessionStore:
    """Owns bounded session snapshots and first-presentation timestamps."""

    def __init__(
        self,
        db_path: Path | str | None,
        *,
        connection: sqlite3.Connection | None = None,
        lock: threading.RLock | None = None,
    ) -> None:
        self._db_path = str(db_path) if db_path is not None else None
        self._lock = lock or threading.RLock()
        self._owns_memory_connection = connection is None and db_path is None
        self._memory_connection = connection or (
            sqlite3.connect(":memory:", check_same_thread=False)
            if db_path is None
            else None
        )

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            if self._memory_connection is not None:
                conn = self._memory_connection
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA foreign_keys=ON")
                yield conn
                return
            assert self._db_path is not None
            conn = sqlite3.connect(self._db_path, timeout=30.0)
            conn.row_factory = sqlite3.Row
            try:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("PRAGMA foreign_keys=ON")
                yield conn
            finally:
                conn.close()

    def close(self) -> None:
        with self._lock:
            if self._memory_connection is not None:
                if self._owns_memory_connection:
                    self._memory_connection.close()
                self._memory_connection = None

    def initialize(self) -> None:
        with self._connection() as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            version = self.validate_schema(conn)
            if version == 2:
                conn.execute("ALTER TABLE briefing_sessions ADD COLUMN project_scope_key TEXT")
                conn.execute("DROP INDEX IF EXISTS idx_briefing_sessions_partition_created")
            conn.execute(
                "CREATE TABLE IF NOT EXISTS schema_versions ("
                "domain TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL CHECK(version >= 1))"
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS briefing_sessions (
                    id TEXT PRIMARY KEY NOT NULL,
                    partition TEXT NOT NULL CHECK(partition IN ('production', 'sandbox')),
                    project_scope_key TEXT,
                    idempotency_key TEXT NOT NULL,
                    conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
                    opening_message_id TEXT NOT NULL UNIQUE
                        REFERENCES conversation_messages(id) ON DELETE CASCADE,
                    run_id TEXT NOT NULL UNIQUE REFERENCES cortex_runs(id) ON DELETE CASCADE,
                    profile_id TEXT NOT NULL CHECK(profile_id IN ('daily', 'catch_up', 'deep')),
                    created_at TEXT NOT NULL,
                    presented_at TEXT,
                    request_json TEXT NOT NULL CHECK(json_valid(request_json)),
                    configuration_json TEXT NOT NULL CHECK(json_valid(configuration_json)),
                    history_json TEXT CHECK(history_json IS NULL OR json_valid(history_json)),
                    artifact_json TEXT CHECK(artifact_json IS NULL OR json_valid(artifact_json)),
                    evidence_json TEXT CHECK(evidence_json IS NULL OR json_valid(evidence_json)),
                    UNIQUE(partition, idempotency_key)
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_briefing_sessions_scope_created "
                "ON briefing_sessions(partition, project_scope_key, created_at DESC)"
            )
            conn.execute(
                "INSERT INTO schema_versions(domain, version) VALUES ('briefing_sessions', 3) "
                "ON CONFLICT(domain) DO UPDATE SET version = excluded.version"
            )
            conn.execute(
                """CREATE TABLE IF NOT EXISTS briefing_speech (
                    session_id TEXT PRIMARY KEY NOT NULL
                        REFERENCES briefing_sessions(id) ON DELETE CASCADE,
                    partition TEXT NOT NULL CHECK(partition IN ('production', 'sandbox')),
                    request_id TEXT,
                    artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256) = 64),
                    status TEXT NOT NULL CHECK(status IN ('preparing', 'ready', 'unavailable', 'cancelled')),
                    script_json TEXT CHECK(script_json IS NULL OR json_valid(script_json)),
                    requested_engine TEXT CHECK(requested_engine IN ('google', 'kokoro', 'pyttsx3')),
                    engine TEXT CHECK(engine IN ('google', 'kokoro', 'pyttsx3')),
                    voice_gender TEXT CHECK(voice_gender IN ('female', 'male')),
                    error_code TEXT,
                    duration_seconds REAL CHECK(duration_seconds IS NULL OR duration_seconds >= 0),
                    updated_at TEXT NOT NULL
                )"""
            )
            conn.execute(
                """CREATE TABLE IF NOT EXISTS briefing_speech_audio_chunks (
                    session_id TEXT NOT NULL REFERENCES briefing_speech(session_id) ON DELETE CASCADE,
                    ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
                    content_type TEXT NOT NULL CHECK(content_type IN ('audio/mpeg', 'audio/wav')),
                    engine TEXT NOT NULL CHECK(engine IN ('google', 'kokoro', 'pyttsx3')),
                    duration_seconds REAL NOT NULL CHECK(duration_seconds > 0),
                    audio_blob BLOB NOT NULL CHECK(length(audio_blob) > 0),
                    PRIMARY KEY(session_id, ordinal)
                )"""
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_briefing_speech_partition_status "
                "ON briefing_speech(partition, status)"
            )
            conn.execute(
                "UPDATE briefing_speech SET status = 'unavailable', request_id = NULL, "
                "error_code = 'speech_interrupted', updated_at = ? WHERE status = 'preparing'",
                (utc_now_iso(),),
            )
            conn.execute(
                "INSERT INTO schema_versions(domain, version) VALUES ('briefing_speech', 1) "
                "ON CONFLICT(domain) DO UPDATE SET version = excluded.version"
            )

    @staticmethod
    def validate_schema(conn: sqlite3.Connection) -> int | None:
        version = validate_versioned_schema(
            conn,
            domain="briefing_sessions",
            version=3,
            legacy_versions=frozenset({2}),
            tables={"briefing_sessions": (
                "id", "partition", "idempotency_key", "conversation_id", "opening_message_id",
                "run_id", "profile_id", "created_at", "presented_at", "request_json",
                "configuration_json", "history_json", "artifact_json", "evidence_json",
            )},
            error_type=BriefingSessionStoreError,
        )
        if version == 3:
            validate_table_columns(
                conn, table="briefing_sessions", columns=("project_scope_key",),
                error_type=BriefingSessionStoreError,
            )
        validate_versioned_schema(
            conn,
            domain="briefing_speech",
            version=1,
            tables={
                "briefing_speech": (
                    "session_id", "partition", "request_id", "artifact_sha256", "status",
                    "script_json", "requested_engine", "engine", "voice_gender", "error_code",
                    "duration_seconds", "updated_at",
                ),
                "briefing_speech_audio_chunks": (
                    "session_id", "ordinal", "content_type", "engine", "duration_seconds", "audio_blob",
                ),
            },
            error_type=BriefingSessionStoreError,
        )

        return version

    def get_speech_status(self, session_id: UUID, partition: str) -> dict[str, Any]:
        with self._connection() as conn:
            session = conn.execute(
                "SELECT 1 FROM briefing_sessions WHERE id = ? AND partition = ? AND project_scope_key IS ?",
                (str(session_id), partition, _scope_key()),
            ).fetchone()
            if session is None:
                raise BriefingSessionNotFoundError("Briefing session was not found.")
            row = conn.execute(
                "SELECT * FROM briefing_speech WHERE session_id = ? AND partition = ?",
                (str(session_id), partition),
            ).fetchone()
        if row is None:
            return {"status": "not_requested", "artifact_sha256": None}
        return {
            "status": row["status"],
            "artifact_sha256": row["artifact_sha256"],
            "error_code": row["error_code"],
            "engine": row["engine"],
            "requested_engine": row["requested_engine"],
            "voice_gender": row["voice_gender"],
            "script_json": row["script_json"],
            "duration_seconds": row["duration_seconds"],
        }

    def get_speech_audio(self, session_id: UUID, partition: str) -> dict[str, Any] | None:
        with self._connection() as conn:
            session = conn.execute(
                "SELECT 1 FROM briefing_sessions WHERE id = ? AND partition = ? AND project_scope_key IS ?",
                (str(session_id), partition, _scope_key()),
            ).fetchone()
            if session is None:
                raise BriefingSessionNotFoundError("Briefing session was not found.")
            speech = conn.execute(
                "SELECT * FROM briefing_speech WHERE session_id = ? AND partition = ?",
                (str(session_id), partition),
            ).fetchone()
            if speech is None:
                return None
            chunks = conn.execute(
                "SELECT ordinal, content_type, engine, duration_seconds, audio_blob "
                "FROM briefing_speech_audio_chunks WHERE session_id = ? ORDER BY ordinal",
                (str(session_id),),
            ).fetchall()
        result = dict(speech)
        result["chunks"] = [
            {
                "ordinal": chunk["ordinal"],
                "content_type": chunk["content_type"],
                "engine": chunk["engine"],
                "duration_seconds": chunk["duration_seconds"],
                "audio": bytes(chunk["audio_blob"]),
            }
            for chunk in chunks
        ]
        return result

    def get(
        self, session_id: UUID, partition: str
    ) -> BriefingSessionRecord:
        with self._connection() as conn:
            row = conn.execute(
                "SELECT s.*, r.status AS run_status, r.error_code AS run_error_code FROM briefing_sessions s "
                "JOIN cortex_runs r ON r.id = s.run_id "
                "WHERE s.id = ? AND s.partition = ? AND s.project_scope_key IS ?",
                (str(session_id), partition, _scope_key()),
            ).fetchone()
        if row is None:
            raise BriefingSessionNotFoundError("Briefing session was not found.")
        return self._record(row)

    def find_by_conversation(
        self, conversation_id: UUID, partition: str
    ) -> BriefingSessionRecord | None:
        """Return the session that owns a conversation in the admitted partition."""
        with self._connection() as conn:
            row = conn.execute(
                "SELECT s.*, r.status AS run_status, r.error_code AS run_error_code FROM briefing_sessions s "
                "JOIN cortex_runs r ON r.id = s.run_id "
                "WHERE s.conversation_id = ? AND s.partition = ? AND s.project_scope_key IS ?",
                (str(conversation_id), partition, _scope_key()),
            ).fetchone()
        return self._record(row) if row is not None else None

    def list(
        self, partition: str, *, limit: int, offset: int
    ) -> list[BriefingSessionRecord]:
        bounded_limit = max(1, min(100, limit))
        bounded_offset = max(0, offset)
        with self._connection() as conn:
            rows = conn.execute(
                "SELECT s.*, r.status AS run_status, r.error_code AS run_error_code FROM briefing_sessions s "
                "JOIN cortex_runs r ON r.id = s.run_id "
                "JOIN conversations c ON c.id = s.conversation_id AND c.partition = s.partition "
                "WHERE s.partition = ? AND s.project_scope_key IS ? AND c.archived_at IS NULL "
                "ORDER BY s.created_at DESC, s.rowid DESC "
                "LIMIT ? OFFSET ?",
                (partition, _scope_key(), bounded_limit, bounded_offset),
            ).fetchall()
        return [self._record(row) for row in rows]

    def evidence(
        self, session_id: UUID, partition: str, evidence_id: UUID
    ) -> BriefingEvidence:
        record = self.get(session_id, partition)
        if record.run_status != "completed" or record.artifact is None:
            raise BriefingSessionConflictError("Evidence is available only after a session completes.")
        for evidence in record.evidence:
            if evidence.id == evidence_id:
                return evidence
        raise BriefingSessionNotFoundError("Briefing evidence was not found.")

    @staticmethod
    def _record(row: sqlite3.Row) -> BriefingSessionRecord:
        request = BriefingGenerationRequest.model_validate(_decode(row["request_json"]))
        configuration = BriefingGenerationConfiguration.model_validate(
            _decode(row["configuration_json"])
        )
        artifact_value = _decode(row["artifact_json"])
        evidence_value = _decode(row["evidence_json"]) or []
        return BriefingSessionRecord(
            id=UUID(row["id"]),
            partition=row["partition"],
            project_scope_key=row["project_scope_key"],
            idempotency_key=UUID(row["idempotency_key"]),
            conversation_id=UUID(row["conversation_id"]),
            opening_message_id=UUID(row["opening_message_id"]),
            run_id=UUID(row["run_id"]),
            request=request,
            configuration=configuration,
            created_at=datetime.fromisoformat(row["created_at"].replace("Z", "+00:00")),
            presented_at=(
                datetime.fromisoformat(row["presented_at"].replace("Z", "+00:00"))
                if row["presented_at"]
                else None
            ),
            history=(
                BriefingSessionHistory.model_validate(_decode(row["history_json"]))
                if row["history_json"] is not None
                else None
            ),
            artifact=(
                CanonicalBriefingArtifact.model_validate(artifact_value)
                if artifact_value is not None
                else None
            ),
            evidence=[BriefingEvidence.model_validate(item) for item in evidence_value],
            run_status=row["run_status"],
            run_error_code=(
                row["run_error_code"]
                if row["run_error_code"] in SAFE_ERROR_MESSAGES
                else None
            ),
        )
