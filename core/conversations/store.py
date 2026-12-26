"""SQLite storage for durable Cortex conversation trees."""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator
from uuid import UUID

from core.agent.types import AgentMessage
from core.connectors.models import utc_now_iso
from core.conversations.models import (
    Continuation,
    ConversationDetail,
    ConversationMessage,
    ConversationSummary,
    saved_tool_names,
)
from core.persistence_schema import validate_table_columns, validate_versioned_schema

MAX_CONVERSATION_PURGE_BATCH_SIZE = 100


class ConversationStoreError(RuntimeError):
    pass


class ConversationNotFoundError(ConversationStoreError):
    pass


class ConversationConflictError(ConversationStoreError):
    pass


class ConversationReadOnlyError(ConversationConflictError):
    def __init__(self, continuation: Continuation) -> None:
        self.continuation = continuation
        super().__init__("This conversation is read-only. Start a new conversation.")


def require_continuation(continuation: Continuation) -> None:
    if continuation != "eligible":
        raise ConversationReadOnlyError(continuation)


class ConversationBusyError(ConversationConflictError):
    pass


def _json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=False)


def _parse_json(value: str | None) -> Any:
    if value is None:
        return None
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return None


def _metadata(raw: str | None) -> dict[str, Any] | None:
    value = _parse_json(raw)
    return value if isinstance(value, dict) else None


def _routing(metadata: dict[str, Any], partition: str) -> str:
    """Interpret saved routes independently of the currently installed models."""
    runtime = metadata.get("runtime")
    provider = metadata.get("provider")
    if metadata.get("partition", partition) != partition:
        return "unknown"
    if runtime == "local" and provider in ("ollama", "llama_cpp"):
        route = "local"
    elif runtime == "cloud" and provider in ("openrouter", "gemini", "openai", "xai"):
        route = "cloud"
    else:
        return "unknown"
    model = metadata.get("resolved_model")
    if model is None:
        return route
    if not isinstance(model, str) or not model.strip() or model != model.strip():
        return "unknown"
    model = model.lower()
    if model.endswith(".gguf") or model.startswith("gemma-4-e2b-"):
        expected = "llama_cpp"
    elif model.startswith("qwen3:"):
        expected = "ollama"
    elif "/" in model:
        expected = "openrouter"
    elif model.startswith("gemini-"):
        expected = "gemini"
    elif model.startswith("gpt-"):
        expected = "openai"
    elif model.startswith("grok-"):
        expected = "xai"
    else:
        return route
    return route if provider == expected else "unknown"


def _classify(rows: list[tuple], partition: str) -> Continuation:
    users = set()
    answered = set()
    routes = set()
    parents = {}
    for message_id, parent, role, raw, marker in rows:
        metadata = _metadata(raw)
        if marker or (metadata and "briefing_session_id" in metadata):
            return "read_only_briefing"
        parents[message_id] = parent
        if role == "user":
            users.add(message_id)
            if metadata and metadata.keys() & {"runtime", "provider", "resolved_model"}:
                routes.add(_routing(metadata, partition))
        else:
            answered.add(parent)
            routes.add(_routing(metadata or {}, partition))
    if users != answered or "unknown" in routes:
        return "read_only_unknown"
    # Every path must terminate at a root in this conversation.
    visited = set()
    for message_id in parents:
        path = set()
        while message_id is not None and message_id not in visited:
            if message_id in path or message_id not in parents:
                return "read_only_unknown"
            path.add(message_id)
            message_id = parents[message_id]
        visited.update(path)
    if "local" in routes:
        return "read_only_mixed" if "cloud" in routes else "read_only_local"
    return "eligible"


def _continuations(conn: sqlite3.Connection, ids: list[str], partition: str) -> dict[str, Continuation]:
    """Batch all branches, including nonterminal turns and legacy session links."""
    sessions = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='briefing_sessions'"
    ).fetchone()
    result = {}
    for start in range(0, len(ids), 500):
        batch = ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        linked = set()
        if sessions:
            linked = {row[0] for row in conn.execute(
                f"SELECT conversation_id FROM briefing_sessions WHERE conversation_id IN ({placeholders})",
                batch,
            )}
        messages = {key: [] for key in batch}
        for row in conn.execute(
            f"""SELECT conversation_id,id,parent_message_id,role,request_metadata_json,
                       json_type(response_metadata_json, '$.briefing_session_id')
                FROM conversation_messages WHERE conversation_id IN ({placeholders})""", batch,
        ):
            messages[row[0]].append(row[1:])
        for key, rows in messages.items():
            result[key] = "read_only_briefing" if key in linked else _classify(rows, partition)
    return result


class ConversationStore:
    """Owns only short SQLite transactions; model execution happens above it."""

    _MAX_PURGE_BATCH_SIZE = MAX_CONVERSATION_PURGE_BATCH_SIZE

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
                conn.execute("PRAGMA foreign_keys=ON")
                yield conn
                return
            assert self._db_path is not None
            conn = sqlite3.connect(self._db_path, timeout=30.0)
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
                conn.execute("ALTER TABLE conversations ADD COLUMN project_scope_key TEXT")
            conn.execute(
                "CREATE TABLE IF NOT EXISTS schema_versions ("
                "domain TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL CHECK(version >= 1))"
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY NOT NULL,
                    title TEXT NOT NULL CHECK(length(trim(title)) > 0),
                    partition TEXT NOT NULL CHECK(partition IN ('production', 'sandbox')),
                    origin TEXT NOT NULL CHECK(origin IN ('hud', 'cli')),
                    agent TEXT NOT NULL CHECK(agent IN ('apex')),
                    selected_tool_names_json TEXT CHECK(selected_tool_names_json IS NULL OR json_valid(selected_tool_names_json)),
                    tool_profile_id TEXT,
                    active_leaf_message_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    archived_at TEXT,
                    project_scope_key TEXT
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversation_messages (
                    id TEXT PRIMARY KEY NOT NULL,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id),
                    parent_message_id TEXT,
                    role TEXT NOT NULL CHECK(role IN ('user', 'agent')),
                    content TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN ('pending', 'completed', 'failed', 'interrupted')),
                    agent TEXT CHECK(agent IN ('apex')),
                    request_metadata_json TEXT CHECK(request_metadata_json IS NULL OR json_valid(request_metadata_json)),
                    response_metadata_json TEXT CHECK(response_metadata_json IS NULL OR json_valid(response_metadata_json)),
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(conversation_id, id),
                    FOREIGN KEY(conversation_id, parent_message_id)
                        REFERENCES conversation_messages(conversation_id, id)
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_conversations_scope_updated ON conversations(partition, project_scope_key, archived_at, updated_at DESC)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_conversation_messages_tree ON conversation_messages(conversation_id, parent_message_id, created_at)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_conversation_messages_status ON conversation_messages(conversation_id, status)")
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_one_pending_agent_turn ON conversation_messages(conversation_id) WHERE role = 'agent' AND status = 'pending'")
            conn.execute(
                "INSERT INTO schema_versions(domain, version) VALUES ('conversations', 3) "
                "ON CONFLICT(domain) DO UPDATE SET version = excluded.version"
            )
            conn.commit()

    @staticmethod
    def validate_schema(conn: sqlite3.Connection) -> int | None:
        version = validate_versioned_schema(
            conn,
            legacy_versions=frozenset({2}),
            domain="conversations",
            version=3,
            tables={
                "conversations": (
                    "id", "title", "partition", "origin", "agent",
                    "selected_tool_names_json", "tool_profile_id", "active_leaf_message_id",
                    "created_at", "updated_at", "archived_at",
                ),
                "conversation_messages": (
                    "id", "conversation_id", "parent_message_id", "role", "content", "status",
                    "agent", "request_metadata_json", "response_metadata_json", "created_at", "updated_at",
                ),
            },
            error_type=ConversationStoreError,
        )
        if version == 3:
            validate_table_columns(conn, table="conversations", columns=("project_scope_key",), error_type=ConversationStoreError)
        return version

    @staticmethod
    def _summary(row: sqlite3.Row | tuple[Any, ...], continuation: Continuation) -> ConversationSummary:
        return ConversationSummary(
            continuation=continuation,
            id=UUID(str(row[0])), title=str(row[1]), partition=str(row[2]), origin=str(row[3]),
            agent=str(row[4]),
            selected_tool_names=saved_tool_names(_parse_json(row[5])) if row[5] is not None else None,
            tool_profile_id=row[6] if row[6] is None or isinstance(row[6], str) else "no_tools",
            active_leaf_message_id=UUID(str(row[7])) if row[7] else None,
            created_at=row[8], updated_at=row[9], archived_at=row[10],
        )

    @staticmethod
    def _message(row: sqlite3.Row | tuple[Any, ...]) -> ConversationMessage:
        return ConversationMessage(
            id=UUID(str(row[0])), conversation_id=UUID(str(row[1])),
            parent_message_id=UUID(str(row[2])) if row[2] else None,
            role=str(row[3]), content=str(row[4]), status=str(row[5]), agent=row[6],
            request_metadata=_metadata(row[7]), response_metadata=_metadata(row[8]),
            created_at=row[9], updated_at=row[10],
        )

    def create(self, *, conversation_id: UUID, title: str, partition: str, origin: str, agent: str, selected_tool_names: list[str] | None = None, tool_profile_id: str | None = None, project_scope_key: str | None = None) -> ConversationSummary:
        now = utc_now_iso()
        with self._connection() as conn, conn:
            conn.execute(
                "INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)",
                (str(conversation_id), title, partition, origin, agent, _json(selected_tool_names) if selected_tool_names is not None else None, tool_profile_id, now, now, project_scope_key),
            )
        return self.get_summary(conversation_id, partition, project_scope_key=project_scope_key)

    def create_briefing_opening(
        self,
        *,
        project_scope_key: str | None = None,
        connection: sqlite3.Connection,
        conversation_id: UUID,
        partition: str,
        origin: str,
        title: str,
        user_id: UUID,
        agent_id: UUID,
        prompt: str,
        request_metadata: dict[str, Any],
    ) -> tuple[ConversationMessage, ConversationMessage]:
        """Create a conversation and pending opening turn in a caller transaction."""
        now = utc_now_iso()
        connection.execute(
            """INSERT INTO conversations (
                id, title, partition, origin, agent, selected_tool_names_json,
                tool_profile_id, active_leaf_message_id, created_at, updated_at, archived_at, project_scope_key
            ) VALUES (?, ?, ?, ?, 'apex', NULL, NULL, ?, ?, ?, NULL, ?)""",
            (str(conversation_id), title, partition, origin, str(agent_id), now, now, project_scope_key),
        )
        connection.execute(
            """INSERT INTO conversation_messages (
                id, conversation_id, parent_message_id, role, content, status, agent,
                request_metadata_json, response_metadata_json, created_at, updated_at
            ) VALUES (?, ?, NULL, 'user', ?, 'completed', NULL, NULL, NULL, ?, ?)""",
            (str(user_id), str(conversation_id), prompt, now, now),
        )
        connection.execute(
            """INSERT INTO conversation_messages (
                id, conversation_id, parent_message_id, role, content, status, agent,
                request_metadata_json, response_metadata_json, created_at, updated_at
            ) VALUES (?, ?, ?, 'agent', '', 'pending', 'apex', ?, NULL, ?, ?)""",
            (str(agent_id), str(conversation_id), str(user_id), _json(request_metadata), now, now),
        )
        user_row = connection.execute(
            "SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id = ?",
            (str(user_id),),
        ).fetchone()
        agent_row = connection.execute(
            "SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id = ?",
            (str(agent_id),),
        ).fetchone()
        return self._message(user_row), self._message(agent_row)

    def list(self, partition: str, archived: bool, *, project_scope_key: str | None = None) -> list[ConversationSummary]:
        with self._connection() as conn, conn:
            conn.execute("BEGIN")
            rows = conn.execute(
                "SELECT id,title,partition,origin,agent,selected_tool_names_json,tool_profile_id,active_leaf_message_id,created_at,updated_at,archived_at FROM conversations WHERE partition = ? AND project_scope_key IS ? AND archived_at IS %s ORDER BY updated_at DESC" % ("NOT NULL" if archived else "NULL"),
                (partition, project_scope_key),
            ).fetchall()
            states = _continuations(conn, [row[0] for row in rows], partition)
        return [self._summary(row, states[row[0]]) for row in rows]

    def get_summary(self, conversation_id: UUID, partition: str, *, project_scope_key: str | None = None) -> ConversationSummary:
        with self._connection() as conn, conn:
            conn.execute("BEGIN")
            return self._read_summary(conn, conversation_id, partition, project_scope_key)

    def _read_summary(
        self, conn: sqlite3.Connection, conversation_id: UUID, partition: str, project_scope_key: str | None,
    ) -> ConversationSummary:
        row = conn.execute(
            "SELECT id,title,partition,origin,agent,selected_tool_names_json,tool_profile_id,active_leaf_message_id,created_at,updated_at,archived_at FROM conversations WHERE id = ? AND partition = ? AND project_scope_key IS ?",
            (str(conversation_id), partition, project_scope_key),
        ).fetchone()
        if row is None:
            raise ConversationNotFoundError("Conversation was not found.")
        return self._summary(row, _continuations(conn, [row[0]], partition)[row[0]])

    def detail(self, conversation_id: UUID, partition: str, *, project_scope_key: str | None = None) -> ConversationDetail:
        with self._connection() as conn, conn:
            conn.execute("BEGIN")
            summary = self._read_summary(conn, conversation_id, partition, project_scope_key)
            rows = conn.execute(
                "SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
                (str(conversation_id),),
            ).fetchall()
        return ConversationDetail(**summary.model_dump(), messages=[self._message(row) for row in rows])

    def eligible_excerpts(
        self, message_ids: list[str], partition: str, current: UUID,
    ) -> dict[str, tuple[str, str]]:
        """Resolve a bounded index result to canonical unscoped messages in one snapshot."""
        if not message_ids:
            return {}
        placeholders = ",".join("?" for _ in message_ids)
        with self._connection() as conn, conn:
            conn.execute("BEGIN")
            rows = conn.execute(
                f"""SELECT m.id,c.id,m.content FROM conversation_messages m
                    JOIN conversations c ON c.id=m.conversation_id
                    WHERE m.id IN ({placeholders}) AND m.status='completed'
                    AND c.partition=? AND c.project_scope_key IS NULL AND c.id<>?""",
                (*message_ids, partition, str(current)),
            ).fetchall()
            states = _continuations(conn, list({row[1] for row in rows}), partition)
            return {
                message_id: (conversation_id, content)
                for message_id, conversation_id, content in rows
                if states[conversation_id] == "eligible"
            }

    def completed_messages(self, partition: str | None = None) -> list[ConversationMessage]:
        """Return completed user/Agent messages for local secondary indexes."""
        with self._connection() as conn:
            if partition is None:
                rows = conn.execute(
                    """
                    SELECT m.id,m.conversation_id,m.parent_message_id,m.role,m.content,
                           m.status,m.agent,m.request_metadata_json,m.response_metadata_json,
                           m.created_at,m.updated_at
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    WHERE m.status = 'completed' AND c.project_scope_key IS NULL
                    ORDER BY m.created_at ASC, m.rowid ASC
                    """
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT m.id,m.conversation_id,m.parent_message_id,m.role,m.content,
                           m.status,m.agent,m.request_metadata_json,m.response_metadata_json,
                           m.created_at,m.updated_at
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    WHERE m.status = 'completed' AND c.project_scope_key IS NULL AND c.partition = ?
                    ORDER BY m.created_at ASC, m.rowid ASC
                    """,
                    (partition,),
                ).fetchall()
        return [self._message(row) for row in rows]

    def completed_messages_with_partitions(self) -> list[tuple[ConversationMessage, str]]:
        """Return completed messages together with their authoritative partition."""
        with self._connection() as conn:
            rows = conn.execute(
                """
                SELECT m.id,m.conversation_id,m.parent_message_id,m.role,m.content,
                       m.status,m.agent,m.request_metadata_json,m.response_metadata_json,
                       m.created_at,m.updated_at,c.partition
                FROM conversation_messages m
                JOIN conversations c ON c.id = m.conversation_id
                WHERE m.status = 'completed' AND c.project_scope_key IS NULL
                ORDER BY m.created_at ASC, m.rowid ASC
                """
            ).fetchall()
        return [(self._message(row), str(row[11])) for row in rows]

    def conversation_partition(self, conversation_id: UUID) -> str | None:
        """Return a conversation's partition, or None when it cannot be resolved."""
        with self._connection() as conn:
            row = conn.execute(
                "SELECT partition FROM conversations WHERE id = ? AND project_scope_key IS NULL",
                (str(conversation_id),),
            ).fetchone()
        return str(row[0]) if row else None

    def active_history(self, conversation_id: UUID, partition: str, limit: int, *, project_scope_key: str | None = None) -> list[AgentMessage]:
        with self._connection() as conn, conn:
            conn.execute("BEGIN")
            summary = self._read_summary(conn, conversation_id, partition, project_scope_key)
            if summary.continuation != "eligible":
                return []
            return self._history(conn, conversation_id, summary.active_leaf_message_id, limit)

    def patch(self, conversation_id: UUID, partition: str, updates: dict[str, Any], *, project_scope_key: str | None = None) -> ConversationSummary:
        self.get_summary(conversation_id, partition, project_scope_key=project_scope_key)
        if "active_leaf_message_id" in updates and updates["active_leaf_message_id"] is not None:
            leaf = str(updates["active_leaf_message_id"])
            with self._connection() as conn:
                exists = conn.execute("SELECT 1 FROM conversation_messages WHERE id = ? AND conversation_id = ?", (leaf, str(conversation_id))).fetchone()
                child = conn.execute("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND parent_message_id = ?", (str(conversation_id), leaf)).fetchone()
            if not exists or child:
                raise ConversationConflictError("Active branch selection must reference a terminal message in this conversation.")
        values: dict[str, Any] = {}
        for key in ("title", "agent"):
            if key in updates:
                values[key] = updates[key]
        if "active_leaf_message_id" in updates:
            values["active_leaf_message_id"] = str(updates["active_leaf_message_id"]) if updates["active_leaf_message_id"] else None
        if not values:
            if "archived" not in updates:
                return self.get_summary(conversation_id, partition, project_scope_key=project_scope_key)
        values["updated_at"] = utc_now_iso()
        with self._connection() as conn, conn:
            assignments = [f"{key} = ?" for key in values]
            parameters: list[Any] = list(values.values())
            if "archived" in updates:
                if updates["archived"]:
                    # Preserve the original retention start when an already
                    # archived conversation receives another Archive action.
                    assignments.append("archived_at = COALESCE(archived_at, ?)")
                    parameters.append(utc_now_iso())
                else:
                    assignments.append("archived_at = NULL")
            conn.execute(
                f"UPDATE conversations SET {', '.join(assignments)} WHERE id = ? AND partition = ? AND project_scope_key IS ?",
                (*parameters, str(conversation_id), partition, project_scope_key),
            )
        return self.get_summary(conversation_id, partition, project_scope_key=project_scope_key)

    @staticmethod
    def _conversation_has_pending_turn(
        conn: sqlite3.Connection, conversation_id: str
    ) -> bool:
        return conn.execute(
            "SELECT 1 FROM conversation_messages WHERE conversation_id = ? "
            "AND role = 'agent' AND status = 'pending' LIMIT 1",
            (conversation_id,),
        ).fetchone() is not None

    @staticmethod
    def _conversation_has_active_run(
        conn: sqlite3.Connection, conversation_id: str
    ) -> bool:
        table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cortex_runs'"
        ).fetchone()
        if table is None:
            return False
        return conn.execute(
            "SELECT 1 FROM cortex_runs WHERE conversation_id = ? "
            "AND status IN ('queued', 'running', 'cancelling') LIMIT 1",
            (conversation_id,),
        ).fetchone() is not None

    def purge_expired_archived(
        self,
        *,
        retention_days: int,
        limit: int = _MAX_PURGE_BATCH_SIZE,
        now: datetime | None = None,
    ) -> int:
        """Atomically purge one bounded batch of expired archived conversations."""
        if (
            isinstance(retention_days, bool)
            or not isinstance(retention_days, int)
            or retention_days < 14
        ):
            raise ValueError("Archived conversation retention must be at least 14 days.")
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise ValueError("Purge batch size must be a positive integer.")
        batch_size = min(limit, self._MAX_PURGE_BATCH_SIZE)
        current_time = now or datetime.now(timezone.utc)
        if current_time.tzinfo is None:
            raise ValueError("Purge time must be timezone-aware.")
        cutoff = (
            current_time.astimezone(timezone.utc) - timedelta(days=retention_days)
        ).isoformat()

        deleted = 0
        with self._connection() as conn:
            # Serialize with Archive/Restore and turn/run writes. Every candidate
            # is rechecked and deleted before this transaction releases its lock.
            conn.execute("BEGIN IMMEDIATE")
            try:
                has_run_table = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cortex_runs'"
                ).fetchone() is not None
                if has_run_table:
                    candidates = conn.execute(
                        """
                        SELECT c.id, c.partition
                        FROM conversations c
                        WHERE c.archived_at IS NOT NULL AND c.archived_at < ?
                          AND NOT EXISTS (
                              SELECT 1 FROM conversation_messages m
                              WHERE m.conversation_id = c.id
                                AND m.role = 'agent' AND m.status = 'pending'
                          )
                          AND NOT EXISTS (
                              SELECT 1 FROM cortex_runs r
                              WHERE r.conversation_id = c.id
                                AND r.status IN ('queued', 'running', 'cancelling')
                          )
                        ORDER BY c.archived_at ASC, c.id ASC
                        LIMIT ?
                        """,
                        (cutoff, batch_size),
                    ).fetchall()
                else:
                    candidates = conn.execute(
                        """
                        SELECT c.id, c.partition
                        FROM conversations c
                        WHERE c.archived_at IS NOT NULL AND c.archived_at < ?
                          AND NOT EXISTS (
                              SELECT 1 FROM conversation_messages m
                              WHERE m.conversation_id = c.id
                                AND m.role = 'agent' AND m.status = 'pending'
                          )
                        ORDER BY c.archived_at ASC, c.id ASC
                        LIMIT ?
                        """,
                        (cutoff, batch_size),
                    ).fetchall()

                for candidate in candidates:
                    conversation_id, partition = str(candidate[0]), str(candidate[1])
                    # Recheck the cutoff and busy state inside the same write
                    # transaction, protecting against a concurrent restore or
                    # renewed Archive timestamp.
                    row = conn.execute(
                        "SELECT archived_at FROM conversations WHERE id = ? AND partition = ?",
                        (conversation_id, partition),
                    ).fetchone()
                    if row is None or row[0] is None or str(row[0]) >= cutoff:
                        continue
                    if self._conversation_has_pending_turn(conn, conversation_id):
                        continue
                    if self._conversation_has_active_run(conn, conversation_id):
                        continue
                    self._delete_archived_conversation(conn, conversation_id, partition)
                    deleted += 1
                conn.commit()
            except Exception:
                conn.rollback()
                raise
        return deleted

    @staticmethod
    def _delete_archived_conversation(
        conn: sqlite3.Connection, conversation_id: str, partition: str
    ) -> None:
        # Import locally to keep the conversation store independent of the
        # retrieval service package during module initialization.
        from core.retrieval.store import (
            RetrievalSchemaCompatibilityError,
            RetrievalStore,
        )

        try:
            RetrievalStore.validate_schema(conn)
        except RetrievalSchemaCompatibilityError as exc:
            # Check before deleting messages: retrieval cleanup triggers fire
            # from that DELETE and must not touch an unsupported schema.
            raise ConversationConflictError(
                "Conversation deletion is unavailable while retrieval persistence has an unsupported schema."
            ) from exc

        conn.execute(
            "DELETE FROM conversation_messages WHERE conversation_id = ?",
            (conversation_id,),
        )
        # Retrieval owns a trigger in normal initialization. This guarded
        # cleanup keeps older databases safe when retrieval was not initialized.
        retrieval_table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'retrieval_items'"
        ).fetchone()
        if retrieval_table is not None:
            conn.execute(
                "DELETE FROM retrieval_items WHERE conversation_id = ?",
                (conversation_id,),
            )
        conn.execute(
            "DELETE FROM conversations WHERE id = ? AND partition = ?",
            (conversation_id, partition),
        )

    def delete(self, conversation_id: UUID, partition: str, *, project_scope_key: str | None = None) -> None:
        """Permanently remove one archived conversation and its message tree."""
        with self._connection() as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT archived_at FROM conversations WHERE id = ? AND partition = ? AND project_scope_key IS ?",
                (str(conversation_id), partition, project_scope_key),
            ).fetchone()
            if row is None:
                raise ConversationNotFoundError("Conversation was not found.")
            if row[0] is None:
                raise ConversationConflictError(
                    "Only archived conversations can be permanently deleted."
                )
            if self._conversation_has_pending_turn(conn, str(conversation_id)):
                raise ConversationConflictError(
                    "A conversation with a pending turn cannot be deleted."
                )
            if self._conversation_has_active_run(conn, str(conversation_id)):
                raise ConversationConflictError(
                    "A conversation with an active run cannot be deleted."
                )
            self._delete_archived_conversation(conn, str(conversation_id), partition)
            conn.commit()

    def begin_turn(
        self, *, conversation_id: UUID, partition: str, user_id: UUID, agent_id: UUID,
        parent_id: UUID | None, prompt: str, agent: str, request_metadata: dict[str, Any],
        user_metadata: dict[str, Any] | None = None, selected_tool_names: list[str] | None = None,
        tool_profile_id: str | None = None, history_limit: int, project_scope_key: str | None = None,
    ) -> tuple[ConversationMessage, ConversationMessage, list[AgentMessage], bool]:
        now = utc_now_iso()
        canonical = _json(request_metadata)
        with self._connection() as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            conversation = conn.execute("SELECT archived_at FROM conversations WHERE id = ? AND partition = ? AND project_scope_key IS ?", (str(conversation_id), partition, project_scope_key)).fetchone()
            if conversation is None:
                raise ConversationNotFoundError("Conversation was not found.")
            require_continuation(_continuations(conn, [str(conversation_id)], partition)[str(conversation_id)])
            if conversation[0] is not None:
                raise ConversationConflictError("Archived conversations must be unarchived before starting a turn.")
            existing_agent = conn.execute("SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id = ?", (str(agent_id),)).fetchone()
            if existing_agent is not None:
                message = self._message(existing_agent)
                if message.conversation_id != conversation_id or message.parent_message_id != user_id or message.role != "agent" or message.agent != agent or _json(message.request_metadata) != canonical:
                    raise ConversationConflictError("Message IDs cannot be reused with different turn content.")
                existing_user = conn.execute("SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id = ?", (str(user_id),)).fetchone()
                if (
                    existing_user is None
                    or self._message(existing_user).conversation_id != conversation_id
                    or self._message(existing_user).role != "user"
                    or self._message(existing_user).parent_message_id != parent_id
                    or self._message(existing_user).content != prompt
                    or self._message(existing_user).request_metadata != user_metadata
                ):
                    raise ConversationConflictError("Message IDs cannot be reused with different turn content.")
                if message.status == "pending":
                    raise ConversationBusyError("turn_in_progress")
                return self._message(existing_user), message, [], True
            pending = conn.execute("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND role = 'agent' AND status = 'pending'", (str(conversation_id),)).fetchone()
            if pending:
                raise ConversationBusyError("turn_in_progress")
            existing_user = conn.execute("SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id = ?", (str(user_id),)).fetchone()
            if existing_user is None:
                if parent_id is not None:
                    parent = conn.execute("SELECT id FROM conversation_messages WHERE id = ? AND conversation_id = ? AND status = 'completed'", (str(parent_id), str(conversation_id))).fetchone()
                    if parent is None:
                        raise ConversationConflictError("Turn parent must be a completed message in this conversation.")
                conn.execute(
                    "INSERT INTO conversation_messages VALUES (?, ?, ?, 'user', ?, 'completed', NULL, ?, NULL, ?, ?)",
                    (str(user_id), str(conversation_id), str(parent_id) if parent_id else None,
                     prompt, _json(user_metadata) if user_metadata else None, now, now),
                )
            else:
                user = self._message(existing_user)
                if (
                    user.conversation_id != conversation_id or user.role != "user"
                    or user.parent_message_id != parent_id or user.content != prompt
                    or user.request_metadata != user_metadata
                ):
                    raise ConversationConflictError("Message IDs cannot be reused with different turn content.")
            history = self._history(conn, conversation_id, parent_id, history_limit)
            conn.execute("INSERT INTO conversation_messages VALUES (?, ?, ?, 'agent', '', 'pending', ?, ?, NULL, ?, ?)", (str(agent_id), str(conversation_id), str(user_id), agent, canonical, now, now))
            # Historical restrictions are immutable once set, including an empty JSON array.
            conn.execute(
                """UPDATE conversations SET agent=?,
                   selected_tool_names_json=COALESCE(selected_tool_names_json, ?),
                   tool_profile_id=COALESCE(tool_profile_id, ?),
                   active_leaf_message_id=?, updated_at=? WHERE id=?""",
                (agent, _json(selected_tool_names) if selected_tool_names is not None else None,
                 tool_profile_id, str(agent_id), now, str(conversation_id)),
            )
            user_row = conn.execute("SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id=?", (str(user_id),)).fetchone()
            agent_row = conn.execute("SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id=?", (str(agent_id),)).fetchone()
        return self._message(user_row), self._message(agent_row), history, False

    def _history(self, conn: sqlite3.Connection, conversation_id: UUID, leaf_id: UUID | None, limit: int) -> list[AgentMessage]:
        if leaf_id is None:
            return []
        rows = conn.execute("SELECT id,parent_message_id,role,content,status,request_metadata_json FROM conversation_messages WHERE conversation_id = ?", (str(conversation_id),)).fetchall()
        by_id = {str(row[0]): row for row in rows}
        current = str(leaf_id)
        seen: set[str] = set()
        path: list[sqlite3.Row | tuple[Any, ...]] = []
        while current:
            if current in seen:
                raise ConversationConflictError("Conversation history contains a cycle.")
            seen.add(current)
            row = by_id.get(current)
            if row is None:
                raise ConversationConflictError("Turn parent was not found in this conversation.")
            path.append(row)
            current = str(row[1]) if row[1] else ""
        # Walk newest first. A pending or failed answer cannot contribute a lone user turn.
        pairs = []
        for answer, user in zip(path, path[1:]):
            if len(pairs) >= limit // 2:
                break
            if (answer[2], answer[4], user[2], user[4]) != ("agent", "completed", "user", "completed"):
                continue
            metadata = _metadata(user[5]) or {}
            expansion = metadata.get("shortcut_expansion") if metadata.get("shortcut_id") else None
            pairs.append((
                AgentMessage(role="user", content=expansion if isinstance(expansion, str) else user[3]),
                AgentMessage(role="agent", content=answer[3]),
            ))
        return [message for pair in reversed(pairs) for message in pair]

    def finalize(
        self,
        *,
        conversation_id: UUID,
        agent_id: UUID,
        answer: str,
        status: str,
        response_metadata: dict[str, Any],
        project_scope_key: str | None = None,
        partition: str | None = None,
        connection: sqlite3.Connection | None = None,
    ) -> ConversationMessage:
        """Finalize a pending answer, optionally in a caller-owned transaction."""
        if connection is None:
            with self._connection() as conn, conn:
                return self.finalize(
                    conversation_id=conversation_id,
                    agent_id=agent_id,
                    answer=answer,
                    status=status,
                    response_metadata=response_metadata,
                    connection=conn,
                    project_scope_key=project_scope_key,
                    partition=partition,
                )
        now = utc_now_iso()
        result = connection.execute(
            """UPDATE conversation_messages SET content=?, status=?, response_metadata_json=?, updated_at=?
               WHERE id=? AND conversation_id=? AND status='pending' AND EXISTS (
                   SELECT 1 FROM conversations WHERE id=conversation_messages.conversation_id
                   AND project_scope_key IS ? AND (? IS NULL OR partition=?)
               )""",
            (answer, status, _json(response_metadata), now, str(agent_id), str(conversation_id),
             project_scope_key, partition, partition),
        )
        if result.rowcount != 1:
            raise ConversationConflictError("Pending conversation turn was no longer available.")
        connection.execute(
            "UPDATE conversations SET updated_at=? WHERE id=?",
            (now, str(conversation_id)),
        )
        row = connection.execute(
            "SELECT id,conversation_id,parent_message_id,role,content,status,agent,request_metadata_json,response_metadata_json,created_at,updated_at FROM conversation_messages WHERE id=?",
            (str(agent_id),),
        ).fetchone()
        return self._message(row)

    def recover_interrupted(self) -> int:
        now = utc_now_iso()
        metadata = _json({"error": "Agent turn was interrupted by an APEX restart."})
        with self._connection() as conn, conn:
            rows = conn.execute("SELECT DISTINCT conversation_id FROM conversation_messages WHERE status='pending'").fetchall()
            result = conn.execute("UPDATE conversation_messages SET status='interrupted', response_metadata_json=?, updated_at=? WHERE status='pending'", (metadata, now))
            for row in rows:
                conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (now, row[0]))
            return result.rowcount
