"""Local, partitioned persistence for the Portfolio timeline."""

from __future__ import annotations

import json
import sqlite3
import threading
from base64 import b64decode, urlsafe_b64encode
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import TYPE_CHECKING, Literal
from uuid import uuid4

from core.persistence_schema import validate_versioned_schema
from core.portfolio.demo import build_portfolio
from core.portfolio.models import (
    PortfolioEnrollment,
    PortfolioItem,
    PortfolioMode,
    PortfolioPin,
    PortfolioPinCreate,
    PortfolioPinMarker,
    PortfolioPinPage,
    PortfolioPinPatch,
    PortfolioProject,
    PortfolioProjectPatch,
    PortfolioRepository,
    PortfolioResponse,
    PortfolioScope,
    portfolio_window,
)

if TYPE_CHECKING:
    from clients.github_client import GitHubItem, GitHubRepository

_SCHEMA_VERSION = 4

# UTC timestamps use datetime.isoformat() with the +00:00 offset for indexed comparisons.
_SCHEMA = {
    "schema_versions": """CREATE TABLE IF NOT EXISTS schema_versions (
        domain TEXT PRIMARY KEY NOT NULL,
        version INTEGER NOT NULL CHECK(version >= 1)
    )""",
    "portfolio_projects": """CREATE TABLE portfolio_projects (
        partition TEXT NOT NULL CHECK(partition IN ('production', 'sandbox')),
        id TEXT NOT NULL,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
        sort_order INTEGER NOT NULL CHECK(sort_order >= 0),
        tracked INTEGER NOT NULL DEFAULT 1 CHECK(tracked IN (0, 1)),
        PRIMARY KEY (partition, id),
        UNIQUE (partition, sort_order)
    )""",
    "portfolio_repositories": """CREATE TABLE portfolio_repositories (
        partition TEXT NOT NULL,
        id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        enrollment_slug TEXT NOT NULL COLLATE NOCASE,
        canonical_slug TEXT,
        github_id INTEGER CHECK(github_id > 0),
        status TEXT NOT NULL DEFAULT 'never_checked'
            CHECK(status IN ('never_checked', 'complete', 'partial', 'failed')),
        reason_code TEXT NOT NULL DEFAULT 'never_checked' CHECK(length(reason_code) BETWEEN 1 AND 100),
        last_attempt_at TEXT,
        last_usable_at TEXT,
        last_complete_at TEXT,
        PRIMARY KEY (partition, id),
        UNIQUE (partition, project_id, id),
        UNIQUE (partition, enrollment_slug),
        UNIQUE (partition, github_id),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id)
    )""",
    "portfolio_items": """CREATE TABLE portfolio_items (
        partition TEXT NOT NULL,
        id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('release', 'pull_request')),
        source_id TEXT NOT NULL,
        title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 512),
        url TEXT NOT NULL CHECK(length(url) BETWEEN 1 AND 2048),
        created_at TEXT NOT NULL,
        published_at TEXT,
        merged_at TEXT,
        closed_at TEXT,
        CHECK(
            (kind = 'release' AND published_at IS NOT NULL AND merged_at IS NULL AND closed_at IS NULL)
            OR (kind = 'pull_request' AND published_at IS NULL)
        ),
        PRIMARY KEY (partition, id),
        UNIQUE (partition, project_id, id),
        UNIQUE (partition, repository_id, kind, source_id),
        FOREIGN KEY (partition, project_id, repository_id)
            REFERENCES portfolio_repositories(partition, project_id, id)
    )""",
    "portfolio_pins": """CREATE TABLE portfolio_pins (
        partition TEXT NOT NULL,
        id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        item_id TEXT,
        text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 2000),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
        PRIMARY KEY (partition, id),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id),
        FOREIGN KEY (partition, project_id, item_id) REFERENCES portfolio_items(partition, project_id, id)
    )""",
    "idx_portfolio_items_publication": """CREATE INDEX idx_portfolio_items_publication
        ON portfolio_items(partition, project_id, repository_id, published_at)
        WHERE kind = 'release'""",
    "idx_portfolio_items_opening": """CREATE INDEX idx_portfolio_items_opening
        ON portfolio_items(partition, project_id, repository_id, created_at)
        WHERE kind = 'pull_request'""",
    "idx_portfolio_items_terminal": """CREATE INDEX idx_portfolio_items_terminal
        ON portfolio_items(partition, project_id, repository_id, COALESCE(merged_at, closed_at))
        WHERE kind = 'pull_request'""",
    "idx_portfolio_pins_project": """CREATE INDEX idx_portfolio_pins_project
        ON portfolio_pins(partition, project_id, created_at, id)""",
}
_OWNED_SCHEMA = {name: sql for name, sql in _SCHEMA.items() if name != "schema_versions"}
_TABLE_NAMES = {name: () for name, sql in _OWNED_SCHEMA.items() if sql.startswith("CREATE TABLE")}
_REFRESH_COLUMNS = {
    "portfolio_repositories": ("retry_at TEXT", "PRIMARY KEY"),
    "portfolio_items": ("prerelease INTEGER NOT NULL DEFAULT 0 CHECK(prerelease IN (0, 1))", "CHECK(\n"),
}
_LINK_BLOCK_COLUMN = "links_blocked INTEGER NOT NULL DEFAULT 0 CHECK(links_blocked IN (0, 1))"
_PIN_RECEIPT_SCHEMA = """CREATE TABLE portfolio_pin_receipts (
    partition TEXT NOT NULL CHECK(partition IN ('production', 'sandbox')),
    id TEXT NOT NULL,
    creation_digest BLOB CHECK(creation_digest IS NULL OR (typeof(creation_digest) = 'blob' AND length(creation_digest) = 32)),
    PRIMARY KEY (partition, id)
)"""

_REPOSITORY_FIELDS = """
    r.id, COALESCE(r.canonical_slug, r.enrollment_slug) AS full_name,
    CASE WHEN NOT r.links_blocked THEN 'https://github.com/' || COALESCE(r.canonical_slug, r.enrollment_slug) END AS url,
    r.status, r.reason_code, r.last_attempt_at, r.last_usable_at, r.last_complete_at, r.retry_at
"""

_PROVIDER_COOLDOWN = """
    SELECT MAX(retry_at) FROM portfolio_repositories WHERE partition = :scope AND reason_code = 'rate_limited'
"""

_PIN_SELECT = """
    SELECT p.id, p.project_id, p.item_id, i.title AS anchor_title,
           p.text, p.created_at, p.updated_at, p.revision
    FROM portfolio_pins p
    LEFT JOIN portfolio_items i ON (i.partition, i.project_id, i.id) = (p.partition, p.project_id, p.item_id)
"""

# The three probes use the same indexed event times as the window query.
_EVENT_TIMES = (
    ("release", "published_at"),
    ("pull_request", "created_at"),
    ("pull_request", "COALESCE(merged_at, closed_at)"),
)
_LATEST_CACHED_ITEM = " UNION ALL ".join(
    f"""SELECT * FROM (
        SELECT id, {event_time} AS event_at FROM portfolio_items
        WHERE (partition, project_id, repository_id) = (r.partition, r.project_id, r.id)
          AND kind = '{kind}' AND {event_time} < :window_start
        ORDER BY {event_time} DESC LIMIT 1
    )"""
    for kind, event_time in _EVENT_TIMES
)

# Drive each event lookup from its repository so SQLite can use the indexed time bounds.
_VISIBLE_ITEMS = """
    WITH repositories AS (
        SELECT r.partition, r.project_id, r.id
        FROM portfolio_projects p
        JOIN portfolio_repositories r ON r.partition = p.partition AND r.project_id = p.id
        WHERE p.partition = :scope AND (:include_inactive OR p.tracked)
    ),
    events AS (
        SELECT i.partition, i.id, i.published_at AS event_at FROM repositories r
        CROSS JOIN portfolio_items i ON (i.partition, i.project_id, i.repository_id) = (r.partition, r.project_id, r.id)
        WHERE i.kind = 'release' AND i.published_at BETWEEN :start AND :end
        UNION ALL
        SELECT i.partition, i.id, i.created_at FROM repositories r
        CROSS JOIN portfolio_items i ON (i.partition, i.project_id, i.repository_id) = (r.partition, r.project_id, r.id)
        WHERE i.kind = 'pull_request' AND i.created_at BETWEEN :start AND :end
        UNION ALL
        SELECT i.partition, i.id, COALESCE(i.merged_at, i.closed_at) FROM repositories r
        CROSS JOIN portfolio_items i ON (i.partition, i.project_id, i.repository_id) = (r.partition, r.project_id, r.id)
        WHERE i.kind = 'pull_request' AND COALESCE(i.merged_at, i.closed_at) BETWEEN :start AND :end
    ),
    visible AS (
        SELECT partition, id, MAX(event_at) AS latest_at FROM events GROUP BY partition, id
    )
    SELECT i.project_id, i.id, i.repository_id, i.kind, i.title,
           CASE WHEN NOT r.links_blocked THEN i.url END AS url,
           i.created_at, i.published_at, i.merged_at, i.closed_at, i.prerelease
    FROM visible v JOIN portfolio_items i ON (i.partition, i.id) = (v.partition, v.id)
    JOIN portfolio_repositories r ON (r.partition, r.id) = (i.partition, i.repository_id)
    ORDER BY v.latest_at DESC, i.id
"""


class PortfolioStoreError(RuntimeError):
    """Base class for Portfolio persistence failures."""


class PortfolioConflictError(PortfolioStoreError):
    """The requested change conflicts with a saved Portfolio record."""


class PortfolioProjectNotFoundError(PortfolioStoreError):
    """The requested project is absent from this scope."""


class PortfolioRepositoryNotFoundError(PortfolioStoreError):
    """The requested repository is absent or untracked in this scope."""


class PortfolioPinNotFoundError(PortfolioStoreError):
    """The requested pin or anchor is absent from the applicable scope."""


class PortfolioPinCursorError(PortfolioStoreError):
    """The pin page cursor is malformed."""


@dataclass(frozen=True)
class RefreshTarget:
    repository: PortfolioRepository
    github_id: int | None


@dataclass(frozen=True)
class RefreshObservation:
    attempted_at: datetime
    observed_at: datetime
    status: Literal["complete", "partial", "failed"]
    reason_code: str
    retry_at: datetime | None
    identity: GitHubRepository | None = None
    items: tuple[GitHubItem, ...] = ()
    usable_empty_feed: bool = False


def _timestamp(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat() if value is not None else None


def _pin_digest(pin_id: str, project_id: str, item_id: str | None, text: str) -> bytes:
    return sha256(json.dumps([pin_id, project_id, item_id, text]).encode("ascii")).digest()


class PortfolioStore:
    """Owns an idle SQLite connection opened with check_same_thread=False."""

    def __init__(self, connection: sqlite3.Connection) -> None:
        self._lock = threading.Lock()
        self._connection: sqlite3.Connection | None = connection
        try:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys = ON")
            if connection.execute("PRAGMA foreign_keys").fetchone()[0] != 1:
                raise PortfolioStoreError("Portfolio requires SQLite foreign key enforcement.")
            with self._transaction(write=True) as conn:
                version = self.validate_schema(conn)
                if version is None:
                    for statement in _SCHEMA.values():
                        conn.execute(statement)
                if version in (None, 1):
                    for table, (column, _) in _REFRESH_COLUMNS.items():
                        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column}")
                if version in (None, 1, 2):
                    conn.execute(_PIN_RECEIPT_SCHEMA)
                    conn.executemany(
                        "INSERT INTO portfolio_pin_receipts(partition, id, creation_digest) VALUES (?, ?, ?)",
                        (
                            (scope, pin_id, _pin_digest(pin_id, project_id, item_id, text))
                            for scope, pin_id, project_id, item_id, text in conn.execute(
                                "SELECT partition, id, project_id, item_id, text FROM portfolio_pins"
                            )
                        ),
                    )
                if version != _SCHEMA_VERSION:
                    conn.execute(f"ALTER TABLE portfolio_repositories ADD COLUMN {_LINK_BLOCK_COLUMN}")
                    conn.execute("UPDATE portfolio_repositories SET links_blocked = 1 WHERE reason_code = 'identity_conflict'")
                    conn.execute(
                        """INSERT INTO schema_versions(domain, version) VALUES ('portfolio', ?)
                            ON CONFLICT(domain) DO UPDATE SET version = excluded.version""",
                        (_SCHEMA_VERSION,),
                    )
                    self.validate_schema(conn)
        except BaseException:
            self.close()
            raise

    @staticmethod
    def validate_schema(connection: sqlite3.Connection) -> int | None:
        """Accept absent Portfolio data and reject incompatible schemas without writing."""
        version = validate_versioned_schema(
            connection,
            domain="portfolio",
            version=_SCHEMA_VERSION,
            legacy_versions=frozenset({1, 2, 3}),
            tables=_TABLE_NAMES,
            optional_tables={"portfolio_pin_receipts": ()},
            error_type=PortfolioStoreError,
        )
        expected_schema = dict(_OWNED_SCHEMA)
        if version in (3, _SCHEMA_VERSION):
            expected_schema["portfolio_pin_receipts"] = _PIN_RECEIPT_SCHEMA
        owned_names = (*_OWNED_SCHEMA, "portfolio_pin_receipts")
        placeholders = ", ".join("?" for _ in owned_names)
        objects = {
            row[0]: row[1] for row in connection.execute(
                f"SELECT name, sql FROM sqlite_master WHERE name IN ({placeholders})",
                owned_names,
            )
        }
        if not objects:
            return version
        if objects.keys() != expected_schema.keys():
            raise PortfolioStoreError("Unsupported portfolio persistence schema: incomplete or unexpected objects.")
        # SQLite writes added columns at the end of the column list, before table constraints.
        for name, expected in expected_schema.items():
            if version in (2, 3, _SCHEMA_VERSION) and name in _REFRESH_COLUMNS:
                column, before = _REFRESH_COLUMNS[name]
                if version == _SCHEMA_VERSION and name == "portfolio_repositories":
                    column = f"{column}, {_LINK_BLOCK_COLUMN}"
                expected = expected.replace(f"        {before}", f"        {column}, {before}", 1)
            if objects[name].split() != expected.split():
                raise PortfolioStoreError(f"Unsupported portfolio persistence schema: invalid definition for {name!r}.")
        return version

    @contextmanager
    def _transaction(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._connection
            if conn is None:
                raise PortfolioStoreError("Portfolio store is closed.")
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield conn
                conn.execute("COMMIT")
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise

    def close(self) -> None:
        with self._lock:
            if self._connection is not None:
                self._connection.close()
                self._connection = None

    def read(
        self, scope: PortfolioScope, *, mode: PortfolioMode, now: datetime, include_inactive: bool = False,
    ) -> PortfolioResponse:
        start, end = portfolio_window(now)
        items: dict[str, list[PortfolioItem]] = defaultdict(list)
        with self._transaction() as conn:
            for row in conn.execute(
                _VISIBLE_ITEMS,
                {"scope": scope, "include_inactive": include_inactive, "start": start.isoformat(), "end": end.isoformat()},
            ):
                item = dict(row)
                project_id = item.pop("project_id")
                items[project_id].append(PortfolioItem.model_validate(item))
            projects = self._read_projects(
                conn, scope, include_inactive=include_inactive, items=items, window_start=start, now=end,
            )
        return PortfolioResponse(window_start=start, window_end=end, mode=mode, projects=projects)

    @staticmethod
    def _read_projects(
        conn: sqlite3.Connection,
        scope: PortfolioScope,
        *,
        include_inactive: bool,
        project_id: str | None = None,
        items: dict[str, list[PortfolioItem]] | None = None,
        window_start: datetime | None = None,
        now: datetime | None = None,
    ) -> list[PortfolioProject]:
        where = "WHERE p.partition = :scope AND (:include_inactive OR p.tracked)"
        parameters = {
            "scope": scope, "include_inactive": include_inactive,
            "project_id": project_id, "window_start": _timestamp(window_start), "now": _timestamp(now),
        }
        if project_id is not None:
            where += " AND p.id = :project_id"

        repos: dict[str, list[PortfolioRepository]] = defaultdict(list)
        for row in conn.execute(
            f"""SELECT r.project_id, {_REPOSITORY_FIELDS}, latest.title AS latest_event_title,
                       CASE WHEN NOT r.links_blocked THEN latest.url END AS latest_event_url,
                       CASE
                           WHEN latest.kind = 'release' THEN latest.published_at
                           WHEN COALESCE(latest.merged_at, latest.closed_at) < :window_start
                               THEN COALESCE(latest.merged_at, latest.closed_at)
                           ELSE latest.created_at
                       END AS latest_event_at
                FROM portfolio_projects p
                JOIN portfolio_repositories r ON r.partition = p.partition AND r.project_id = p.id
                LEFT JOIN portfolio_items latest ON latest.partition = r.partition AND latest.id = (
                    SELECT id FROM ({_LATEST_CACHED_ITEM}) ORDER BY event_at DESC, id LIMIT 1
                ) AND :window_start IS NOT NULL
                  AND (r.status IN ('partial', 'failed') OR :now < ({_PROVIDER_COOLDOWN}))
                {where} ORDER BY r.id""",
            parameters,
        ):
            repo = dict(row)
            repos[repo.pop("project_id")].append(PortfolioRepository.model_validate(repo))

        pins: dict[str, list[PortfolioPinMarker]] = defaultdict(list)
        for row in conn.execute(
            f"""SELECT a.project_id, a.id, a.item_id, a.created_at FROM portfolio_projects p
                JOIN portfolio_pins a ON a.partition = p.partition AND a.project_id = p.id
                {where} ORDER BY a.created_at, a.id""",
            parameters,
        ):
            pin = dict(row)
            pins[pin.pop("project_id")].append(PortfolioPinMarker.model_validate(pin))

        return [
            PortfolioProject(
                id=row["id"], name=row["name"], order=row["sort_order"], tracked=bool(row["tracked"]),
                repositories=repos[row["id"]], items=items.get(row["id"], []) if items is not None else [],
                pin_count=len(pins[row["id"]]), pin_markers=pins[row["id"]],
            )
            for row in conn.execute(
                f"SELECT p.id, p.name, p.sort_order, p.tracked FROM portfolio_projects p {where} ORDER BY p.sort_order",
                parameters,
            )
        ]

    @staticmethod
    def _insert_project(conn: sqlite3.Connection, scope: PortfolioScope, project_id: str, name: str) -> None:
        conn.execute(
            """INSERT INTO portfolio_projects(partition, id, name, sort_order)
                SELECT ?, ?, ?, COALESCE(MAX(sort_order) + 1, 0)
                FROM portfolio_projects WHERE partition = ?""",
            (scope, project_id, name, scope),
        )

    def enroll(self, scope: PortfolioScope, request: PortfolioEnrollment) -> PortfolioProject:
        with self._transaction(write=True) as conn:
            existing = conn.execute(
                """SELECT p.id, p.name FROM portfolio_repositories r
                    JOIN portfolio_projects p ON p.partition = r.partition AND p.id = r.project_id
                    WHERE r.partition = ? AND (r.enrollment_slug = ? OR r.canonical_slug = ? COLLATE NOCASE)
                    ORDER BY (r.enrollment_slug = ?) DESC LIMIT 1""",
                (scope, request.repository, request.repository, request.repository),
            ).fetchone()
            if existing is not None:
                if existing["name"] != request.name:
                    raise PortfolioConflictError("Repository already belongs to a Portfolio project.")
                project_id = existing["id"]
                conn.execute(
                    "UPDATE portfolio_projects SET tracked = 1 WHERE partition = ? AND id = ? AND tracked = 0",
                    (scope, project_id),
                )
            else:
                project_id = str(uuid4())
                self._insert_project(conn, scope, project_id, request.name)
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES (?, ?, ?, ?)""",
                    (scope, str(uuid4()), project_id, request.repository),
                )
            return self._read_projects(conn, scope, include_inactive=True, project_id=project_id)[0]

    def update(self, scope: PortfolioScope, project_id: str, request: PortfolioProjectPatch) -> PortfolioProject:
        with self._transaction(write=True) as conn:
            cursor = conn.execute(
                """UPDATE portfolio_projects SET name = COALESCE(?, name), tracked = COALESCE(?, tracked)
                    WHERE partition = ? AND id = ?""",
                (request.name, request.tracked, scope, project_id),
            )
            if cursor.rowcount != 1:
                raise PortfolioProjectNotFoundError("Portfolio project was not found.")
            return self._read_projects(conn, scope, include_inactive=True, project_id=project_id)[0]

    @staticmethod
    def _require_project(conn: sqlite3.Connection, scope: PortfolioScope, project_id: str) -> None:
        if conn.execute(
            "SELECT 1 FROM portfolio_projects WHERE partition = ? AND id = ?", (scope, project_id),
        ).fetchone() is None:
            raise PortfolioProjectNotFoundError("Portfolio project not found.")

    @staticmethod
    def _pin_row(conn: sqlite3.Connection, scope: PortfolioScope, pin_id: str) -> sqlite3.Row | None:
        return conn.execute(f"{_PIN_SELECT} WHERE p.partition = ? AND p.id = ?", (scope, pin_id)).fetchone()

    def create_pin(
        self, scope: PortfolioScope, project_id: str, request: PortfolioPinCreate, *, now: datetime,
    ) -> PortfolioPin:
        pin_id = str(request.id)
        digest = _pin_digest(pin_id, project_id, request.item_id, request.text)
        with self._transaction(write=True) as conn:
            self._require_project(conn, scope, project_id)
            if request.item_id is not None and conn.execute(
                "SELECT 1 FROM portfolio_items WHERE partition = ? AND project_id = ? AND id = ?",
                (scope, project_id, request.item_id),
            ).fetchone() is None:
                raise PortfolioPinNotFoundError("Portfolio pin anchor not found.")

            receipt = conn.execute(
                "SELECT creation_digest FROM portfolio_pin_receipts WHERE partition = ? AND id = ?", (scope, pin_id),
            ).fetchone()
            if receipt is not None:
                existing = self._pin_row(conn, scope, pin_id) if receipt[0] == digest else None
                if existing is None:
                    raise PortfolioConflictError("Portfolio pin ID is already in use or was removed.")
                return PortfolioPin.model_validate(dict(existing))

            timestamp = _timestamp(now)
            conn.execute(
                """INSERT INTO portfolio_pins(partition, id, project_id, item_id, text, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (scope, pin_id, project_id, request.item_id, request.text, timestamp, timestamp),
            )
            conn.execute(
                "INSERT INTO portfolio_pin_receipts(partition, id, creation_digest) VALUES (?, ?, ?)",
                (scope, pin_id, digest),
            )
            return PortfolioPin.model_validate(dict(self._pin_row(conn, scope, pin_id)))

    @staticmethod
    def _raise_pin_write_error(conn: sqlite3.Connection, scope: PortfolioScope, pin_id: str) -> None:
        if conn.execute(
            "SELECT 1 FROM portfolio_pins WHERE partition = ? AND id = ?", (scope, pin_id),
        ).fetchone() is None:
            raise PortfolioPinNotFoundError("Portfolio pin not found.")
        raise PortfolioConflictError("Portfolio pin revision changed. Reload pins before saving.")

    def update_pin(
        self, scope: PortfolioScope, pin_id: str, request: PortfolioPinPatch, *, now: datetime,
    ) -> PortfolioPin:
        with self._transaction(write=True) as conn:
            # SQLite's integer affinity compares decimal parameters without a Python int64 packing limit.
            updated = conn.execute(
                """UPDATE portfolio_pins SET text = ?, updated_at = ?, revision = revision + 1
                    WHERE partition = ? AND id = ? AND revision = ?""",
                (request.text, _timestamp(now), scope, pin_id, str(request.expected_revision)),
            )
            if updated.rowcount != 1:
                self._raise_pin_write_error(conn, scope, pin_id)
            return PortfolioPin.model_validate(dict(self._pin_row(conn, scope, pin_id)))

    def delete_pin(self, scope: PortfolioScope, pin_id: str, expected_revision: int) -> None:
        with self._transaction(write=True) as conn:
            deleted = conn.execute(
                "DELETE FROM portfolio_pins WHERE partition = ? AND id = ? AND revision = ?",
                (scope, pin_id, str(expected_revision)),
            )
            if deleted.rowcount != 1:
                self._raise_pin_write_error(conn, scope, pin_id)
            # Retire the client ID so an in-flight create retry cannot restore the removed text.
            conn.execute(
                """INSERT INTO portfolio_pin_receipts(partition, id) VALUES (?, ?)
                    ON CONFLICT(partition, id) DO UPDATE SET creation_digest = NULL""",
                (scope, pin_id),
            )

    def list_pins(
        self, scope: PortfolioScope, project_id: str, *, cursor: str | None, limit: int,
    ) -> PortfolioPinPage:
        where = "p.partition = ? AND p.project_id = ?"
        parameters = [scope, project_id]
        if cursor is not None:
            try:
                timestamp, pin_id = b64decode(cursor, altchars=b"-_", validate=True).decode("utf-8").split("\n", 1)
                if datetime.fromisoformat(timestamp).utcoffset() is None or not pin_id:
                    raise ValueError
            except ValueError:
                raise PortfolioPinCursorError("Invalid Portfolio pin cursor.") from None
            where += " AND (p.created_at, p.id) < (?, ?)"
            parameters.extend((timestamp, pin_id))

        with self._transaction() as conn:
            self._require_project(conn, scope, project_id)
            rows = conn.execute(
                f"{_PIN_SELECT} WHERE {where} ORDER BY p.created_at DESC, p.id DESC LIMIT ?",
                (*parameters, limit + 1),
            ).fetchall()

        next_cursor = None
        if len(rows) > limit:
            rows.pop()
            last = rows[-1]
            next_cursor = urlsafe_b64encode(f"{last['created_at']}\n{last['id']}".encode("utf-8")).decode("ascii")
        return PortfolioPinPage(
            pins=[PortfolioPin.model_validate(dict(row)) for row in rows], next_cursor=next_cursor,
        )

    def refresh_target(self, scope: PortfolioScope, repository_id: str) -> RefreshTarget:
        with self._transaction() as conn:
            row = conn.execute(
                f"""SELECT {_REPOSITORY_FIELDS}, r.github_id
                    FROM portfolio_repositories r
                    JOIN portfolio_projects p ON (p.partition, p.id) = (r.partition, r.project_id)
                    WHERE r.partition = ? AND r.id = ? AND p.tracked""",
                (scope, repository_id),
            ).fetchone()
            if row is None:
                raise PortfolioRepositoryNotFoundError("Tracked Portfolio repository was not found.")
            values = dict(row)
            github_id = values.pop("github_id")
            return RefreshTarget(PortfolioRepository.model_validate(values), github_id)

    def rate_limit_until(self, scope: PortfolioScope) -> datetime | None:
        with self._transaction() as conn:
            retry_at = conn.execute(_PROVIDER_COOLDOWN, {"scope": scope}).fetchone()[0]
            return datetime.fromisoformat(retry_at) if retry_at else None

    def save_refresh(
        self, scope: PortfolioScope, repository_id: str, observation: RefreshObservation,
    ) -> PortfolioRepository:
        identity = observation.identity
        status, reason, retry_at = observation.status, observation.reason_code, observation.retry_at
        with self._transaction(write=True) as conn:
            row = conn.execute(
                """SELECT project_id, github_id, COALESCE(canonical_slug, enrollment_slug) AS full_name
                    FROM portfolio_repositories WHERE partition = ? AND id = ?""",
                (scope, repository_id),
            ).fetchone()
            if row is None:
                raise PortfolioRepositoryNotFoundError("Portfolio repository was not found.")

            links_blocked = True if reason == "identity_conflict" else None
            if identity is not None and (
                row["github_id"] not in (None, identity.github_id)
                or conn.execute(
                    "SELECT 1 FROM portfolio_repositories WHERE partition = ? AND github_id = ? AND id != ?",
                    (scope, identity.github_id, repository_id),
                ).fetchone() is not None
            ):
                # Protect an existing repository binding and its item anchors.
                identity = None
                links_blocked = True
                status = "failed"
                if reason != "rate_limited":
                    reason = "identity_conflict"
                retry_at = retry_at or (observation.observed_at + timedelta(minutes=2))

            if identity is not None:
                links_blocked = False
                if identity.full_name != row["full_name"]:
                    conn.execute(
                        """UPDATE portfolio_items
                            SET url = CASE
                                WHEN length(:new_prefix) + length(url) - length(:old_prefix) <= 2048
                                    THEN :new_prefix || substr(url, length(:old_prefix) + 1)
                                ELSE :new_prefix || CASE WHEN kind = 'release' THEN '/releases' ELSE '/pulls' END
                            END
                            WHERE partition = :scope AND repository_id = :repository_id
                              AND substr(url, 1, length(:old_prefix) + 1) = :old_prefix || '/'""",
                        {
                            "new_prefix": f"https://github.com/{identity.full_name}",
                            "old_prefix": f"https://github.com/{row['full_name']}",
                            "scope": scope, "repository_id": repository_id,
                        },
                    )
                written = conn.executemany(
                    """INSERT INTO portfolio_items(
                        partition, id, project_id, repository_id, kind, source_id, title, url,
                        created_at, published_at, merged_at, closed_at, prerelease
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(partition, repository_id, kind, source_id) DO UPDATE SET
                        title = excluded.title, url = excluded.url, created_at = excluded.created_at,
                        published_at = excluded.published_at,
                        merged_at = COALESCE(excluded.merged_at, portfolio_items.merged_at),
                        closed_at = COALESCE(excluded.closed_at, portfolio_items.closed_at),
                        prerelease = excluded.prerelease
                    WHERE portfolio_items.kind != 'pull_request' OR portfolio_items.created_at = excluded.created_at""",
                    (
                        (scope, str(uuid4()), row["project_id"], repository_id, item.kind, item.source_id,
                         item.title, item.url, _timestamp(item.created_at), _timestamp(item.published_at),
                         _timestamp(item.merged_at), _timestamp(item.closed_at), item.prerelease)
                        for item in observation.items
                    ),
                ).rowcount
                if written < len(observation.items):
                    # A PR cannot change its opening time. Retaining cached
                    # terminal events is safe only for the original opening.
                    status = "partial" if written > 0 or observation.usable_empty_feed else "failed"
                    if reason in ("observed", "page_limit"):
                        reason = "invalid_response"
                        retry_at = observation.observed_at + timedelta(minutes=2)

            observed_at = _timestamp(observation.observed_at)
            conn.execute(
                """UPDATE portfolio_repositories SET
                    github_id = COALESCE(?, github_id), canonical_slug = COALESCE(?, canonical_slug),
                    links_blocked = COALESCE(?, links_blocked),
                    status = ?, reason_code = ?, retry_at = ?, last_attempt_at = ?,
                    last_usable_at = COALESCE(?, last_usable_at),
                    last_complete_at = COALESCE(?, last_complete_at)
                WHERE partition = ? AND id = ?""",
                (identity.github_id if identity else None, identity.full_name if identity else None,
                 links_blocked, status, reason, _timestamp(retry_at), _timestamp(observation.attempted_at),
                 observed_at if status != "failed" else None, observed_at if status == "complete" else None,
                 scope, repository_id),
            )
            saved = conn.execute(
                f"SELECT {_REPOSITORY_FIELDS} FROM portfolio_repositories r WHERE r.partition = ? AND r.id = ?",
                (scope, repository_id),
            ).fetchone()
            return PortfolioRepository.model_validate(dict(saved))

    def seed_synthetic(self, now: datetime) -> None:
        """Add sandbox fixtures once per enrollment, preserving local changes and dates."""
        fixtures = build_portfolio("sandbox", clock=lambda: now)
        with self._transaction(write=True) as conn:
            for project in fixtures.projects:
                (repo,) = project.repositories
                if conn.execute(
                    "SELECT 1 FROM portfolio_repositories WHERE partition = 'sandbox' AND enrollment_slug = ?",
                    (repo.full_name,),
                ).fetchone() is not None:
                    continue
                self._insert_project(conn, "sandbox", project.id, project.name)
                conn.execute(
                    """INSERT INTO portfolio_repositories(
                        partition, id, project_id, enrollment_slug, status, reason_code,
                        last_attempt_at, last_usable_at, last_complete_at
                    ) VALUES ('sandbox', ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (repo.id, project.id, repo.full_name, repo.status, repo.reason_code,
                     _timestamp(repo.last_attempt_at), _timestamp(repo.last_usable_at), _timestamp(repo.last_complete_at)),
                )
                conn.executemany(
                    """INSERT INTO portfolio_items(
                        partition, id, project_id, repository_id, kind, source_id, title, url,
                        created_at, published_at, merged_at, closed_at
                    ) VALUES ('sandbox', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        (item.id, project.id, item.repository_id, item.kind, item.id, item.title, item.url,
                         _timestamp(item.created_at), _timestamp(item.published_at),
                         _timestamp(item.merged_at), _timestamp(item.closed_at))
                        for item in project.items
                    ),
                )
