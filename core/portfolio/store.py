"""Local, partitioned persistence for the Portfolio timeline."""

from __future__ import annotations

import sqlite3
import threading
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import uuid4

from core.persistence_schema import validate_versioned_schema
from core.portfolio.demo import build_portfolio
from core.portfolio.models import (
    PortfolioEnrollment,
    PortfolioItem,
    PortfolioMode,
    PortfolioPinMarker,
    PortfolioProject,
    PortfolioProjectPatch,
    PortfolioRepository,
    PortfolioResponse,
    PortfolioScope,
    portfolio_window,
)

_SCHEMA_VERSION = 1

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
    SELECT i.project_id, i.id, i.repository_id, i.kind, i.title, i.url,
           i.created_at, i.published_at, i.merged_at, i.closed_at
    FROM visible v JOIN portfolio_items i ON (i.partition, i.id) = (v.partition, v.id)
    ORDER BY v.latest_at DESC, i.id
"""


class PortfolioStoreError(RuntimeError):
    """Base class for Portfolio persistence failures."""


class PortfolioConflictError(PortfolioStoreError):
    """The requested repository already belongs to another enrollment."""


class PortfolioProjectNotFoundError(PortfolioStoreError):
    """The requested project is absent from this scope."""


def _timestamp(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat() if value is not None else None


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
                self.validate_schema(conn)
                if conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'portfolio_projects'").fetchone() is None:
                    for statement in _SCHEMA.values():
                        conn.execute(statement)
                    conn.execute(
                        "INSERT INTO schema_versions(domain, version) VALUES ('portfolio', ?)",
                        (_SCHEMA_VERSION,),
                    )
        except BaseException:
            self.close()
            raise

    @staticmethod
    def validate_schema(connection: sqlite3.Connection) -> None:
        """Accept absent Portfolio data and reject incompatible schemas without writing."""
        validate_versioned_schema(
            connection,
            domain="portfolio",
            version=_SCHEMA_VERSION,
            tables=_TABLE_NAMES,
            error_type=PortfolioStoreError,
        )
        placeholders = ", ".join("?" for _ in _OWNED_SCHEMA)
        objects = {
            row[0]: row[1] for row in connection.execute(
                f"SELECT name, sql FROM sqlite_master WHERE name IN ({placeholders})",
                tuple(_OWNED_SCHEMA),
            )
        }
        if not objects:
            return
        # Version 1 has one canonical layout. SQLite backups preserve these
        # definitions, including keys and defaults that column names cannot prove.
        for name, expected in _OWNED_SCHEMA.items():
            actual = objects.get(name)
            if actual is None or actual.split() != expected.split():
                raise PortfolioStoreError(f"Unsupported portfolio persistence schema: invalid definition for {name!r}.")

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
            projects = self._read_projects(conn, scope, include_inactive=include_inactive, items=items)
        return PortfolioResponse(window_start=start, window_end=end, mode=mode, projects=projects)

    @staticmethod
    def _read_projects(
        conn: sqlite3.Connection,
        scope: PortfolioScope,
        *,
        include_inactive: bool,
        project_id: str | None = None,
        items: dict[str, list[PortfolioItem]] | None = None,
    ) -> list[PortfolioProject]:
        where = "WHERE p.partition = :scope AND (:include_inactive OR p.tracked)"
        parameters = {"scope": scope, "include_inactive": include_inactive, "project_id": project_id}
        if project_id is not None:
            where += " AND p.id = :project_id"

        repos: dict[str, list[PortfolioRepository]] = defaultdict(list)
        for row in conn.execute(
            f"""SELECT r.project_id, r.id, COALESCE(r.canonical_slug, r.enrollment_slug) AS full_name,
                       'https://github.com/' || COALESCE(r.canonical_slug, r.enrollment_slug) AS url,
                       r.status, r.reason_code, r.last_attempt_at, r.last_usable_at, r.last_complete_at
                FROM portfolio_projects p
                JOIN portfolio_repositories r ON r.partition = p.partition AND r.project_id = p.id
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
                    WHERE r.partition = ? AND r.enrollment_slug = ?""",
                (scope, request.repository),
            ).fetchone()
            if existing is not None:
                if existing["name"] != request.name:
                    raise PortfolioConflictError("Repository already belongs to a Portfolio project.")
                project_id = existing["id"]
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
