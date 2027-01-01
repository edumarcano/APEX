"""Local, partitioned persistence for Portfolio activity and current work."""

from __future__ import annotations

import json
import sqlite3
import threading
from base64 import b64decode, urlsafe_b64encode
from collections import defaultdict
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import TYPE_CHECKING, Literal
from uuid import NAMESPACE_URL, uuid4, uuid5

from clients.github_client import GitHubItemIdentity, GitHubOpenKind, is_github_item_url, is_github_repository_slug
from core.persistence_schema import validate_versioned_schema
from core.portfolio.demo import build_portfolio
from core.portfolio.models import (
    MAX_LINK_REVISION,
    Arrangement,
    ManageProject,
    StarActivity,
    LocalProjectCreate,
    RepositoryAttachment,
    WorkspaceProject,
    OPEN_WORK_KINDS,
    OPEN_WORK_PREVIEW_SIZE,
    OpenWorkCoverage,
    OpenWorkItem,
    OpenWorkPage,
    OpenWorkPreview,
    PinStatus,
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
    PortfolioResume,
    PortfolioResumeProject,
    PortfolioScope,
    ProjectFocus,
    RepositoryLink,
    RoutineMergePage,
    portfolio_window,
)
from core.portfolio.project_choices import (
    MAX_POSITION,
    AttachmentContext,
    DeskPlacementSource,
    FocusAction,
    GitHubSource,
    LibraryIdentity,
    LinkSource,
    LocalFileSource,
    NextUp,
    PinLifecycleRequest,
    PinLifecycleResult,
    PinSource,
    PlacementAction,
    ProjectChoiceAction,
    ProjectDeskPlacementRequest,
    ProjectHomeEntry,
    ProjectLibraryPage,
    ProjectLibraryQuery,
    ProjectLibraryRow,
    ProjectReference,
    ProjectReferences,
    ProjectsHome,
    ReferenceCandidate,
    ReferenceCandidates,
    ReferenceRepository,
    ReferenceWrite,
    RestoreAction,
    ShortlistAction,
    StartHereAction,
    WaitingAction,
    WaitingChoice,
)
from core.portfolio.project_library import matches, ordered_page
from core.portfolio.workspace import (
    archive_generation, completed_sql, initialize_workspace, reference_event, validate_workspace,
)

if TYPE_CHECKING:
    from clients.github_client import GitHubItem, GitHubOpenItem, GitHubRepository

_SCHEMA_VERSION = 13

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

_V5_ITEMS = _SCHEMA["portfolio_items"].replace(
    "kind IN ('release', 'pull_request')", "kind IN ('release', 'pull_request', 'issue')",
).replace(
    "        CHECK(\n",
    f"        {_REFRESH_COLUMNS['portfolio_items'][0]},\n"
    "        routine INTEGER CHECK(routine IS NULL OR (routine IN (0, 1) AND kind = 'pull_request')),\n"
    "        CHECK(\n",
).replace(
    "OR (kind = 'pull_request' AND published_at IS NULL)",
    "OR (kind = 'pull_request' AND published_at IS NULL)\n"
    "            OR (kind = 'issue' AND published_at IS NULL AND merged_at IS NULL AND closed_at IS NULL)",
).replace(
    "        FOREIGN KEY (partition, project_id, repository_id)",
    "        UNIQUE (partition, project_id, repository_id, kind, id),\n"
    "        FOREIGN KEY (partition, project_id, repository_id)",
)
_V5_OPEN_SCHEMA = {
    "portfolio_open_work": """CREATE TABLE portfolio_open_work (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('pull_request', 'issue')),
        item_id TEXT NOT NULL,
        number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 9007199254740991),
        updated_at TEXT NOT NULL,
        draft INTEGER CHECK(draft IN (0, 1)),
        confirmed INTEGER NOT NULL CHECK(confirmed IN (0, 1)),
        CHECK((kind = 'pull_request' AND draft IS NOT NULL) OR (kind = 'issue' AND draft IS NULL)),
        PRIMARY KEY (partition, item_id),
        UNIQUE (partition, repository_id, kind, number),
        FOREIGN KEY (partition, project_id, repository_id, kind, item_id)
            REFERENCES portfolio_items(partition, project_id, repository_id, kind, id)
    )""",
    "portfolio_open_feeds": """CREATE TABLE portfolio_open_feeds (
        partition TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('pull_request', 'issue')),
        status TEXT NOT NULL CHECK(status IN ('complete', 'partial', 'failed')),
        reason_code TEXT NOT NULL CHECK(length(reason_code) BETWEEN 1 AND 100),
        last_attempt_at TEXT NOT NULL,
        last_usable_at TEXT,
        last_complete_at TEXT,
        retry_at TEXT,
        PRIMARY KEY (partition, repository_id, kind),
        FOREIGN KEY (partition, repository_id) REFERENCES portfolio_repositories(partition, id)
    )""",
    "idx_portfolio_open_repository": """CREATE INDEX idx_portfolio_open_repository
        ON portfolio_open_work(partition, repository_id, kind, updated_at DESC, item_id DESC)""",
    "idx_portfolio_open_project": """CREATE INDEX idx_portfolio_open_project
        ON portfolio_open_work(partition, project_id, kind, updated_at DESC, item_id DESC)""",
    "idx_portfolio_routine_merges": """CREATE INDEX idx_portfolio_routine_merges
        ON portfolio_items(partition, project_id, merged_at DESC, id DESC)
        WHERE kind = 'pull_request' AND routine = 1""",
    "idx_portfolio_pins_anchor": """CREATE INDEX idx_portfolio_pins_anchor
        ON portfolio_pins(partition, project_id, item_id) WHERE item_id IS NOT NULL""",
}
_V6_FOCUS_COLUMN = "focus TEXT NOT NULL DEFAULT 'active' CHECK(focus IN ('active', 'paused'))"
_V6_LINK_REVISION_COLUMN = (
    "link_revision INTEGER NOT NULL DEFAULT 0 "
    f"CHECK(typeof(link_revision) = 'integer' AND link_revision BETWEEN 0 AND {MAX_LINK_REVISION})"
)
_V7_PIN_STATUS_COLUMN = "status TEXT NOT NULL DEFAULT 'note' CHECK(status IN ('note', 'next_up', 'done'))"
_V7_NEXT_UP_INDEX = """CREATE INDEX idx_portfolio_pins_next_up
        ON portfolio_pins(partition, project_id, updated_at DESC, id DESC) WHERE status = 'next_up'"""
_V8_ACKNOWLEDGEMENTS = """CREATE TABLE portfolio_acknowledgements (
    partition TEXT NOT NULL,
    project_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    PRIMARY KEY (partition, project_id, item_id),
    FOREIGN KEY (partition, project_id, item_id) REFERENCES portfolio_items(partition, project_id, id)
)"""
_V9_PROJECT_CHOICES = {
    "portfolio_home_revisions": f"""CREATE TABLE portfolio_home_revisions (
        partition TEXT PRIMARY KEY NOT NULL CHECK(partition IN ('production', 'sandbox')),
        revision INTEGER NOT NULL CHECK(typeof(revision) = 'integer' AND revision BETWEEN 1 AND {MAX_LINK_REVISION})
    )""",
    "portfolio_references": """CREATE TABLE portfolio_references (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 512),
        source_kind TEXT NOT NULL CHECK(source_kind IN ('link', 'github', 'pin')),
        source_value TEXT NOT NULL CHECK(length(source_value) > 0 AND (source_kind != 'link' OR length(source_value) <= 2048)),
        PRIMARY KEY (partition, project_id, id),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id)
    )""",
    "portfolio_project_choices": """CREATE TABLE portfolio_project_choices (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        shortlist_position INTEGER CHECK(
            shortlist_position IS NULL OR (typeof(shortlist_position) = 'integer' AND shortlist_position >= 0)
        ),
        start_here_id TEXT,
        waiting_reference_id TEXT,
        waiting_reason TEXT CHECK(waiting_reason IS NULL OR length(waiting_reason) BETWEEN 1 AND 200),
        PRIMARY KEY (partition, project_id),
        UNIQUE (partition, shortlist_position),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id),
        FOREIGN KEY (partition, project_id, start_here_id) REFERENCES portfolio_references(partition, project_id, id),
        FOREIGN KEY (partition, project_id, waiting_reference_id) REFERENCES portfolio_references(partition, project_id, id)
    )""",
}

_V10_REFERENCES = _V9_PROJECT_CHOICES["portfolio_references"].replace(
    "('link', 'github', 'pin')", "('link', 'github', 'pin', 'local_file')",
)

_V11_NOTION = {
    "portfolio_notion_sources": """CREATE TABLE portfolio_notion_sources (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        page_id TEXT NOT NULL CHECK(length(page_id) = 32 AND page_id NOT GLOB '*[^0-9a-f]*'),
        generation TEXT NOT NULL,
        refresh_id TEXT,
        title TEXT NOT NULL DEFAULT '',
        last_success_at TEXT,
        status TEXT NOT NULL CHECK(status IN ('ready', 'offline', 'denied', 'unconfigured', 'limited', 'error')),
        truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0, 1)),
        PRIMARY KEY (partition, project_id),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id) ON DELETE CASCADE
    )""",
    "portfolio_notion_notes": """CREATE TABLE portfolio_notion_notes (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        id TEXT NOT NULL CHECK(length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
        version TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending', 'kept', 'dismissed')),
        title TEXT,
        preview TEXT,
        CHECK((state = 'pending' AND title IS NOT NULL AND preview IS NOT NULL)
           OR (state != 'pending' AND title IS NULL AND preview IS NULL)),
        PRIMARY KEY (partition, project_id, id),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_notion_sources(partition, project_id) ON DELETE CASCADE
    )""",
}

_V12_DESK = {
    "portfolio_desks": f"""CREATE TABLE portfolio_desks (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0 CHECK(typeof(revision) = 'integer' AND revision BETWEEN 0 AND {MAX_LINK_REVISION}),
        PRIMARY KEY (partition, project_id),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id)
    )""",
    "portfolio_desk_items": """CREATE TABLE portfolio_desk_items (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        reference_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK(typeof(position) = 'integer' AND position >= 0),
        PRIMARY KEY (partition, project_id, reference_id),
        UNIQUE (partition, project_id, position),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_desks(partition, project_id),
        FOREIGN KEY (partition, project_id, reference_id) REFERENCES portfolio_references(partition, project_id, id)
    )""",
}

_REPOSITORY_LINK_SLUG = "CASE WHEN NOT r.links_blocked THEN COALESCE(r.canonical_slug, r.enrollment_slug) END"
_REPOSITORY_URL = f"'https://github.com/' || ({_REPOSITORY_LINK_SLUG})"
_REPOSITORY_FIELDS = f"""
    r.id, COALESCE(r.canonical_slug, r.enrollment_slug) AS full_name,
    {_REPOSITORY_URL} AS url, r.link_revision,
    r.status, r.reason_code, r.last_attempt_at, r.last_usable_at, r.last_complete_at, r.retry_at
"""

_PROVIDER_COOLDOWN = """
    SELECT MAX(retry_at) FROM (
        SELECT retry_at FROM portfolio_repositories WHERE partition = :scope AND reason_code = 'rate_limited'
        UNION ALL
        SELECT retry_at FROM portfolio_open_feeds WHERE partition = :scope AND reason_code = 'rate_limited'
    )
"""

_PIN_FIELDS = f"""
    p.id, p.project_id, p.item_id, CASE WHEN NOT r.links_blocked THEN i.title END AS anchor_title,
    p.text, p.status, p.created_at, p.updated_at, p.revision,
    {_REPOSITORY_LINK_SLUG} AS slug, i.kind AS source_kind, i.url AS cached_url
"""
_PIN_FROM = """
    FROM portfolio_pins p
    LEFT JOIN portfolio_items i ON (i.partition, i.project_id, i.id) = (p.partition, p.project_id, p.item_id)
    LEFT JOIN portfolio_repositories r
        ON (r.partition, r.project_id, r.id) = (i.partition, i.project_id, i.repository_id)
"""
_GITHUB_FIELDS = f"""
    i.kind AS item_kind, i.url AS cached_url, i.merged_at, i.closed_at, w.confirmed, w.updated_at AS open_updated_at,
    {_REPOSITORY_LINK_SLUG} AS slug, r.id AS repository_id,
    COALESCE(r.canonical_slug, r.enrollment_slug) AS full_name, r.link_revision
"""
_GITHUB_JOINS = """
    LEFT JOIN portfolio_repositories r
        ON (r.partition, r.project_id, r.id) = (i.partition, i.project_id, i.repository_id)
    LEFT JOIN portfolio_open_work w ON (w.partition, w.item_id) = (i.partition, i.id)
"""
_SAVED_SOURCES = """
    WITH saved AS (
        SELECT ref.source_value, COALESCE(MIN(d.reference_id), MIN(ref.id)) AS reference_id
        FROM portfolio_references ref LEFT JOIN portfolio_desk_items d
            ON (d.partition, d.project_id, d.reference_id) = (ref.partition, ref.project_id, ref.id)
        WHERE (ref.partition, ref.project_id, ref.source_kind) = (:scope, :project_id, :kind)
        GROUP BY ref.source_value
    )
"""
_REFERENCE_ROWS = f"""
    SELECT ref.*, i.created_at AS github_created, i.published_at AS github_published,
           p.created_at AS pin_created, p.updated_at AS pin_updated,
           p.id AS matched_pin, p.status AS pin_status, p.text AS pin_text, pin_repo.links_blocked AS pin_blocked,
           {_GITHUB_FIELDS}
    FROM portfolio_references ref
    LEFT JOIN portfolio_items i ON ref.source_kind = 'github'
        AND (i.partition, i.project_id, i.id) = (ref.partition, ref.project_id, ref.source_value)
    {_GITHUB_JOINS}
    LEFT JOIN portfolio_pins p ON ref.source_kind = 'pin'
        AND (p.partition, p.project_id, p.id) = (ref.partition, ref.project_id, ref.source_value)
    LEFT JOIN portfolio_items anchor
        ON (anchor.partition, anchor.project_id, anchor.id) = (p.partition, p.project_id, p.item_id)
    LEFT JOIN portfolio_repositories pin_repo
        ON (pin_repo.partition, pin_repo.project_id, pin_repo.id) = (anchor.partition, anchor.project_id, anchor.repository_id)
"""

_IS_PINNED = """EXISTS (
    SELECT 1 FROM portfolio_pins p
    WHERE (p.partition, p.project_id, p.item_id) = (i.partition, i.project_id, i.id)
)"""
_ITEM_FIELDS = """
    i.id, i.repository_id, i.kind, i.title,
    CASE WHEN NOT r.links_blocked THEN i.url END AS url,
    i.created_at, i.published_at, i.merged_at, i.closed_at, i.prerelease,
    EXISTS (
        SELECT 1 FROM portfolio_acknowledgements a
        WHERE (a.partition, a.project_id, a.item_id) = (i.partition, i.project_id, i.id)
    ) AS acknowledged
"""
_OPEN_FIELDS = f"""
    w.item_id AS id, w.repository_id, w.kind, w.number, i.title,
           {_REPOSITORY_LINK_SLUG} AS slug,
           w.updated_at, w.draft, w.confirmed
"""
_OPEN_ANCHOR_JOIN = """
    JOIN portfolio_items i ON (i.partition, i.id) = (w.partition, w.item_id)
"""
_ANCHOR_URL_CONFLICT = """
    SELECT 1 FROM portfolio_items
    WHERE (partition, repository_id, kind, url) = (:scope, :repository_id, :kind, :url)
      AND source_id != :source_id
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
_VISIBLE_EVENTS = """
    WITH repositories AS (
        SELECT r.partition, r.project_id, r.id
        FROM portfolio_projects p
        JOIN portfolio_repositories r ON r.partition = p.partition AND r.project_id = p.id
        WHERE p.partition = :scope AND (:include_inactive OR p.tracked)
          AND (:project_id IS NULL OR p.id = :project_id)
    ),
    events AS (
        SELECT i.partition, i.id, i.published_at AS event_at, 'published' AS event FROM repositories r
        CROSS JOIN portfolio_items i ON (i.partition, i.project_id, i.repository_id) = (r.partition, r.project_id, r.id)
        WHERE i.kind = 'release' AND i.published_at BETWEEN :start AND :end
        UNION ALL
        SELECT i.partition, i.id, i.created_at, 'created' FROM repositories r
        CROSS JOIN portfolio_items i ON (i.partition, i.project_id, i.repository_id) = (r.partition, r.project_id, r.id)
        WHERE i.kind = 'pull_request' AND i.created_at BETWEEN :start AND :end
        UNION ALL
        SELECT i.partition, i.id, COALESCE(i.merged_at, i.closed_at),
               CASE WHEN i.merged_at IS NULL THEN 'closed' ELSE 'merged' END FROM repositories r
        CROSS JOIN portfolio_items i ON (i.partition, i.project_id, i.repository_id) = (r.partition, r.project_id, r.id)
        WHERE i.kind = 'pull_request' AND COALESCE(i.merged_at, i.closed_at) BETWEEN :start AND :end
    )
"""
_VISIBLE_ITEMS = _VISIBLE_EVENTS + f""",
    visible AS (
        SELECT partition, id, MAX(event_at) AS latest_at FROM events GROUP BY partition, id
    )
    SELECT i.project_id, {_ITEM_FIELDS},
           CASE WHEN i.routine = 1 AND {_IS_PINNED} THEN 0 ELSE i.routine END AS routine
    FROM visible v JOIN portfolio_items i ON (i.partition, i.id) = (v.partition, v.id)
    JOIN portfolio_repositories r ON (r.partition, r.id) = (i.partition, i.repository_id)
    ORDER BY v.latest_at DESC, i.id
"""


class PortfolioStoreError(RuntimeError):
    """Base class for Portfolio persistence failures."""


class PortfolioConflictError(PortfolioStoreError):
    """The requested change conflicts with a saved Portfolio record."""


class RepositoryOwnedError(PortfolioConflictError):
    def __init__(self, owner_id: str, archived: bool) -> None:
        self.owner_id = owner_id
        self.archived = archived
        super().__init__("Repository already belongs to a project.")


class PortfolioProjectNotFoundError(PortfolioStoreError):
    """The requested project is absent from this scope."""


class PortfolioRepositoryNotFoundError(PortfolioStoreError):
    """The requested repository is absent or untracked in this scope."""


class PortfolioPinNotFoundError(PortfolioStoreError):
    """The requested pin or anchor is absent from the applicable scope."""


class PortfolioReferenceNotFoundError(PortfolioStoreError):
    pass


class PortfolioPinCursorError(PortfolioStoreError):
    """The pin page cursor is malformed."""


class PortfolioWorkCursorError(PortfolioStoreError):
    """The cached work cursor is malformed."""


class PortfolioAcknowledgementError(PortfolioStoreError):
    """The batch includes an item that the project cannot acknowledge."""


@dataclass(frozen=True)
class IssueTarget:
    repository_id: str
    github_id: int | None
    slug: str
    link_revision: int
    number: int
    identity: GitHubItemIdentity
    title: str
    retry_at: datetime | None
    generation: int = 0


@dataclass(frozen=True)
class RefreshTarget:
    repository: PortfolioRepository
    github_id: int | None
    generation: int = 0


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
    open_feeds: tuple[OpenFeedObservation, ...] = ()


@dataclass(frozen=True)
class OpenFeedObservation:
    kind: GitHubOpenKind
    attempted_at: datetime
    observed_at: datetime
    status: Literal["complete", "partial", "failed"]
    reason_code: str
    retry_at: datetime | None
    items: tuple[GitHubOpenItem, ...] = ()


def _timestamp(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat() if value is not None else None


def _pin_digest(pin_id: str, project_id: str, item_id: str | None, text: str, status: PinStatus = "note") -> bytes:
    payload = [pin_id, project_id, item_id, text]
    # Older receipts hash these four fields for the default note status.
    if status != "note":
        payload.append(status)
    return sha256(json.dumps(payload).encode("ascii")).digest()


def _pin(values: dict) -> PortfolioPin:
    slug, kind, url = (values.pop(key) for key in ("slug", "source_kind", "cached_url"))
    values["source_url"] = url if is_github_item_url(url, slug, kind) else None
    return PortfolioPin.model_validate(values)


def _open_item(row: sqlite3.Row) -> OpenWorkItem:
    values = dict(row)
    slug = values.pop("slug")
    segment = "pull" if row["kind"] == "pull_request" else "issues"
    return OpenWorkItem(
        **values, url=f"https://github.com/{slug}/{segment}/{row['number']}" if is_github_repository_slug(slug) else None,
    )


def _work_cursor(cursor: str | None) -> tuple[str, str] | None:
    if cursor is None:
        return None
    try:
        timestamp, item_id = b64decode(cursor, altchars=b"-_", validate=True).decode("utf-8").split("\n", 1)
        parsed = datetime.fromisoformat(timestamp)
        if not item_id or parsed.utcoffset() != timedelta(0) or parsed.isoformat() != timestamp:
            raise ValueError
        return timestamp, item_id
    except ValueError:
        raise PortfolioWorkCursorError("Invalid Portfolio work cursor.") from None


def _next_work_cursor(rows: list[sqlite3.Row], limit: int, timestamp_column: str) -> str | None:
    if len(rows) <= limit:
        return None
    last = rows[limit - 1]
    return urlsafe_b64encode(f"{last[timestamp_column]}\n{last['id']}".encode("utf-8")).decode("ascii")


def _github_search_text(title: str, url: str, slug: str | None, kind: str) -> str:
    if not is_github_item_url(url, slug, kind):
        return ""
    if kind == "release":
        return f"{slug} release {title}".casefold()
    number = "#" + url.rsplit("/", 1)[1]
    label = "issue" if kind == "issue" else f"PR {number} pull request"
    return f"{slug}{number} {label} {number} {title}".casefold()


class PortfolioStore:
    """Owns an idle SQLite connection opened with check_same_thread=False."""

    def __init__(self, connection: sqlite3.Connection) -> None:
        self._lock = threading.Lock()
        self.workspace_host = False
        self.recovery = None
        self.document_bridge = None
        self._connection: sqlite3.Connection | None = connection
        try:
            connection.row_factory = sqlite3.Row
            connection.create_function("github_search_text", 4, _github_search_text, deterministic=True)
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
                if version in (None, 1, 2, 3):
                    conn.execute(f"ALTER TABLE portfolio_repositories ADD COLUMN {_LINK_BLOCK_COLUMN}")
                    conn.execute("UPDATE portfolio_repositories SET links_blocked = 1 WHERE reason_code = 'identity_conflict'")
                if version in (None, 1, 2, 3, 4):
                    self._migrate_open_work(conn)
                if version is None or version < 6:
                    conn.execute(f"ALTER TABLE portfolio_projects ADD COLUMN {_V6_FOCUS_COLUMN}")
                    conn.execute(f"ALTER TABLE portfolio_repositories ADD COLUMN {_V6_LINK_REVISION_COLUMN}")
                if version is None or version < 7:
                    conn.execute(f"ALTER TABLE portfolio_pins ADD COLUMN {_V7_PIN_STATUS_COLUMN}")
                    conn.execute(_V7_NEXT_UP_INDEX)
                if version is None or version < 8:
                    conn.execute(_V8_ACKNOWLEDGEMENTS)
                if version is None or version < 9:
                    for name, statement in _V9_PROJECT_CHOICES.items():
                        conn.execute(_V10_REFERENCES if name == "portfolio_references" else statement)
                if version == 9:
                    self._migrate_attachment_references(conn)
                if version is None or version < 11:
                    for statement in _V11_NOTION.values():
                        conn.execute(statement)
                if version is None or version < 12:
                    for statement in _V12_DESK.values():
                        conn.execute(statement)
                    self._seed_desks(conn)
                if version is None or version < 13:
                    self._retire_completed_placements(conn)
                # Undo belongs to this running session and never enters a profile backup.
                conn.execute("""CREATE TEMP TABLE portfolio_pin_undo (
                    partition TEXT, pin_id TEXT, pin_revision INTEGER, desk_revision INTEGER, revision INTEGER,
                    status TEXT, reference_id TEXT, position INTEGER, was_start INTEGER, was_waiting INTEGER,
                    PRIMARY KEY (partition, pin_id)
                )""")
                if version not in (_SCHEMA_VERSION, 14):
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
            version=14,
            legacy_versions=frozenset(range(1, 14)),
            tables=_TABLE_NAMES,
            optional_tables={
                "portfolio_pin_receipts": (),
                **{name: () for name, sql in _V5_OPEN_SCHEMA.items() if sql.startswith("CREATE TABLE")},
                "portfolio_acknowledgements": (),
                **dict.fromkeys(_V9_PROJECT_CHOICES, ()),
                **dict.fromkeys(_V11_NOTION, ()),
                **dict.fromkeys(_V12_DESK, ()),
            },
            error_type=PortfolioStoreError,
        )
        try:
            workspace = validate_workspace(connection)
            if version == 14 and not workspace:
                raise PortfolioStoreError("Converted workspace is missing.")
            if workspace is not None and version not in (_SCHEMA_VERSION, 14):
                raise PortfolioStoreError("Workspace requires a current Portfolio schema.")
        except RuntimeError as exc:
            raise PortfolioStoreError(str(exc)) from exc
        expected_schema = dict(_OWNED_SCHEMA)
        if version is not None and version >= 3:
            expected_schema["portfolio_pin_receipts"] = _PIN_RECEIPT_SCHEMA
        if version is not None and version >= 5:
            expected_schema.update(_V5_OPEN_SCHEMA)
            expected_schema["portfolio_items"] = _V5_ITEMS
        # SQLite inserts added columns after the original columns and before table constraints.
        if version is not None and version >= 6:
            expected_schema["portfolio_projects"] = expected_schema["portfolio_projects"].replace(
                "        PRIMARY KEY", f"        {_V6_FOCUS_COLUMN}, PRIMARY KEY", 1,
            )
        if version is not None and version >= 7:
            expected_schema["portfolio_pins"] = expected_schema["portfolio_pins"].replace(
                "        PRIMARY KEY", f"        {_V7_PIN_STATUS_COLUMN}, PRIMARY KEY", 1,
            )
            expected_schema["idx_portfolio_pins_next_up"] = _V7_NEXT_UP_INDEX
        if version is not None and version >= 8:
            expected_schema["portfolio_acknowledgements"] = _V8_ACKNOWLEDGEMENTS
        if version is not None and version >= 9:
            expected_schema.update(_V9_PROJECT_CHOICES)
        if version is not None and version >= 10:
            expected_schema["portfolio_references"] = _V10_REFERENCES
        if version is not None and version >= 11:
            expected_schema.update(_V11_NOTION)
        if version is not None and version >= 12:
            expected_schema.update(_V12_DESK)
        if version is not None and version >= 2:
            for table, (column, before) in _REFRESH_COLUMNS.items():
                if version >= 5 and table == "portfolio_items":
                    continue
                if version >= 4 and table == "portfolio_repositories":
                    column = f"{column}, {_LINK_BLOCK_COLUMN}"
                    if version >= 6:
                        column = f"{column}, {_V6_LINK_REVISION_COLUMN}"
                expected_schema[table] = expected_schema[table].replace(f"        {before}", f"        {column}, {before}", 1)
        owned_names = (
            *_OWNED_SCHEMA, "portfolio_pin_receipts", *_V5_OPEN_SCHEMA,
            "idx_portfolio_pins_next_up", "portfolio_acknowledgements", *_V9_PROJECT_CHOICES, *_V11_NOTION, *_V12_DESK,
        )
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
        for name, expected in expected_schema.items():
            if objects[name].split() != expected.split():
                raise PortfolioStoreError(f"Unsupported portfolio persistence schema: invalid definition for {name!r}.")
        return version

    @staticmethod
    def _migrate_attachment_references(conn: sqlite3.Connection) -> None:
        conn.execute("ALTER TABLE portfolio_project_choices RENAME TO old_portfolio_project_choices")
        conn.execute("ALTER TABLE portfolio_references RENAME TO old_portfolio_references")
        conn.execute(_V10_REFERENCES)
        conn.execute(_V9_PROJECT_CHOICES["portfolio_project_choices"])
        conn.execute("INSERT INTO portfolio_references SELECT * FROM old_portfolio_references")
        conn.execute("INSERT INTO portfolio_project_choices SELECT * FROM old_portfolio_project_choices")
        conn.execute("DROP TABLE old_portfolio_project_choices")
        conn.execute("DROP TABLE old_portfolio_references")

    @staticmethod
    def _migrate_open_work(conn: sqlite3.Connection) -> None:
        # Rename both sides of the pin FK before copying either table.
        conn.execute("ALTER TABLE portfolio_pins RENAME TO old_portfolio_pins")
        conn.execute("ALTER TABLE portfolio_items RENAME TO old_portfolio_items")
        conn.execute(_V5_ITEMS)
        conn.execute(_SCHEMA["portfolio_pins"])
        columns = (
            "rowid, partition, id, project_id, repository_id, kind, source_id, title, url, "
            "created_at, published_at, merged_at, closed_at, prerelease"
        )
        conn.execute(f"INSERT INTO portfolio_items({columns}) SELECT {columns} FROM old_portfolio_items")
        columns = "rowid, partition, id, project_id, item_id, text, created_at, updated_at, revision"
        conn.execute(f"INSERT INTO portfolio_pins({columns}) SELECT {columns} FROM old_portfolio_pins")
        conn.execute("DROP TABLE old_portfolio_pins")
        conn.execute("DROP TABLE old_portfolio_items")
        for name, sql in _SCHEMA.items():
            if name.startswith("idx_"):
                conn.execute(sql)
        for sql in _V5_OPEN_SCHEMA.values():
            conn.execute(sql)
        for table in ("portfolio_repositories", "portfolio_items", "portfolio_pins",
                      "portfolio_open_work", "portfolio_open_feeds"):
            if conn.execute(f"PRAGMA foreign_key_check({table})").fetchone() is not None:
                raise PortfolioStoreError("Portfolio migration found invalid ownership.")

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

    @contextmanager
    def project_transaction(
        self, scope: PortfolioScope, project_id: str, *, write: bool = False,
    ) -> Iterator[sqlite3.Connection]:
        with self._transaction(write=write) as conn:
            self._require_project(conn, scope, project_id, tracked=True)
            yield conn

    @staticmethod
    def insert_project_link(
        conn: sqlite3.Connection, scope: PortfolioScope, project_id: str, title: str, locator: str,
    ) -> None:
        conn.execute(
            "INSERT INTO portfolio_references VALUES (?, ?, ?, ?, 'link', ?)",
            (scope, project_id, str(uuid4()), title[:512], locator),
        )
        PortfolioStore._advance_home_revision(conn, scope)

    @staticmethod
    def pending_notion_notes(
        conn: sqlite3.Connection, keys: tuple[PortfolioScope, str], note_id: str | None = None,
    ) -> sqlite3.Cursor:
        # Refresh binds versions to the current generation. Disconnect cascades the mapping's notes.
        return conn.execute(
            """SELECT n.id, n.title, n.preview, n.version, s.title AS notebook
               FROM portfolio_notion_notes n JOIN portfolio_notion_sources s USING (partition, project_id)
               WHERE (n.partition, n.project_id) = (?, ?) AND n.state = 'pending'
                 AND s.status NOT IN ('denied', 'unconfigured') AND s.generation != ''"""
            + (" AND n.id = ?" if note_id else "") + " ORDER BY n.rowid",
            (*keys, note_id) if note_id else keys,
        )

    def deny_notion_access(self, scope: PortfolioScope, project_id: str, generation: str) -> None:
        """Purge the affected mapping even if untracked while Notion was responding."""
        with self._transaction(write=True) as conn:
            changed = conn.execute(
                """UPDATE portfolio_notion_sources SET status = 'denied', refresh_id = NULL,
                       title = '', truncated = 0 WHERE (partition, project_id, generation) = (?, ?, ?)""",
                (scope, project_id, generation),
            )
            if not changed.rowcount:
                raise PortfolioConflictError("Notion source changed.")
            conn.execute(
                "DELETE FROM portfolio_notion_notes WHERE (partition, project_id) = (?, ?) AND state = 'pending'",
                (scope, project_id),
            )

    def clear_notion_credentials_cache(self) -> None:
        """Apply credential removal to every production project, including inactive ones."""
        with self._transaction(write=True) as conn:
            conn.execute("DELETE FROM portfolio_notion_notes WHERE partition = 'production' AND state = 'pending'")
            conn.execute(
                """UPDATE portfolio_notion_sources SET title = '', truncated = 0, refresh_id = NULL,
                       status = 'unconfigured' WHERE partition = 'production'""",
            )

    def close(self) -> None:
        with self._lock:
            if self._connection is not None:
                self._connection.close()
                self._connection = None

    @staticmethod
    def _home_revision(conn: sqlite3.Connection, scope: PortfolioScope) -> int:
        row = conn.execute("SELECT revision FROM portfolio_home_revisions WHERE partition = ?", (scope,)).fetchone()
        return row["revision"] if row else 0

    @staticmethod
    def _advance_home_revision(conn: sqlite3.Connection, scope: PortfolioScope) -> int:
        return conn.execute(
            """INSERT INTO portfolio_home_revisions(partition, revision) VALUES (?, 1)
                ON CONFLICT(partition) DO UPDATE SET revision = revision + 1 RETURNING revision""",
            (scope,),
        ).fetchone()["revision"]

    def _check_home_revision(self, conn: sqlite3.Connection, scope: PortfolioScope, revision: int) -> None:
        if self._home_revision(conn, scope) != revision:
            raise PortfolioConflictError("Projects changed. Reload projects before saving.")

    @staticmethod
    def _github_context(row: sqlite3.Row) -> dict:
        kind, url, slug = row["item_kind"], row["cached_url"], row["slug"]
        available = is_github_item_url(url, slug, kind)
        repository = None
        if row["repository_id"] and is_github_repository_slug(row["full_name"]):
            repository = ReferenceRepository(
                id=row["repository_id"], full_name=row["full_name"],
                link=RepositoryLink(url=f"https://github.com/{slug}" if available else None,
                                    revision=row["link_revision"]),
            )
        if not available:
            return dict(available=False, repository=repository)
        closed = datetime.fromisoformat(row["closed_at"]) if row["closed_at"] else None
        updated = datetime.fromisoformat(row["open_updated_at"]) if row["open_updated_at"] else None
        if kind == "release":
            state = "published"
        elif row["merged_at"]:
            state = "merged"
        elif closed and (not updated or closed > updated):
            state = "closed"
        elif row["confirmed"] and updated and (not closed or updated > closed):
            state = "open"
        else:
            state = None
        number = None if kind == "release" else int(url.rsplit("/", 1)[1])
        return dict(available=True, repository=repository, url=url, item_kind=kind, state=state,
                    number=number if number is not None and number <= (1 << 53) - 1 else None)

    @classmethod
    def linked_titles(cls, conn: sqlite3.Connection, scope: PortfolioScope, project: str) -> dict[str, str]:
        targets = """
            WITH targets(kind,target) AS (
                SELECT l.kind,l.target FROM workspace_links l JOIN workspace_thoughts t
                ON (t.partition,t.id)=(l.partition,l.thought_id)
                WHERE (t.partition,t.project_id)=(?,?)
                UNION
                SELECT j.value->>'kind',j.value->>'target'
                FROM workspace_drafts d, json_each(d.payload,'$.links') j
                WHERE d.partition=? AND d.payload->>'project_id'=?
            )
        """
        args = (scope, project) * 3
        titles = {}
        for row in conn.execute(f"""{targets} {_REFERENCE_ROWS}
                WHERE (ref.partition,ref.project_id)=(?,?) AND ref.source_kind!='pin'
                AND ref.id IN (SELECT target FROM targets WHERE kind='reference')""", args):
            ref = cls._reference(row)
            if ref.available:
                titles["reference:" + ref.id] = ref.title
        for row in conn.execute(f"""{targets} SELECT i.id,i.title,{_GITHUB_FIELDS}
                FROM portfolio_items i {_GITHUB_JOINS}
                WHERE (i.partition,i.project_id)=(?,?)
                AND i.id IN (SELECT target FROM targets WHERE kind='item')""", args):
            context = cls._github_context(row)
            if context["available"]:
                number = context.get("number")
                prefix = f"{row['full_name']} #{number} " if number else ""
                titles["item:" + row["id"]] = prefix + row["title"]
        return titles

    @classmethod
    def _github_source_title(cls, conn: sqlite3.Connection, scope: PortfolioScope, project_id: str, item_id: str) -> str:
        item = conn.execute(
            f"""SELECT i.title, {_GITHUB_FIELDS} FROM portfolio_items i {_GITHUB_JOINS}
                WHERE (i.partition, i.project_id, i.id) = (?, ?, ?)""", (scope, project_id, item_id),
        ).fetchone()
        if item is None:
            raise PortfolioReferenceNotFoundError("GitHub item was not found for this project.")
        if not cls._github_context(item)["available"]:
            raise PortfolioConflictError("GitHub link is unresolved.")
        return item["title"]

    @staticmethod
    def _reference(row: sqlite3.Row, *, home: bool = False) -> ProjectReference:
        value = row["source_value"]
        url = None
        if row["source_kind"] == "link":
            source = LinkSource(kind="link", locator=value)
            url, available = source.url, True
        elif row["source_kind"] == "github":
            context = PortfolioStore._github_context(row)
            return ProjectReference(
                id=row["id"], project_id=row["project_id"], source=GitHubSource(kind="github", item_id=value),
                title=row["title"] if context["available"] else "Unavailable reference", **context,
            )
        elif row["source_kind"] == "local_file":
            source = LocalFileSource.model_validate_json(value)
            available = True
        else:
            source = PinSource(kind="pin", pin_id=value)
            available = row["matched_pin"] is not None
        title = row["title"]
        if isinstance(source, PinSource):
            if not available:
                title = "Unavailable reference"
            elif home or row["pin_blocked"]:
                title = row["pin_text"][:512]
        return ProjectReference(id=row["id"], project_id=row["project_id"], title=title,
                                source=source, available=available, url=url, pin_completed=row["pin_status"] == "done")

    @staticmethod
    def _create_pin_reference(conn: sqlite3.Connection, pin: sqlite3.Row, *, seed: bool = False) -> str:
        if seed:
            # Rehearsal and the actual upgrade must produce the same missing Desk alias.
            identity = json.dumps([pin["partition"], pin["project_id"], pin["id"]])
            reference_id = str(uuid5(NAMESPACE_URL, "apex:desk:pin:" + identity))
        else:
            reference_id = str(uuid4())
        title = (pin["anchor_title"] or pin["text"])[:512]
        conn.execute(
            "INSERT INTO portfolio_references VALUES (?, ?, ?, ?, 'pin', ?)",
            (pin["partition"], pin["project_id"], reference_id, title, pin["id"]),
        )
        return reference_id

    @classmethod
    def _seed_desks(cls, conn: sqlite3.Connection) -> None:
        conn.execute("INSERT INTO portfolio_desks(partition, project_id) SELECT partition, id FROM portfolio_projects")
        # Older profiles can have several saved references to a single pin.
        # Prefer the assigned one, then a stable saved ID, before creating one.
        pins = {}
        saved = {}
        for scope, project, ref, pin in conn.execute(
            """SELECT partition, project_id, id, source_value FROM portfolio_references
               WHERE source_kind = 'pin' ORDER BY id"""
        ):
            pins[scope, project, ref] = pin
            saved.setdefault((scope, project, pin), ref)

        placements = defaultdict(dict)
        assigned = {}
        for scope, project, start, waiting in conn.execute(
            "SELECT partition, project_id, start_here_id, waiting_reference_id FROM portfolio_project_choices"
        ):
            for ref in (start, waiting):
                if ref is None:
                    continue
                pin = pins.get((scope, project, ref))
                if pin is not None:
                    canonical = assigned.setdefault((scope, project, pin), ref)
                    if canonical != ref:
                        conn.execute(
                            """UPDATE portfolio_project_choices SET waiting_reference_id = ?
                               WHERE (partition, project_id) = (?, ?)""", (canonical, scope, project),
                        )
                        continue
                placements[scope, project][ref] = None

        for pin in conn.execute(
            f"""SELECT p.partition, {_PIN_FIELDS} {_PIN_FROM} WHERE p.status = 'next_up'
                ORDER BY p.partition, p.project_id, p.updated_at DESC, p.id DESC"""
        ):
            keys = pin["partition"], pin["project_id"]
            identity = (*keys, pin["id"])
            ref = assigned.get(identity) or saved.get(identity) or cls._create_pin_reference(conn, pin, seed=True)
            placements[keys][ref] = None
        conn.executemany(
            "INSERT INTO portfolio_desk_items VALUES (?, ?, ?, ?)",
            ((*keys, ref, i) for keys, refs in placements.items() for i, ref in enumerate(refs)),
        )

    @staticmethod
    def _completed_references(conn: sqlite3.Connection, keys: tuple[str, str]) -> set[str]:
        return {row[0] for row in conn.execute(
            """SELECT r.id FROM portfolio_references r JOIN portfolio_pins p
               ON (p.partition, p.project_id, p.id) = (r.partition, r.project_id, r.source_value)
               WHERE (r.partition, r.project_id) = (?, ?) AND r.source_kind = 'pin' AND p.status = 'done'""", keys,
        )}

    @classmethod
    def _retire_completed_placements(cls, conn: sqlite3.Connection) -> None:
        # Run after legacy seeding. Existing v12 Desks, including empty ones, never reseed.
        projects = conn.execute(
            """SELECT DISTINCT partition, project_id FROM portfolio_pins WHERE status = 'done'"""
        ).fetchall()
        for project in projects:
            keys = tuple(project)
            completed = cls._completed_references(conn, keys)
            if not completed:
                continue
            current = cls._desk_choices(conn, keys)
            start = current["start_here_id"] in completed
            waiting = current["waiting_reference_id"] in completed
            if start or waiting:
                cls._clear_pin_roles(conn, keys, start, waiting)
            removed = conn.executemany(
                "DELETE FROM portfolio_desk_items WHERE (partition, project_id, reference_id) = (?, ?, ?)",
                ((*keys, ref) for ref in completed),
            )
            if removed.rowcount:
                cls._advance_desk(conn, keys)

    @classmethod
    def _clear_pin_roles(cls, conn: sqlite3.Connection, keys: tuple[str, str], start: bool, waiting: bool) -> None:
        conn.execute(
            """UPDATE portfolio_project_choices SET start_here_id = CASE WHEN NOT ? THEN start_here_id END,
                   waiting_reference_id = CASE WHEN NOT ? THEN waiting_reference_id END
               WHERE (partition, project_id) = (?, ?)""", (start, waiting, *keys),
        )
        cls._advance_home_revision(conn, keys[0])

    @staticmethod
    def _desk_choices(conn: sqlite3.Connection, keys: tuple[str, str]) -> sqlite3.Row:
        row = conn.execute(
            """SELECT d.revision, c.start_here_id, c.waiting_reference_id, c.waiting_reason
               FROM portfolio_desks d LEFT JOIN portfolio_project_choices c USING (partition, project_id)
               WHERE (d.partition, d.project_id) = (?, ?)""", keys,
        ).fetchone()
        if row is None:
            raise PortfolioStoreError("Missing project Desk.")
        return row

    def _desk_snapshot(
        self, conn: sqlite3.Connection, scope: PortfolioScope, project_id: str,
        *, project_reference: Callable[[sqlite3.Row], dict] | None = None,
    ) -> dict:
        keys = scope, project_id
        row = self._desk_choices(conn, keys)
        rows = conn.execute(
            f"""{_REFERENCE_ROWS} JOIN portfolio_desk_items d
                ON (d.partition, d.project_id, d.reference_id) = (ref.partition, ref.project_id, ref.id)
                WHERE (d.partition, d.project_id) = (?, ?) ORDER BY d.position""", keys,
        )
        project = project_reference or self._reference
        items = [project(row_item) for row_item in rows]
        waiting = None
        if row["waiting_reference_id"] or row["waiting_reason"]:
            waiting = WaitingChoice(reference_id=row["waiting_reference_id"], reason=row["waiting_reason"])
        return {
            "revision": self._home_revision(conn, scope), "desk_revision": row["revision"],
            "items": items, "start_here_id": row["start_here_id"], "waiting": waiting,
        }

    def project_desk(self, scope: PortfolioScope, project_id: str) -> dict:
        with self.project_transaction(scope, project_id) as conn:
            return self._desk_snapshot(conn, scope, project_id)

    @staticmethod
    def _advance_desk(conn: sqlite3.Connection, keys: tuple[str, str]) -> None:
        conn.execute("UPDATE portfolio_desks SET revision = revision + 1 WHERE (partition, project_id) = (?, ?)", keys)

    @classmethod
    def _reveal_reference(cls, conn: sqlite3.Connection, keys: tuple[str, str], reference_id: str) -> str:
        cls._require_reference(conn, keys, reference_id)
        if reference_id in cls._completed_references(conn, keys):
            raise PortfolioConflictError("Reopen the pin before placing it.")
        existing = conn.execute(
            """SELECT d.reference_id FROM portfolio_desk_items d
               JOIN portfolio_references placed ON (placed.partition, placed.project_id, placed.id)
                   = (d.partition, d.project_id, d.reference_id)
               JOIN portfolio_references chosen ON (chosen.partition, chosen.project_id) = (d.partition, d.project_id)
               WHERE (d.partition, d.project_id, chosen.id) = (?, ?, ?)
                 AND (placed.id = chosen.id OR (chosen.source_kind = 'pin' AND placed.source_kind = 'pin'
                      AND chosen.source_value = placed.source_value))""", (*keys, reference_id),
        ).fetchone()
        if existing:
            return existing[0]
        conn.execute(
            """INSERT INTO portfolio_desk_items
               SELECT ?, ?, ?, COALESCE(MAX(position) + 1, 0) FROM portfolio_desk_items
               WHERE (partition, project_id) = (?, ?)""", (*keys, reference_id, *keys),
        )
        cls._advance_desk(conn, keys)
        return reference_id

    def _desk_write_state(
        self, conn: sqlite3.Connection, keys: tuple[PortfolioScope, str], revision: int, desk_revision: int,
    ) -> tuple[sqlite3.Row, dict[str, tuple[str, str]], list[str]]:
        self._check_home_revision(conn, keys[0], revision)
        current = self._desk_choices(conn, keys)
        if current["revision"] != desk_revision:
            raise PortfolioConflictError("Desk changed. Reload the project before saving.")
        refs = {}
        placed = []
        for row in conn.execute(
            """SELECT ref.id, ref.source_kind, d.position,
                      CASE WHEN ref.source_kind IN ('pin', 'github') THEN ref.source_value END AS source_value
               FROM portfolio_references ref
               LEFT JOIN portfolio_desk_items d
                   ON (d.partition, d.project_id, d.reference_id) = (ref.partition, ref.project_id, ref.id)
               WHERE (ref.partition, ref.project_id) = (?, ?) ORDER BY ref.id""", keys,
        ):
            ref = row["id"]
            refs[ref] = (row["source_kind"], row["source_value"]) if row["source_value"] else ("reference", ref)
            if row["position"] is not None:
                placed.append((row["position"], ref))
        return current, refs, [ref for _, ref in sorted(placed)]

    def _resolve_desk_sources(
        self, conn: sqlite3.Connection, keys: tuple[PortfolioScope, str], refs: dict[str, tuple[str, str]],
        placed: list[str], sources: list[DeskPlacementSource],
    ) -> tuple[list[str], bool]:
        # refs is ordered by ID, matching the Library's tie-break for saved aliases.
        saved = {}
        for ref, identity in refs.items():
            saved.setdefault(identity, ref)
        active = {}
        placed_ids = set(placed)
        for ref in sorted(placed_ids):
            active.setdefault(refs[ref], ref)
        selected = {}
        for source in sources:
            explicit = None
            if source.kind == "reference":
                explicit = source.id
                if explicit not in refs:
                    raise PortfolioReferenceNotFoundError("Project reference was not found.")
                identity = refs[explicit]
            else:
                identity = source.kind, source.id
            if identity in selected:
                raise PortfolioConflictError("An object can only appear once on the Desk.")
            # Legacy layouts may contain two distinct cards for one GitHub item.
            selected[identity] = explicit if explicit in placed_ids else active.get(identity) or explicit or saved.get(identity)

        pins = [value for kind, value in selected if kind == "pin"]
        github_ids = [value for kind, value in selected if kind == "github"]
        pin_rows = {}
        titles = {}
        if pins:
            placeholders = ", ".join("?" for _ in pins)
            pin_rows = {row["id"]: row for row in conn.execute(
                f"""SELECT p.partition, {_PIN_FIELDS} {_PIN_FROM}
                    WHERE (p.partition, p.project_id) = (?, ?) AND p.id IN ({placeholders})""",
                (*keys, *pins),
            )}
            if len(pin_rows) != len(pins):
                raise PortfolioReferenceNotFoundError("Pin was not found for this project.")
        if github_ids:
            placeholders = ", ".join("?" for _ in github_ids)
            for row in conn.execute(
                f"""SELECT i.id, i.title, {_GITHUB_FIELDS} FROM portfolio_items i {_GITHUB_JOINS}
                    WHERE (i.partition, i.project_id) = (?, ?) AND i.id IN ({placeholders})""",
                (*keys, *github_ids),
            ):
                if not self._github_context(row)["available"]:
                    raise PortfolioConflictError("GitHub link is unresolved.")
                titles[row["id"]] = row["title"]
            if len(titles) != len(github_ids):
                raise PortfolioReferenceNotFoundError("GitHub item was not found for this project.")

        resolved = []
        created = False
        for (kind, value), ref in selected.items():
            if ref is None:
                if kind == "pin":
                    ref = self._create_pin_reference(conn, pin_rows[value])
                else:
                    ref = str(uuid4())
                    conn.execute(
                        "INSERT INTO portfolio_references VALUES (?, ?, ?, ?, 'github', ?)",
                        (*keys, ref, titles[value], value),
                    )
                created = True
            resolved.append(ref)
        return resolved, created

    def place_project_desk(
        self, scope: PortfolioScope, project_id: str, payload: ProjectDeskPlacementRequest, visit=None,
    ) -> dict:
        keys = scope, project_id
        with self.project_transaction(*keys, write=True) as conn:
            current, refs, ordered = self._desk_write_state(conn, keys, payload.revision, payload.desk_revision)
            before = payload.before_reference_id
            if before is not None and before not in ordered:
                raise PortfolioReferenceNotFoundError("Insertion target was not found on the Desk.")
            index = len(ordered) if before is None else ordered.index(before)
            resolved, created = self._resolve_desk_sources(conn, keys, refs, ordered, payload.sources)
            placed = set(ordered)
            additions = [ref for ref in resolved if ref not in placed]
            start = resolved[0] if payload.role == "start_here" else current["start_here_id"]
            waiting = resolved[0] if payload.role == "waiting" else current["waiting_reference_id"]
            if not additions and (start, waiting) == (current["start_here_id"], current["waiting_reference_id"]):
                return self._desk_snapshot(conn, *keys)
            for ref in additions:
                reference_event(conn, keys, visit, "place", ref, datetime.now(UTC).isoformat())
            ordered[index:index] = additions
            return self._commit_desk(conn, keys, current, ordered, start, waiting, created)

    def update_project_desk(
        self, scope: PortfolioScope, project_id: str, *, revision: int, desk_revision: int,
        items: list[str], start_here_id: str | None, waiting_id: str | None, pin_id: str | None = None,
        github_item_id: str | None = None, visit=None,
    ) -> dict:
        keys = scope, project_id
        with self.project_transaction(*keys, write=True) as conn:
            current, refs, placed = self._desk_write_state(conn, keys, revision, desk_revision)
            if pin_id is not None and github_item_id is not None:
                raise PortfolioConflictError("Choose one source to place.")
            if set(items) - refs.keys():
                raise PortfolioReferenceNotFoundError("Project reference was not found.")
            placed_pins = [refs[ref] for ref in items if refs[ref][0] == "pin"]
            if len(set(items)) != len(items) or len(set(placed_pins)) != len(placed_pins):
                raise PortfolioConflictError("An object can only appear once on the Desk.")
            ordered = list(items)
            created = False
            if pin_id is not None or github_item_id is not None:
                source = (DeskPlacementSource(kind="pin", id=pin_id) if pin_id is not None
                          else DeskPlacementSource(kind="github", id=github_item_id))
                if all(refs[ref] != (source.kind, source.id) for ref in items):
                    extra, created = self._resolve_desk_sources(conn, keys, refs, placed, [source])
                    ordered.extend(extra)
            for ref in set(ordered) ^ set(placed):
                reference_event(conn, keys, visit, "place" if ref in ordered else "unplace", ref,
                                datetime.now(UTC).isoformat())
            return self._commit_desk(conn, keys, current, ordered, start_here_id, waiting_id, created)

    def _commit_desk(
        self, conn: sqlite3.Connection, keys: tuple[PortfolioScope, str], current: sqlite3.Row,
        ordered: list[str], start_here_id: str | None, waiting_id: str | None, created: bool,
    ) -> dict:
        if self._completed_references(conn, keys).intersection(ordered):
            raise PortfolioConflictError("Reopen the pin before placing it.")
        if any(role is not None and role not in ordered for role in (start_here_id, waiting_id)):
            raise PortfolioConflictError("Choose a Desk item for each assignment.")
        roles_changed = (start_here_id, waiting_id) != (current["start_here_id"], current["waiting_reference_id"])
        if roles_changed:
            conn.execute(
                """INSERT INTO portfolio_project_choices(partition, project_id, start_here_id, waiting_reference_id)
                   VALUES (?, ?, ?, ?) ON CONFLICT(partition, project_id) DO UPDATE SET
                   start_here_id = excluded.start_here_id, waiting_reference_id = excluded.waiting_reference_id""",
                (*keys, start_here_id, waiting_id),
            )
        if roles_changed or created:
            self._advance_home_revision(conn, keys[0])
        conn.execute("DELETE FROM portfolio_desk_items WHERE (partition, project_id) = (?, ?)", keys)
        conn.executemany("INSERT INTO portfolio_desk_items VALUES (?, ?, ?, ?)",
                         ((*keys, ref, i) for i, ref in enumerate(ordered)))
        self._advance_desk(conn, keys)
        return self._desk_snapshot(conn, *keys)

    def read_home(self, scope: PortfolioScope, mode: PortfolioMode) -> ProjectsHome:
        with self._transaction() as conn:
            rows = conn.execute(
                """SELECT p.id, p.name, p.focus, c.shortlist_position, c.start_here_id,
                          c.waiting_reference_id, c.waiting_reason, n.id AS next_id,
                          substr(n.text, 1, 240) AS next_text
                    FROM portfolio_projects p
                    LEFT JOIN portfolio_project_choices c ON (c.partition, c.project_id) = (p.partition, p.id)
                    LEFT JOIN portfolio_pins n ON n.partition = p.partition AND n.id = (
                        SELECT id FROM portfolio_pins
                        WHERE partition = p.partition AND project_id = p.id AND status = 'next_up'
                        ORDER BY updated_at DESC, id DESC LIMIT 1
                    ) AND c.start_here_id IS NULL
                    WHERE p.partition = ? AND p.tracked = 1 ORDER BY p.sort_order""",
                (scope,),
            ).fetchall()
            refs = {
                (row["project_id"], row["id"]): self._reference(row, home=True) for row in conn.execute(
                    f"""{_REFERENCE_ROWS}
                    JOIN portfolio_project_choices c ON (c.partition, c.project_id) = (ref.partition, ref.project_id)
                    JOIN portfolio_projects project ON (project.partition, project.id) = (c.partition, c.project_id)
                    WHERE ref.partition = ? AND project.tracked = 1
                      AND ref.id IN (c.start_here_id, c.waiting_reference_id)""",
                    (scope,),
                )
            }
            revision = self._home_revision(conn, scope)
        projects = [
            ProjectHomeEntry(
                id=row["id"], name=row["name"], focus=row["focus"], shortlist_position=row["shortlist_position"],
                start_here=refs.get((row["id"], row["start_here_id"])),
                waiting=WaitingChoice(reference_id=row["waiting_reference_id"], reason=row["waiting_reason"])
                if row["waiting_reference_id"] or row["waiting_reason"] else None,
                waiting_reference=refs.get((row["id"], row["waiting_reference_id"])),
                next_up=NextUp(id=row["next_id"], text=row["next_text"]) if row["next_id"] else None,
            )
            for row in rows
        ]
        return ProjectsHome(mode=mode, revision=revision, projects=projects)

    @staticmethod
    def _require_reference(conn: sqlite3.Connection, keys: tuple[str, str], reference_id: str) -> None:
        if not conn.execute(
            "SELECT 1 FROM portfolio_references WHERE (partition, project_id, id) = (?, ?, ?)", (*keys, reference_id),
        ).fetchone():
            raise PortfolioReferenceNotFoundError("Project reference was not found.")

    def change_project_choice(self, scope: PortfolioScope, project_id: str, change: ProjectChoiceAction) -> int:
        with self._transaction(write=True) as conn:
            self._check_home_revision(conn, scope, change.expected_revision)
            self._require_project(conn, scope, project_id, tracked=True)
            keys = (scope, project_id)
            if isinstance(change, FocusAction):
                conn.execute("UPDATE portfolio_projects SET focus = ? WHERE (partition, id) = (?, ?)", (change.focus, *keys))
            else:
                conn.execute("INSERT OR IGNORE INTO portfolio_project_choices(partition, project_id) VALUES (?, ?)", keys)
                if isinstance(change, StartHereAction):
                    reference_id = change.reference_id
                    if reference_id is not None:
                        reference_id = self._reveal_reference(conn, keys, reference_id)
                    conn.execute(
                        "UPDATE portfolio_project_choices SET start_here_id = ? WHERE (partition, project_id) = (?, ?)",
                        (reference_id, *keys),
                    )
                elif isinstance(change, WaitingAction):
                    reference_id, reason = (change.waiting.reference_id, change.waiting.reason) if change.waiting else (None, None)
                    if reference_id is not None:
                        reference_id = self._reveal_reference(conn, keys, reference_id)
                    conn.execute(
                        """UPDATE portfolio_project_choices SET waiting_reference_id = ?, waiting_reason = ?
                            WHERE (partition, project_id) = (?, ?)""",
                        (reference_id, reason, *keys),
                    )
                else:
                    self._change_shortlist(conn, keys, change)
            return self._advance_home_revision(conn, scope)

    @staticmethod
    def _change_shortlist(
        conn: sqlite3.Connection, keys: tuple[str, str], change: ShortlistAction | PlacementAction | RestoreAction,
    ) -> None:
        scope, project_id = keys
        assign = "UPDATE portfolio_project_choices SET shortlist_position = ? WHERE (partition, project_id) = (?, ?)"
        if change.action == "leave":
            conn.execute(assign, (None, *keys))
            return

        rows = conn.execute(
            """SELECT c.project_id, c.shortlist_position, p.tracked AND p.focus = 'active' AS active
                FROM portfolio_project_choices c
                JOIN portfolio_projects p ON (p.partition, p.id) = (c.partition, c.project_id)
                WHERE c.partition = ? AND (c.shortlist_position IS NOT NULL OR c.project_id = ?)
                ORDER BY c.shortlist_position""",
            keys,
        ).fetchall()
        saved = {row["project_id"]: row["shortlist_position"] for row in rows if row["shortlist_position"] is not None}
        source = saved.get(project_id)
        if change.action == "enter":
            if source is None:
                position = max(saved.values(), default=-1) + 1
                if position > MAX_POSITION:
                    raise PortfolioConflictError("No space at the end of the shortlist.")
                conn.execute(assign, (position, *keys))
            return

        active = [row["project_id"] for row in rows if row["active"]]
        if project_id not in active:
            raise PortfolioConflictError("Resume this project before moving it.")
        if isinstance(change, RestoreAction):
            if source is not None or change.position in saved.values():
                raise PortfolioConflictError("Cannot restore this shortlist position.")
            conn.execute(assign, (change.position, *keys))
            return

        if isinstance(change, PlacementAction):
            target = change.target_id
            if target == project_id or target not in active or target not in saved:
                raise PortfolioConflictError("Choose another active ranked project.")
        else:
            neighbor = active.index(project_id) + (-1 if change.action == "move_up" else 1)
            if source is None or not 0 <= neighbor < len(active):
                raise PortfolioConflictError("This project cannot move in the current shortlist. Reload projects.")
            target = active[neighbor]

        if change.action == "undo_insert":
            if source is None or source + 1 != saved[target]:
                raise PortfolioConflictError("The inserted project no longer precedes its target.")
            conn.execute(assign, (None, *keys))
            conn.executemany(assign, (
                (position - 1, scope, id_) for id_, position in saved.items() if position > source
            ))
            return
        if change.action == "insert":
            if source is not None or max(saved.values()) >= MAX_POSITION:
                raise PortfolioConflictError("Cannot insert this project into the shortlist.")
            # Shift hidden positions too, highest first to preserve SQLite's unique constraint.
            conn.executemany(assign, (
                (position + 1, scope, id_) for id_, position in reversed(saved.items()) if position >= saved[target]
            ))
        else:
            conn.execute(assign, (None, *keys))
            conn.execute(assign, (source, scope, target))
        conn.execute(assign, (saved[target], *keys))

    def read_references(self, scope: PortfolioScope, project_id: str) -> ProjectReferences:
        with self._transaction() as conn:
            self._require_project(conn, scope, project_id, tracked=True)
            choice = conn.execute(
                "SELECT start_here_id FROM portfolio_project_choices WHERE (partition, project_id) = (?, ?)", (scope, project_id),
            ).fetchone()
            references = [
                self._reference(row) for row in conn.execute(
                    f"{_REFERENCE_ROWS} WHERE (ref.partition, ref.project_id) = (?, ?) ORDER BY ref.title COLLATE NOCASE, ref.id",
                    (scope, project_id),
                )
            ]
            return ProjectReferences(revision=self._home_revision(conn, scope), start_here_id=choice[0] if choice else None,
                                     references=references)

    def query_project_library(
        self, scope: PortfolioScope, project_id: str, request: ProjectLibraryQuery, *, mode: PortfolioMode | None = None,
    ) -> ProjectLibraryPage:
        keys = scope, project_id
        with self.project_transaction(*keys) as conn:
            desk = self._desk_choices(conn, keys)
            revision = self._home_revision(conn, scope)
            coverage, links = {}, {}
            github = request.scope in ("all", "issues", "pull_requests") and request.source in (None, "github")
            pins = request.scope in ("all", "pins") and request.source in (None, "pins")
            if github:
                feeds = self._open_coverage(
                    conn, "WHERE p.partition = :scope AND p.id = :project_id",
                    dict(scope=scope, project_id=project_id),
                )
                kinds = {"issues": ("issue",), "pull_requests": ("pull_request",)}.get(request.scope, OPEN_WORK_KINDS)
            # Pin matches can depend on anchor visibility even when the page is empty.
            if github or pins:
                for repo in conn.execute(
                    f"""SELECT r.id, {_REPOSITORY_URL} AS url, r.link_revision
                        FROM portfolio_repositories r WHERE (r.partition, r.project_id) = (?, ?)""", keys,
                ):
                    repo_id = repo["id"]
                    links[repo_id] = RepositoryLink(url=repo["url"], revision=repo["link_revision"])
                    if github:
                        coverage[repo_id] = {
                            kind: feeds[repo_id].get(kind, OpenWorkCoverage()) if repo["url"] else
                            OpenWorkCoverage(status="failed", reason_code="identity_conflict")
                            for kind in kinds
                        }
            linked = set(request.pending_items)
            if request.drawer == "linked" and validate_workspace(conn):
                linked.update(row[0] for row in conn.execute(
                    """SELECT l.target FROM workspace_links l JOIN workspace_thoughts t
                       ON (t.partition,t.id)=(l.partition,l.thought_id)
                       WHERE (t.partition,t.project_id)=(?,?) AND l.kind='item'""", keys,
                ))
            rows = []
            for row, labels in self._library_rows(conn, keys, desk, request.key):
                if request.drawer == "linked" and not row.reference_id and row.key.id not in linked:
                    continue
                # A partial feed cannot establish that an issue left the open list.
                if request.drawer and row.item_kind == "issue" and row.state == "unknown" and row.repository:
                    feed = coverage.get(row.repository.id, {}).get("issue")
                    if feed and feed.status == "complete":
                        row = row.model_copy(update={"state": "closed"})
                if matches(row, request, labels):
                    rows.append(row)
        binding = json.dumps([scope, mode or scope, project_id, revision, desk["revision"]]).encode()
        page = ordered_page(rows, request, binding)
        if page is None:
            raise PortfolioConflictError("Library results changed. Reload the project.")
        items, cursor = page
        return ProjectLibraryPage(
            rows=items, total=len(rows), next_cursor=cursor, revision=revision, desk_revision=desk["revision"],
            coverage=coverage, repository_links=links,
        )

    @classmethod
    def _library_rows(
        cls, conn: sqlite3.Connection, keys: tuple[PortfolioScope, str], desk: sqlite3.Row, key: LibraryIdentity | None,
    ) -> Iterator[tuple[ProjectLibraryRow, list[str]]]:
        def records(sql: str, kind: str, column: str) -> Iterator[sqlite3.Row]:
            if key is None:
                yield from conn.execute(sql, keys)
            elif key.kind == kind:
                yield from conn.execute(sql + f" AND {column} = ?", (*keys, key.id))
            elif kind == "reference" and key.kind in ("github", "pin"):
                yield from conn.execute(sql + " AND (saved.source_kind, saved.source_value) = (?, ?)",
                                        (*keys, key.kind, key.id))

        placed: set[str] = set()

        def placement(refs: list[ProjectReference]) -> dict:
            if not refs:
                return {}
            return dict(
                reference_id=refs[0].id, in_focus=refs[0].id in placed,
                start_here=any(ref.id == desk["start_here_id"] for ref in refs),
                waiting=any(ref.id == desk["waiting_reference_id"] for ref in refs),
            )

        aliases: dict[tuple[str, str], list[ProjectReference]] = defaultdict(list)
        for saved in records(
            f"""SELECT saved.*, d.reference_id AS placed FROM ({_REFERENCE_ROWS}) saved
                LEFT JOIN portfolio_desk_items d
                  ON (d.partition, d.project_id, d.reference_id) = (saved.partition, saved.project_id, saved.id)
                WHERE (saved.partition, saved.project_id) = (?, ?)""", "reference", "saved.id",
        ):
            ref = cls._reference(saved)
            if saved["placed"]:
                placed.add(ref.id)
            if isinstance(ref.source, (GitHubSource, PinSource)):
                if not key or key.kind != "reference":
                    aliases[ref.source.kind, saved["source_value"]].append(ref)
                continue
            if isinstance(ref.source, LocalFileSource):
                source = "documents"
            else:
                source = "links" if ref.source.url else "threads"
            yield ProjectLibraryRow(
                key=LibraryIdentity(kind="reference", id=ref.id), source=source, title=ref.title,
                available=True, state="saved", **placement([ref]),
            ), []
        for refs in aliases.values():
            refs.sort(key=lambda ref: (ref.id not in placed, ref.id))

        for item in records(
            f"""SELECT i.id, i.title, i.published_at, w.draft, {_GITHUB_FIELDS}
                FROM portfolio_items i {_GITHUB_JOINS} WHERE (i.partition, i.project_id) = (?, ?)""", "github", "i.id",
        ):
            refs = aliases.pop(("github", item["id"]), [])
            context = cls._github_context(item)
            item_key = LibraryIdentity(kind="github", id=item["id"])
            if not context["available"]:
                if not item["slug"] and not refs:
                    continue
                yield ProjectLibraryRow(
                    key=item_key, source="github", title="Unavailable reference", state="unavailable",
                    available=False, repository=None if item["slug"] else context["repository"], **placement(refs),
                ), []
                continue
            state = context["state"] or "unknown"
            time_kind = state if state in ("published", "merged", "closed") else "updated"
            timestamp = item["open_updated_at" if time_kind == "updated" else f"{time_kind}_at"]
            number = None if item["item_kind"] == "release" else "#" + item["cached_url"].rsplit("/", 1)[1]
            labels = [ref.title for ref in refs]
            labels.append(_github_search_text(item["title"], item["cached_url"], item["slug"], item["item_kind"]))
            yield ProjectLibraryRow(
                key=item_key, source="github", title=refs[0].title if refs else item["title"],
                available=True, state=state, updated_at=timestamp, time_kind=time_kind if timestamp else None,
                repository=context["repository"], item_kind=item["item_kind"], number=context["number"],
                number_label=number, draft=item["draft"] if state in ("open", "unknown") else None, **placement(refs),
            ), labels

        for pin in records(
            f"""SELECT {_PIN_FIELDS}, r.id AS repository_id, r.link_revision
                {_PIN_FROM} WHERE (p.partition, p.project_id) = (?, ?)""", "pin", "p.id",
        ):
            refs = aliases.pop(("pin", pin["id"]), [])
            labels = [ref.title for ref in refs]
            repository = None
            if pin["anchor_title"] and is_github_item_url(pin["cached_url"], pin["slug"], pin["source_kind"]):
                labels.append(_github_search_text(pin["anchor_title"], pin["cached_url"], pin["slug"], pin["source_kind"]))
                repository = ReferenceRepository(
                    id=pin["repository_id"], full_name=pin["slug"],
                    link=RepositoryLink(url=f"https://github.com/{pin['slug']}", revision=pin["link_revision"]),
                )
            yield ProjectLibraryRow(
                key=LibraryIdentity(kind="pin", id=pin["id"]), source="pins", title=pin["text"],
                state=pin["status"], available=True, updated_at=pin["updated_at"], time_kind="updated",
                repository=repository, anchor_title=pin["anchor_title"] if repository else None,
                anchor_id=pin["item_id"] if repository else None,
                **placement(refs),
            ), labels

        for (kind, source_id), refs in aliases.items():
            yield ProjectLibraryRow(
                key=LibraryIdentity(kind=kind, id=source_id), source="pins" if kind == "pin" else "github",
                title="Unavailable reference", available=False, state="unavailable", **placement(refs),
            ), []

        if key and key.kind != "notion":
            return
        for note in cls.pending_notion_notes(conn, keys, key.id if key else None):
            yield ProjectLibraryRow(
                key=LibraryIdentity(kind="notion", id=note["id"]), source="notion", title=note["title"],
                state="review", available=True, review_version=note["version"],
            ), [note["notebook"]]

    def reference_candidates(
        self, scope: PortfolioScope, project_id: str, kind: Literal["github", "pin"], query: str, offset: int,
        next_up_only: bool = False,
    ) -> ReferenceCandidates:
        params = dict(scope=scope, project_id=project_id, kind=kind, query=query.strip(), offset=offset,
                      next_up_only=next_up_only)
        coverage = {}
        with self._transaction() as conn:
            self._require_project(conn, scope, project_id, tracked=True)
            if kind == "github":
                feeds = self._open_coverage(conn, "WHERE p.partition = :scope AND p.id = :project_id", params)
                for repo_id, in conn.execute(
                    "SELECT id FROM portfolio_repositories WHERE (partition, project_id) = (?, ?)", (scope, project_id),
                ):
                    coverage[repo_id] = {
                        feed: feeds[repo_id].get(feed, OpenWorkCoverage()) for feed in OPEN_WORK_KINDS
                    }
                params["query"] = params["query"].casefold()
                rows = conn.execute(
                    f"""{_SAVED_SOURCES}
                        SELECT i.id, i.title, saved.reference_id, {_GITHUB_FIELDS}
                        FROM portfolio_items i {_GITHUB_JOINS}
                        LEFT JOIN saved ON saved.source_value = i.id
                        WHERE (i.partition, i.project_id) = (:scope, :project_id)
                          AND (:query = '' OR instr(github_search_text(i.title, i.url, {_REPOSITORY_LINK_SLUG}, i.kind),
                                                    :query) > 0)
                        ORDER BY i.created_at DESC, i.id DESC LIMIT 26 OFFSET :offset""", params,
                ).fetchall()
                candidates = []
                for row in rows[:25]:
                    context = self._github_context(row)
                    candidates.append(ReferenceCandidate(
                        source=GitHubSource(kind="github", item_id=row["id"]), reference_id=row["reference_id"],
                        title=row["title"] if context["available"] else "Unavailable reference", **context,
                    ))
            else:
                rows = conn.execute(
                    f"""{_SAVED_SOURCES}
                        SELECT p.id, p.text, p.status, saved.reference_id,
                               CASE WHEN NOT r.links_blocked THEN i.title END AS anchor_title
                        {_PIN_FROM}
                        LEFT JOIN saved ON saved.source_value = p.id
                        WHERE (p.partition, p.project_id) = (:scope, :project_id)
                          AND (NOT :next_up_only OR p.status = 'next_up')
                          AND (instr(lower(p.text), lower(:query)) > 0 OR instr(lower(anchor_title), lower(:query)) > 0)
                        ORDER BY p.status = 'next_up' DESC, p.updated_at DESC, p.id DESC LIMIT 26 OFFSET :offset""",
                    params,
                ).fetchall()
                candidates = [
                    ReferenceCandidate(
                        source=PinSource(kind="pin", pin_id=row["id"]), reference_id=row["reference_id"],
                        title=row["text"], anchor_title=row["anchor_title"], pin_status=row["status"], available=True,
                    )
                    for row in rows[:25]
                ]
        return ReferenceCandidates(candidates=candidates, has_more=len(rows) > 25, coverage=coverage)

    def attachment_context(self, scope: PortfolioScope, project_id: str, reference_id: str | None) -> AttachmentContext:
        with self._transaction() as conn:
            self._require_project(conn, scope, project_id, tracked=True)
            source = None
            if reference_id is not None:
                row = conn.execute(
                    """SELECT source_kind, source_value FROM portfolio_references
                       WHERE (partition, project_id, id) = (?, ?, ?)""",
                    (scope, project_id, reference_id),
                ).fetchone()
                if row is None:
                    raise PortfolioReferenceNotFoundError("Project reference was not found.")
                if row["source_kind"] == "local_file":
                    source = LocalFileSource.model_validate_json(row["source_value"])
            return AttachmentContext(revision=self._home_revision(conn, scope), source=source)

    @staticmethod
    def _file_binding(conn, keys, reference_id):
        row = conn.execute("""SELECT source_value FROM portfolio_references
            WHERE (partition,project_id,id)=(?,?,?) AND source_kind='local_file'""",
            (*keys, reference_id)).fetchone()
        return LocalFileSource.model_validate_json(row[0]).binding_id if row else None

    @staticmethod
    def _queue_retirement(conn, scope, project_id, binding):
        if not binding or scope != "production" or not validate_workspace(conn):
            return
        if conn.execute("""SELECT 1 FROM portfolio_references WHERE partition=? AND project_id=?
            AND source_kind='local_file' AND json_extract(source_value,'$.binding_id')=?""",
            (scope, project_id, binding)).fetchone():
            return
        # Binding IDs are immutable. Namespace these receipts separately from client UUIDs.
        payload = json.dumps([project_id, binding])
        conn.execute("""INSERT OR IGNORE INTO workspace_operations VALUES
            ('production',?,'retire_binding',?,?)""",
            ("retire:" + binding, sha256(payload.encode()).digest(), payload))

    def retry_retirements(self, after=""):
        with self._transaction() as conn:
            if not validate_workspace(conn):
                return None
            rows = conn.execute("""SELECT operation_id,result FROM workspace_operations
                WHERE partition='production' AND kind='retire_binding' AND operation_id>?
                ORDER BY operation_id LIMIT 8""", (after,)).fetchall()
        for _, payload in rows:
            project, binding = json.loads(payload)
            self._retire_binding("production", project, binding)
        return rows[-1][0] if len(rows) == 8 else None

    def acknowledge_retirement(self, project, binding):
        with self._transaction(write=True) as conn:
            if validate_workspace(conn):
                conn.execute("""DELETE FROM workspace_operations WHERE partition='production'
                    AND kind='retire_binding' AND operation_id=? AND result=?""",
                    ("retire:" + binding, json.dumps([project, binding])))

    def _retire_binding(self, scope, project_id, binding):
        bridge = self.document_bridge
        if scope != "production" or not binding or not bridge or not bridge.retire:
            return
        with self._transaction() as conn:
            if conn.execute("""SELECT 1 FROM portfolio_references WHERE partition=? AND project_id=?
                AND source_kind='local_file' AND json_extract(source_value,'$.binding_id')=?""",
                (scope, project_id, binding)).fetchone():
                return
        bridge.retire(project_id, binding)

    def save_reference(
        self, scope: PortfolioScope, project_id: str, change: ReferenceWrite, reference_id: str | None = None, *, visit=None,
    ) -> ProjectReference:
        with self._transaction(write=True) as conn:
            self._check_home_revision(conn, scope, change.expected_revision)
            self._require_project(conn, scope, project_id, tracked=True)
            keys = (scope, project_id)
            binding = self._file_binding(conn, keys, reference_id) if reference_id else None
            source = change.source
            if isinstance(source, LinkSource):
                value, default_title = source.locator, source.default_title
            elif isinstance(source, LocalFileSource):
                if scope == "production" and validate_workspace(conn) and conn.execute(
                    "SELECT 1 FROM workspace_operations WHERE partition=? AND operation_id=?",
                    (scope, "retire:" + source.binding_id),
                ).fetchone():
                    raise PortfolioConflictError("Choose the file again.")
                value, default_title = source.model_dump_json(), source.filename
                if reference_id is not None:
                    existing_file = conn.execute(
                        """SELECT title FROM portfolio_references
                           WHERE (partition, project_id, id) = (?, ?, ?) AND source_kind = 'local_file'""",
                        (*keys, reference_id),
                    ).fetchone()
                    if existing_file is not None:
                        default_title = existing_file["title"]
            elif isinstance(source, GitHubSource):
                value = source.item_id
                default_title = self._github_source_title(conn, *keys, value)
            else:
                value = source.pin_id
                row = self._pin_row(conn, scope, value)
                if row is None or row["project_id"] != project_id:
                    raise PortfolioReferenceNotFoundError("Reference source was not found for this project.")
                if row["status"] == "done" and reference_id is not None and conn.execute(
                    "SELECT 1 FROM portfolio_desk_items WHERE (partition, project_id, reference_id) = (?, ?, ?)",
                    (*keys, reference_id),
                ).fetchone():
                    raise PortfolioConflictError("Reopen the pin before placing it.")
                default_title = row["anchor_title"] or row["text"]
            if isinstance(source, PinSource):
                existing = conn.execute(
                    f"""{_REFERENCE_ROWS} LEFT JOIN portfolio_desk_items d
                        ON (d.partition, d.project_id, d.reference_id) = (ref.partition, ref.project_id, ref.id)
                        WHERE (ref.partition, ref.project_id, ref.source_value) = (?, ?, ?) AND ref.source_kind = 'pin'
                        ORDER BY d.position IS NULL, ref.id LIMIT 1""", (*keys, value),
                ).fetchone()
                if existing and reference_id is None and (change.title is None or existing["title"] == change.title):
                    return self._reference(existing)
                if existing and reference_id is not None and existing["id"] != reference_id and conn.execute(
                    """SELECT COUNT(*) FROM portfolio_desk_items WHERE (partition, project_id) = (?, ?)
                       AND reference_id IN (?, ?)""",
                    (*keys, existing["id"], reference_id),
                ).fetchone()[0] == 2:
                    raise PortfolioConflictError("That pin is already on the Desk.")
            title = change.title or default_title[:512]
            action = "save" if reference_id is None else "change"
            if reference_id and conn.execute(
                "SELECT 1 FROM portfolio_references WHERE (partition,project_id,id,title,source_kind,source_value) = (?,?,?,?,?,?)",
                (*keys, reference_id, title, source.kind, value),
            ).fetchone():
                action = None
            if reference_id is None:
                # A retry of the same picker selection must never create a second row.
                reference_id = source.binding_id if isinstance(source, LocalFileSource) else str(uuid4())
                if isinstance(source, LocalFileSource):
                    existing = conn.execute(
                        f"{_REFERENCE_ROWS} WHERE (ref.partition, ref.project_id, ref.id) = (?, ?, ?)", (*keys, reference_id),
                    ).fetchone()
                    if existing is not None:
                        if existing["source_kind"] == source.kind and existing["source_value"] == value and existing["title"] == title:
                            return self._reference(existing)
                        raise PortfolioConflictError("That attachment already has a saved reference.")
                conn.execute(
                    "INSERT INTO portfolio_references VALUES (?, ?, ?, ?, ?, ?)",
                    (*keys, reference_id, title, source.kind, value),
                )
            else:
                self._require_reference(conn, keys, reference_id)
                conn.execute(
                    """UPDATE portfolio_references SET title = ?, source_kind = ?, source_value = ?
                        WHERE (partition, project_id, id) = (?, ?, ?)""",
                    (title, source.kind, value, *keys, reference_id),
                )
            if action:
                reference_event(conn, keys, visit, action, reference_id, datetime.now(UTC).isoformat())
            self._advance_home_revision(conn, scope)
            result = self._reference(conn.execute(
                f"{_REFERENCE_ROWS} WHERE (ref.partition, ref.project_id, ref.id) = (?, ?, ?)", (*keys, reference_id),
            ).fetchone())
            self._queue_retirement(conn, scope, project_id, binding)
        self._retire_binding(scope, project_id, binding)
        return result

    def delete_reference(self, scope: PortfolioScope, project_id: str, reference_id: str, expected_revision: int, *, visit=None) -> None:
        with self._transaction(write=True) as conn:
            self._check_home_revision(conn, scope, expected_revision)
            self._require_project(conn, scope, project_id, tracked=True)
            keys = (scope, project_id)
            self._require_reference(conn, keys, reference_id)
            conn.execute(
                """UPDATE portfolio_project_choices
                    SET start_here_id = NULLIF(start_here_id, ?), waiting_reference_id = NULLIF(waiting_reference_id, ?)
                    WHERE (partition, project_id) = (?, ?)""",
                (reference_id, reference_id, *keys),
            )
            if conn.execute(
                "DELETE FROM portfolio_desk_items WHERE (partition, project_id, reference_id) = (?, ?, ?)",
                (*keys, reference_id),
            ).rowcount:
                self._advance_desk(conn, keys)
            binding = self._file_binding(conn, keys, reference_id)
            reference_event(conn, keys, visit, "delete", reference_id, datetime.now(UTC).isoformat())
            conn.execute("DELETE FROM portfolio_references WHERE (partition, project_id, id) = (?, ?, ?)", (*keys, reference_id))
            self._advance_home_revision(conn, scope)
            self._queue_retirement(conn, scope, project_id, binding)
        self._retire_binding(scope, project_id, binding)

    def read(
        self, scope: PortfolioScope, *, mode: PortfolioMode, now: datetime, include_inactive: bool = False,
    ) -> PortfolioResponse:
        start, end = portfolio_window(now)
        items: dict[str, list[PortfolioItem]] = defaultdict(list)
        with self._transaction() as conn:
            for row in conn.execute(
                _VISIBLE_ITEMS,
                {"scope": scope, "include_inactive": include_inactive, "project_id": None,
                 "start": start.isoformat(), "end": end.isoformat()},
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

        open_work = PortfolioStore._open_previews(conn, where, parameters)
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
            if row["id"] in open_work:
                repo["open_work"] = open_work[row["id"]]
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
                focus=row["focus"], has_caught_up=bool(row["has_caught_up"]),
                repositories=repos[row["id"]], items=items.get(row["id"], []) if items is not None else [],
                pin_count=len(pins[row["id"]]), pin_markers=pins[row["id"]],
            )
            for row in conn.execute(
                f"""SELECT p.id, p.name, p.sort_order, p.tracked, p.focus,
                        EXISTS (
                            SELECT 1 FROM portfolio_acknowledgements a
                            WHERE (a.partition, a.project_id) = (p.partition, p.id)
                        ) AS has_caught_up
                    FROM portfolio_projects p {where} ORDER BY p.sort_order""",
                parameters,
            )
        ]

    @staticmethod
    def _open_coverage(
        conn: sqlite3.Connection, where: str, parameters: dict,
    ) -> dict[str, dict[GitHubOpenKind, OpenWorkCoverage]]:
        coverage: dict[str, dict[GitHubOpenKind, OpenWorkCoverage]] = defaultdict(dict)
        for row in conn.execute(
            f"""SELECT r.id AS repository_id, f.kind, f.status, f.reason_code,
                       f.last_attempt_at, f.last_usable_at, f.last_complete_at, f.retry_at,
                       COUNT(w.item_id) AS cached_count, COALESCE(SUM(w.confirmed), 0) AS confirmed_count
                FROM portfolio_projects p
                JOIN portfolio_repositories r ON (r.partition, r.project_id) = (p.partition, p.id)
                JOIN portfolio_open_feeds f ON (f.partition, f.repository_id) = (r.partition, r.id)
                LEFT JOIN portfolio_open_work w ON (w.partition, w.repository_id, w.kind) =
                    (f.partition, f.repository_id, f.kind)
                {where} GROUP BY r.id, f.kind""",
            parameters,
        ):
            values = dict(row)
            repository_id, kind = values.pop("repository_id"), values.pop("kind")
            coverage[repository_id][kind] = OpenWorkCoverage.model_validate(values)
        return coverage

    @classmethod
    def _open_previews(
        cls, conn: sqlite3.Connection, where: str, parameters: dict,
    ) -> dict[str, dict[GitHubOpenKind, OpenWorkPreview]]:
        coverage = cls._open_coverage(conn, where, parameters)
        if not coverage:
            return {}
        items: dict[tuple[str, GitHubOpenKind], list[OpenWorkItem]] = defaultdict(list)
        # Start from the eligible feeds and probe their indexed top items.
        for row in conn.execute(
            f"""SELECT {_OPEN_FIELDS}
                FROM portfolio_projects p
                JOIN portfolio_repositories r ON (r.partition, r.project_id) = (p.partition, p.id)
                JOIN portfolio_open_feeds f ON (f.partition, f.repository_id) = (r.partition, r.id)
                CROSS JOIN portfolio_open_work w ON w.partition = f.partition AND w.item_id IN (
                    SELECT item_id FROM portfolio_open_work
                    WHERE (partition, repository_id, kind) = (f.partition, f.repository_id, f.kind)
                    ORDER BY updated_at DESC, item_id DESC LIMIT :preview_size
                )
                {_OPEN_ANCHOR_JOIN}
                {where} ORDER BY w.repository_id, w.kind, w.updated_at DESC, w.item_id DESC""",
            {**parameters, "preview_size": OPEN_WORK_PREVIEW_SIZE},
        ):
            items[row["repository_id"], row["kind"]].append(_open_item(row))
        return {
            repository_id: {
                kind: OpenWorkPreview(
                    coverage=feeds.get(kind, OpenWorkCoverage()), items=items[repository_id, kind],
                )
                for kind in OPEN_WORK_KINDS
            }
            for repository_id, feeds in coverage.items()
        }

    def list_open_work(
        self, scope: PortfolioScope, project_id: str, kind: GitHubOpenKind, *, cursor: str | None, limit: int,
    ) -> OpenWorkPage:
        position = _work_cursor(cursor)
        where = "WHERE w.partition = ? AND w.project_id = ? AND w.kind = ?"
        if position is not None:
            where += " AND (w.updated_at, w.item_id) < (?, ?)"
        with self._transaction() as conn:
            self._require_project(conn, scope, project_id)
            rows = conn.execute(
                f"""SELECT {_OPEN_FIELDS}
                    FROM portfolio_open_work w {_OPEN_ANCHOR_JOIN}
                    JOIN portfolio_repositories r ON (r.partition, r.id) = (w.partition, w.repository_id)
                    {where} ORDER BY w.updated_at DESC, w.item_id DESC LIMIT ?""",
                (scope, project_id, kind, *(position or ()), limit + 1),
            ).fetchall()
            coverage = self._open_coverage(
                conn, "WHERE p.partition = :scope AND p.id = :project_id AND f.kind = :kind",
                {"scope": scope, "project_id": project_id, "kind": kind},
            )
            repositories = conn.execute(
                f"""SELECT r.id, {_REPOSITORY_URL} AS url, r.link_revision
                    FROM portfolio_repositories r WHERE r.partition = ? AND r.project_id = ?""",
                (scope, project_id),
            ).fetchall()
        return OpenWorkPage(
            items=[_open_item(row) for row in rows[:limit]],
            coverage={repo["id"]: coverage.get(repo["id"], {}).get(kind, OpenWorkCoverage()) for repo in repositories},
            repository_links={
                repo["id"]: RepositoryLink(url=repo["url"], revision=repo["link_revision"]) for repo in repositories
            },
            next_cursor=_next_work_cursor(rows, limit, "updated_at"),
        )

    def list_routine_merges(
        self, scope: PortfolioScope, project_id: str, *, now: datetime, cursor: str | None, limit: int,
    ) -> RoutineMergePage:
        start, end = portfolio_window(now)
        position = _work_cursor(cursor)
        page = "AND (i.merged_at, i.id) < (?, ?)" if position is not None else ""
        with self._transaction() as conn:
            self._require_project(conn, scope, project_id)
            rows = conn.execute(
                f"""SELECT {_ITEM_FIELDS}, i.routine FROM portfolio_items i
                    JOIN portfolio_repositories r ON (r.partition, r.id) = (i.partition, i.repository_id)
                    WHERE i.partition = ? AND i.project_id = ? AND i.kind = 'pull_request' AND i.routine = 1
                      AND i.merged_at BETWEEN ? AND ? AND NOT {_IS_PINNED}
                      {page} ORDER BY i.merged_at DESC, i.id DESC LIMIT ?""",
                (scope, project_id, _timestamp(start), _timestamp(end), *(position or ()), limit + 1),
            ).fetchall()
        return RoutineMergePage(
            items=[PortfolioItem.model_validate(dict(row)) for row in rows[:limit]],
            next_cursor=_next_work_cursor(rows, limit, "merged_at"),
        )

    @staticmethod
    def _insert_project(
        conn: sqlite3.Connection, scope: PortfolioScope, project_id: str, name: str, *, focus: ProjectFocus = "active",
    ) -> None:
        conn.execute(
            """INSERT INTO portfolio_projects(partition, id, name, sort_order, focus)
                SELECT ?, ?, ?, COALESCE(MAX(sort_order) + 1, 0), ?
                FROM portfolio_projects WHERE partition = ?""",
            (scope, project_id, name, focus, scope),
        )
        conn.execute("INSERT INTO portfolio_desks(partition, project_id) VALUES (?, ?)", (scope, project_id))
        PortfolioStore._advance_home_revision(conn, scope)

    @staticmethod
    def _require_workspace(conn: sqlite3.Connection, scope: PortfolioScope) -> None:
        initialize_workspace(conn)
        if conn.execute(
            """SELECT 1 FROM portfolio_projects p LEFT JOIN workspace_projects w
                ON (p.partition,p.id)=(w.partition,w.project_id)
                WHERE p.partition=? AND (w.project_id IS NULL OR p.tracked != (w.placement!='archived')) LIMIT 1""",
            (scope,),
        ).fetchone():
            raise PortfolioConflictError("Review legacy projects before using this workspace.")

    @staticmethod
    def _move_slots(conn, scope, current, target):
        # Vacate every occupied slot before assigning the new order. Focus positions are bounded.
        offset = len(current) + max(position for _, position in current.values())
        conn.executemany(
            "UPDATE workspace_projects SET placement='deck',position=? WHERE partition=? AND project_id=?",
            [(offset + i, scope, identity) for i, identity in enumerate(current)],
        )
        conn.executemany(
            """UPDATE workspace_projects SET placement=?, position=?, revision=revision+?
               WHERE partition=? AND project_id=?""",
            [(*slot, int(slot != current[identity]), scope, identity) for identity, slot in target.items()],
        )

    @staticmethod
    def _change_placement(conn, scope, project, request):
        current = {row[0]: (row[1], row[2]) for row in conn.execute(
            "SELECT project_id,placement,position FROM workspace_projects WHERE partition=? ORDER BY position",
            (scope,),
        )}
        groups = {group: [key for key, slot in current.items() if slot[0] == group]
                  for group in ("focus", "deck", "archived")}
        restoring = request.action == "restore"
        if restoring != (project in groups["archived"]):
            raise PortfolioConflictError("Placement changed.")
        groups[current[project][0]].remove(project)
        if restoring:
            groups["deck" if groups["focus"] else "focus"].insert(0, project)
        else:
            groups["archived"].insert(0, project)
            if not groups["focus"] and groups["deck"]:
                if request.replacement not in groups["deck"]:
                    raise PortfolioConflictError("Choose a replacement from the deck.")
                groups["deck"].remove(request.replacement)
                groups["focus"].append(request.replacement)
            elif request.replacement:
                raise PortfolioConflictError("No replacement needed.")
            conn.execute("UPDATE portfolio_notion_sources SET refresh_id=NULL WHERE partition=? AND project_id=?",
                         (scope, project))
        target = {key: (place, index) for place, ids in groups.items() for index, key in enumerate(ids)}
        PortfolioStore._move_slots(conn, scope, current, target)
        conn.execute("UPDATE portfolio_projects SET tracked=? WHERE partition=? AND id=?", (restoring, scope, project))

    def project_logo(self, scope: PortfolioScope, project: str) -> str | None:
        with self._transaction() as conn:
            self._require_project(conn, scope, project)
            if (validate_workspace(conn) or 0) < 3:
                return None
            row = conn.execute("SELECT pixels FROM workspace_logos WHERE partition=? AND project_id=?",
                               (scope, project)).fetchone()
            return row[0].hex() if row else None

    def manage_project(self, scope: PortfolioScope, project: str, request: ManageProject, now: datetime) -> int:
        with self._transaction(write=True) as conn:
            self._require_workspace(conn, scope)
            initialize_workspace(conn, upgrade=True)
            digest = sha256((project + ":" + request.model_dump_json(exclude_unset=True)).encode()).digest()
            operation = scope, str(request.operation_id)
            receipt = conn.execute("SELECT * FROM workspace_operations WHERE partition=? AND operation_id=?",
                                   operation).fetchone()
            if receipt:
                if receipt["kind"] != "manage" or receipt["digest"] != digest:
                    raise PortfolioConflictError("Operation already used.")
                return int(receipt["result"])
            self._check_home_revision(conn, scope, request.expected_revision)
            key = scope, project
            row = conn.execute("SELECT * FROM workspace_projects WHERE partition=? AND project_id=?", key).fetchone()
            if not row or row["revision"] != request.project_revision:
                raise PortfolioConflictError("Project changed.")
            action = request.action
            stamp = now.astimezone(UTC).isoformat()
            if action in ("archive", "restore"):
                self._change_placement(conn, scope, project, request)
            elif action == "edit":
                if row["placement"] == "archived":
                    raise PortfolioConflictError("Archived projects are read-only.")
                conn.execute("UPDATE portfolio_projects SET name=? WHERE partition=? AND id=?", (request.name, *key))
                color = request.color if "color" in request.model_fields_set else row["color"]
                conn.execute("""UPDATE workspace_projects SET color=?,revision=revision+1
                    WHERE partition=? AND project_id=?""", (color, *key))
                if "logo" in request.model_fields_set:
                    conn.execute("DELETE FROM workspace_logos WHERE partition=? AND project_id=?", key)
                    if request.logo:
                        conn.execute("INSERT INTO workspace_logos VALUES (?,?,?)", (*key, bytes.fromhex(request.logo)))
            else:
                if (action == "complete") == bool(row["completed_at"]):
                    raise PortfolioConflictError("Completion changed.")
                conn.execute("""UPDATE workspace_projects SET completed_at=?,revision=revision+1
                    WHERE partition=? AND project_id=?""", (stamp if action == "complete" else None, *key))
            if action != "edit":
                conn.execute("INSERT INTO workspace_milestones VALUES (?,?,?,?,?)",
                             (*key, operation[1], action, stamp))
            revision = self._advance_home_revision(conn, scope)
            conn.execute("INSERT INTO workspace_operations VALUES (?,?,'manage',?,?)",
                         (*operation, digest, str(revision)))
            return revision

    def arrange_workspace(self, scope: PortfolioScope, request: Arrangement) -> int:
        with self._transaction(write=True) as conn:
            self._require_workspace(conn, scope)
            digest = sha256(request.model_dump_json().encode()).digest()
            key = scope, str(request.operation_id)
            receipt = conn.execute(
                "SELECT * FROM workspace_operations WHERE partition=? AND operation_id=?", key,
            ).fetchone()
            if receipt:
                if receipt["kind"] != "arrange" or receipt["digest"] != digest:
                    raise PortfolioConflictError("Operation already used.")
                return int(receipt["result"])
            self._check_home_revision(conn, scope, request.expected_revision)
            current = {row[0]: (row[1], row[2]) for row in conn.execute(
                "SELECT project_id,placement,position FROM workspace_projects WHERE partition=? AND placement!='archived'",
                (scope,),
            )}
            target = {identity: (place, position) for place in ("focus", "deck")
                      for position, identity in enumerate(getattr(request, place))}
            if target.keys() != current.keys():
                raise PortfolioConflictError("The live project list changed.")
            revision = request.expected_revision
            if current != target:
                self._move_slots(conn, scope, current, target)
                revision = self._advance_home_revision(conn, scope)
            conn.execute("INSERT INTO workspace_operations VALUES (?,?,'arrange',?,?)", (*key, digest, str(revision)))
            return revision

    @staticmethod
    def _star_activity(conn: sqlite3.Connection, scope: PortfolioScope, now: datetime, version: int) -> dict[str, StarActivity]:
        if now.utcoffset() is None:
            raise ValueError("Expected a timezone-aware clock.")
        # A pin alias already has a thought. Only deliberate references contribute another object.
        rows = conn.execute(f"""
            WITH objects AS (
                SELECT project_id, (archived=0 AND NOT {completed_sql(version)}) AS active FROM workspace_thoughts t
                    WHERE partition=:scope AND project_id IS NOT NULL
                UNION ALL
                SELECT project_id, 0 FROM portfolio_references WHERE partition=:scope AND source_kind!='pin'
            ), changes AS (
                SELECT t.project_id, max(0, julianday(:now)-julianday(v.saved_at)) AS age
                FROM workspace_versions v JOIN workspace_thoughts t
                  ON (v.partition,v.thought_id)=(t.partition,t.id)
                WHERE t.partition=:scope AND t.project_id IS NOT NULL AND v.saved_at IS NOT NULL
            ), activity AS (
                SELECT project_id, min(age) AS recent,
                    count(DISTINCT CASE WHEN age<56 THEN CAST(age/7 AS INTEGER) END) AS weeks
                FROM changes GROUP BY project_id
            )
            SELECT project_id,count(*) AS saved,sum(active) AS active,coalesce(recent,60) AS days_since_edit,
                coalesce(weeks,0) AS weeks FROM objects LEFT JOIN activity USING(project_id) GROUP BY project_id
            """, {"scope": scope, "now": now.astimezone(UTC).isoformat()})
        return {row["project_id"]: StarActivity(**{k: row[k] for k in row.keys() if k != "project_id"}) for row in rows}

    def workspace_projects(self, scope: PortfolioScope, now: datetime | None = None) -> tuple[int, list[WorkspaceProject]]:
        with self._transaction() as conn:
            version = validate_workspace(conn)
            if version is None:
                if conn.execute("SELECT 1 FROM portfolio_projects WHERE partition=?", (scope,)).fetchone():
                    raise PortfolioConflictError("Review legacy projects before using this workspace.")
                return self._home_revision(conn, scope), []
            self._require_workspace(conn, scope)
            rows = conn.execute(
                """SELECT p.id,p.name,w.placement,w.position,w.color,w.completed_at,w.revision
                   FROM workspace_projects w JOIN portfolio_projects p
                     ON (p.partition,p.id)=(w.partition,w.project_id)
                   WHERE w.partition=? ORDER BY CASE placement WHEN 'focus' THEN 0 WHEN 'deck' THEN 1 ELSE 2 END,
                     position""", (scope,),
            )
            logos = set()
            if version >= 3:
                logos = {r[0] for r in conn.execute(
                    "SELECT project_id FROM workspace_logos WHERE partition=?", (scope,),
                )}
            activity = self._star_activity(conn, scope, now or datetime.now(UTC), version)
            details = priority = ""
            if version >= 2:
                details = "LEFT JOIN workspace_details d ON (d.partition,d.thought_id)=(t.partition,t.id)"
                priority = "(d.bookmark_project IS t.project_id) DESC,"
            bookmarks = dict(conn.execute(f"""
                WITH ranked AS (
                    SELECT t.partition,t.project_id,t.id,t.text_version,
                        row_number() OVER (PARTITION BY t.project_id ORDER BY {priority}
                            coalesce(t.edited_at,t.created_at) DESC,t.rowid DESC) AS position
                    FROM workspace_thoughts t {details}
                    WHERE t.partition=? AND t.project_id IS NOT NULL AND t.archived=0 AND NOT {completed_sql(version)}
                )
                SELECT r.project_id,v.text FROM ranked r JOIN workspace_versions v
                    ON (v.partition,v.thought_id,v.version)=(r.partition,r.id,r.text_version)
                WHERE r.position=1""", (scope,)))
            return self._home_revision(conn, scope), [
                WorkspaceProject(**dict(row), has_logo=row["id"] in logos, activity=activity.get(row["id"], StarActivity()),
                                 bookmark=bookmarks.get(row["id"], "").strip().partition("\n")[0].rstrip() or None)
                for row in rows
            ]

    def create_local_project(self, scope: PortfolioScope, request: LocalProjectCreate) -> WorkspaceProject:
        with self._transaction(write=True) as conn:
            self._require_workspace(conn, scope)
            # Keep the digest of pre-logo creation receipts unchanged.
            payload = request.model_dump_json(exclude={"logo"} if request.logo is None else set())
            digest = sha256(payload.encode()).digest()
            key = (scope, str(request.operation_id))
            receipt = conn.execute(
                "SELECT * FROM workspace_operations WHERE partition=? AND operation_id=?", key,
            ).fetchone()
            if receipt:
                if receipt["kind"] != "project" or receipt["digest"] != digest:
                    raise PortfolioConflictError("Operation already used.")
                return WorkspaceProject.model_validate_json(receipt["result"])
            live = conn.execute(
                "SELECT 1 FROM workspace_projects WHERE partition=? AND placement!='archived' LIMIT 1", (scope,),
            ).fetchone()
            if live:
                # Stage existing positions above their old range to avoid transient collisions.
                offset = conn.execute(
                    "SELECT COALESCE(MAX(position),0)+2 FROM workspace_projects WHERE partition=? AND placement='deck'",
                    (scope,),
                ).fetchone()[0]
                for delta in (offset, 1 - offset):
                    conn.execute(
                        "UPDATE workspace_projects SET position=position+? WHERE partition=? AND placement='deck'",
                        (delta, scope),
                    )
            project = WorkspaceProject(
                id=str(uuid4()), name=request.name, color=request.color, placement="deck" if live else "focus",
                position=0, completed_at=None, revision=1, has_logo=request.logo is not None,
            )
            self._insert_project(conn, scope, project.id, project.name)
            conn.execute(
                """INSERT INTO workspace_projects(partition,project_id,placement,position,color)
                   VALUES (?,?,?,0,?)""", (scope, project.id, project.placement, project.color),
            )
            if request.logo is not None:
                initialize_workspace(conn, upgrade=True)
                conn.execute("INSERT INTO workspace_logos VALUES (?,?,?)",
                             (scope, project.id, bytes.fromhex(request.logo)))
            conn.execute("INSERT INTO workspace_operations VALUES (?,?,'project',?,?)",
                         (*key, digest, project.model_dump_json()))
            return project

    def workspace_repositories(self, scope: PortfolioScope, project_id: str) -> list[PortfolioRepository]:
        with self.project_transaction(scope, project_id) as conn:
            if not self._workspace_owner(conn, scope, project_id):
                raise PortfolioConflictError("Review legacy projects before using this workspace.")
            return self._read_projects(conn, scope, include_inactive=False, project_id=project_id)[0].repositories

    def attach_repository(self, scope: PortfolioScope, project_id: str, request: RepositoryAttachment) -> str:
        with self.project_transaction(scope, project_id, write=True) as conn:
            self._require_workspace(conn, scope)
            owners = conn.execute(
                """SELECT r.id,r.project_id,p.tracked FROM portfolio_repositories r JOIN portfolio_projects p
                   ON (p.partition,p.id)=(r.partition,r.project_id)
                   WHERE r.partition=? AND (r.enrollment_slug=? OR r.canonical_slug=? COLLATE NOCASE)""",
                (scope, request.repository, request.repository),
            ).fetchall()
            for owner in owners:
                if owner["project_id"] != project_id:
                    raise RepositoryOwnedError(owner["project_id"], not owner["tracked"])
            if owners:
                return owners[0]["id"]
            if conn.execute(
                "SELECT 1 FROM portfolio_repositories WHERE partition=? AND project_id=? LIMIT 1",
                (scope, project_id),
            ).fetchone():
                raise PortfolioConflictError("This project already has a repository.")
            repository_id = str(uuid4())
            conn.execute(
                "INSERT INTO portfolio_repositories(partition,id,project_id,enrollment_slug) VALUES (?,?,?,?)",
                (scope, repository_id, project_id, request.repository),
            )
            conn.execute("UPDATE workspace_projects SET revision=revision+1 WHERE partition=? AND project_id=?",
                         (scope, project_id))
            self._advance_home_revision(conn, scope)
            return repository_id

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
                if self._workspace_owner(conn, scope, project_id):
                    self._require_project(conn, scope, project_id, tracked=True)
                restored = conn.execute(
                    "UPDATE portfolio_projects SET tracked = 1 WHERE partition = ? AND id = ? AND tracked = 0",
                    (scope, project_id),
                )
                if restored.rowcount:
                    self._advance_home_revision(conn, scope)
            else:
                if validate_workspace(conn) and conn.execute(
                    "SELECT 1 FROM workspace_projects WHERE partition=? LIMIT 1", (scope,),
                ).fetchone():
                    raise PortfolioConflictError("Create a workspace project before linking a repository.")
                project_id = str(uuid4())
                self._insert_project(conn, scope, project_id, request.name)
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES (?, ?, ?, ?)""",
                    (scope, str(uuid4()), project_id, request.repository),
                )
            return self._read_projects(conn, scope, include_inactive=True, project_id=project_id)[0]

    @staticmethod
    def _workspace_owner(conn, scope, project_id):
        return validate_workspace(conn) and conn.execute(
            "SELECT 1 FROM workspace_projects WHERE partition=? AND project_id=?", (scope, project_id),
        ).fetchone()

    def update(self, scope: PortfolioScope, project_id: str, request: PortfolioProjectPatch) -> PortfolioProject:
        with self._transaction(write=True) as conn:
            if self._workspace_owner(conn, scope, project_id):
                raise PortfolioConflictError("Manage this project in Projects.")
            cursor = conn.execute(
                """UPDATE portfolio_projects
                    SET name = COALESCE(?, name), tracked = COALESCE(?, tracked), focus = COALESCE(?, focus)
                    WHERE partition = ? AND id = ?""",
                (request.name, request.tracked, request.focus, scope, project_id),
            )
            if cursor.rowcount != 1:
                raise PortfolioProjectNotFoundError("Portfolio project was not found.")
            if request.tracked is False:
                conn.execute(
                    "UPDATE portfolio_notion_sources SET refresh_id = NULL WHERE (partition, project_id) = (?, ?)",
                    (scope, project_id),
                )
            self._advance_home_revision(conn, scope)
            return self._read_projects(conn, scope, include_inactive=True, project_id=project_id)[0]

    def acknowledge_shipping(self, scope: PortfolioScope, project_id: str, item_ids: list[str]) -> list[str]:
        accepted = list(dict.fromkeys(item_ids))
        placeholders = ", ".join("?" for _ in accepted)
        with self._transaction(write=True) as conn:
            self._require_project(conn, scope, project_id, tracked=True)
            # Validate saved shipping independently of the read window so delayed retries still work.
            count = conn.execute(
                f"""SELECT COUNT(*) FROM portfolio_items
                    WHERE partition = ? AND project_id = ? AND id IN ({placeholders})
                      AND ((kind = 'release' AND published_at IS NOT NULL)
                        OR (kind = 'pull_request' AND merged_at IS NOT NULL))""",
                (scope, project_id, *accepted),
            ).fetchone()[0]
            if count != len(accepted):
                raise PortfolioAcknowledgementError("Every item must be a published release or merged PR in this project.")
            conn.executemany(
                """INSERT INTO portfolio_acknowledgements(partition, project_id, item_id) VALUES (?, ?, ?)
                    ON CONFLICT(partition, project_id, item_id) DO NOTHING""",
                ((scope, project_id, item_id) for item_id in accepted),
            )
        return accepted

    @staticmethod
    def _require_project(
        conn: sqlite3.Connection, scope: PortfolioScope, project_id: str, *, tracked: bool = False,
    ) -> None:
        if conn.execute(
            "SELECT 1 FROM portfolio_projects WHERE partition = ? AND id = ? AND (NOT ? OR tracked)",
            (scope, project_id, tracked),
        ).fetchone() is None:
            raise PortfolioProjectNotFoundError("Portfolio project not found.")

    @staticmethod
    def _pin_row(conn: sqlite3.Connection, scope: PortfolioScope, pin_id: str) -> sqlite3.Row | None:
        return conn.execute(
            f"SELECT {_PIN_FIELDS} {_PIN_FROM} WHERE p.partition = ? AND p.id = ?", (scope, pin_id),
        ).fetchone()

    def get_pin(self, scope: PortfolioScope, pin_id: str) -> PortfolioPin:
        with self._transaction() as conn:
            row = self._pin_row(conn, scope, pin_id)
            if row is None:
                raise PortfolioPinNotFoundError("Portfolio pin not found.")
            return _pin(dict(row))

    def create_pin(
        self, scope: PortfolioScope, project_id: str, request: PortfolioPinCreate, *, now: datetime,
    ) -> PortfolioPin:
        pin_id = str(request.id)
        digest = _pin_digest(pin_id, project_id, request.item_id, request.text, request.status)
        with self._transaction(write=True) as conn:
            self._require_project(conn, scope, project_id, tracked=bool(self._workspace_owner(conn, scope, project_id)))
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
                return _pin(dict(existing))

            timestamp = _timestamp(now)
            conn.execute(
                """INSERT INTO portfolio_pins(partition, id, project_id, item_id, text, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (scope, pin_id, project_id, request.item_id, request.text, request.status, timestamp, timestamp),
            )
            conn.execute(
                "INSERT INTO portfolio_pin_receipts(partition, id, creation_digest) VALUES (?, ?, ?)",
                (scope, pin_id, digest),
            )
            return _pin(dict(self._pin_row(conn, scope, pin_id)))

    @staticmethod
    def _raise_pin_write_error(conn: sqlite3.Connection, scope: PortfolioScope, pin_id: str) -> None:
        if conn.execute(
            "SELECT 1 FROM portfolio_pins WHERE partition = ? AND id = ?", (scope, pin_id),
        ).fetchone() is None:
            raise PortfolioPinNotFoundError("Portfolio pin not found.")
        raise PortfolioConflictError("Portfolio pin revision changed. Reload pins before saving.")

    def change_pin_lifecycle(
        self, scope: PortfolioScope, project_id: str, pin_id: str, request: PinLifecycleRequest, *, now: datetime,
    ) -> PinLifecycleResult:
        keys = scope, project_id
        with self.project_transaction(*keys, write=True) as conn:
            pin = self._pin_row(conn, scope, pin_id)
            if pin is None or pin["project_id"] != project_id:
                raise PortfolioPinNotFoundError("Portfolio pin not found.")
            if pin["revision"] != request.expected_revision:
                self._raise_pin_write_error(conn, scope, pin_id)
            self._check_home_revision(conn, scope, request.revision)
            current = self._desk_choices(conn, keys)
            if current["revision"] != request.desk_revision:
                raise PortfolioConflictError("Desk changed. Reload the project before saving.")

            if request.action == "complete":
                if pin["status"] == "done":
                    raise PortfolioConflictError("Pin is already complete.")
                placed = conn.execute(
                    """SELECT d.reference_id, d.position FROM portfolio_desk_items d JOIN portfolio_references r
                       ON (r.partition, r.project_id, r.id) = (d.partition, d.project_id, d.reference_id)
                       WHERE (r.partition, r.project_id, r.source_value) = (?, ?, ?) AND r.source_kind = 'pin'""",
                    (*keys, pin_id),
                ).fetchone()
                ref, position = placed if placed else (None, None)
                start = ref is not None and current["start_here_id"] == ref
                waiting = ref is not None and current["waiting_reference_id"] == ref
                if start or waiting:
                    self._clear_pin_roles(conn, keys, start, waiting)
                if placed:
                    # Leave the position vacant. A later Desk write invalidates this receipt.
                    conn.execute(
                        "DELETE FROM portfolio_desk_items WHERE (partition, project_id, reference_id) = (?, ?, ?)",
                        (*keys, ref),
                    )
                    self._advance_desk(conn, keys)
                conn.execute(
                    "INSERT OR REPLACE INTO portfolio_pin_undo VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (scope, pin_id, pin["revision"] + 1, self._desk_choices(conn, keys)["revision"],
                     self._home_revision(conn, scope), pin["status"], ref, position, start, waiting),
                )
                status = "done"
            else:
                saved = conn.execute(
                    """DELETE FROM portfolio_pin_undo WHERE partition = ? AND pin_id = ? AND pin_revision = ?
                       AND desk_revision = ? AND revision = ? RETURNING *""",
                    (scope, pin_id, request.expected_revision, request.desk_revision, request.revision),
                ).fetchone()
                if saved is None or pin["status"] != "done":
                    raise PortfolioConflictError("Pin completion can no longer be undone.")
                status = saved["status"]
                ref = saved["reference_id"]
                if ref is not None:
                    conn.execute("INSERT INTO portfolio_desk_items VALUES (?, ?, ?, ?)", (*keys, ref, saved["position"]))
                    self._advance_desk(conn, keys)
                if saved["was_start"] or saved["was_waiting"]:
                    conn.execute(
                        """UPDATE portfolio_project_choices SET start_here_id = ?, waiting_reference_id = ?
                           WHERE (partition, project_id) = (?, ?)""",
                        (ref if saved["was_start"] else current["start_here_id"],
                         ref if saved["was_waiting"] else current["waiting_reference_id"], *keys),
                    )
                    self._advance_home_revision(conn, scope)
            conn.execute(
                """UPDATE portfolio_pins SET status = ?, updated_at = ?, revision = revision + 1
                   WHERE partition = ? AND id = ?""", (status, _timestamp(now), scope, pin_id),
            )
            return PinLifecycleResult(
                pin=_pin(dict(self._pin_row(conn, scope, pin_id))), desk=self._desk_snapshot(conn, *keys),
            )

    def update_pin(
        self, scope: PortfolioScope, pin_id: str, request: PortfolioPinPatch, *, now: datetime,
    ) -> PortfolioPin:
        with self._transaction(write=True) as conn:
            pin = self._pin_row(conn, scope, pin_id)
            if pin and self._workspace_owner(conn, scope, pin["project_id"]):
                self._require_project(conn, scope, pin["project_id"], tracked=True)
            if request.status == "done":
                raise PortfolioConflictError("Complete the pin with the current Desk and project revisions.")
            # SQLite's integer affinity compares decimal parameters without a Python int64 packing limit.
            updated = conn.execute(
                """UPDATE portfolio_pins SET text = COALESCE(?, text), status = COALESCE(?, status),
                        updated_at = ?, revision = revision + 1
                    WHERE partition = ? AND id = ? AND revision = ?""",
                (request.text, request.status, _timestamp(now), scope, pin_id, str(request.expected_revision)),
            )
            if updated.rowcount != 1:
                self._raise_pin_write_error(conn, scope, pin_id)
            return _pin(dict(self._pin_row(conn, scope, pin_id)))

    def delete_pin(self, scope: PortfolioScope, pin_id: str, expected_revision: int) -> None:
        with self._transaction(write=True) as conn:
            pin = self._pin_row(conn, scope, pin_id)
            if pin and self._workspace_owner(conn, scope, pin["project_id"]):
                self._require_project(conn, scope, pin["project_id"], tracked=True)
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
        self, scope: PortfolioScope, project_id: str, *,
        cursor: str | None, limit: int, status: Literal["next_up"] | None = None,
    ) -> PortfolioPinPage:
        sort_column = "created_at" if status is None else "updated_at"
        where = "p.partition = ? AND p.project_id = ?"
        if status == "next_up":
            where += " AND p.status = 'next_up'"
        parameters = [scope, project_id]
        if cursor is not None:
            try:
                boundary = b64decode(cursor, altchars=b"-_", validate=True).decode("utf-8")
                if status is None:
                    timestamp, pin_id = boundary.split("\n", 1)
                else:
                    decoded = json.loads(boundary)
                    if (
                        not isinstance(decoded, list) or len(decoded) != 5 or decoded[:3] != [scope, project_id, status]
                        or not all(isinstance(part, str) for part in decoded[3:])
                    ):
                        raise ValueError
                    timestamp, pin_id = decoded[3:]
                if datetime.fromisoformat(timestamp).utcoffset() is None or not pin_id:
                    raise ValueError
            except ValueError:
                raise PortfolioPinCursorError("Invalid Portfolio pin cursor.") from None
            where += f" AND (p.{sort_column}, p.id) < (?, ?)"
            parameters.extend((timestamp, pin_id))

        with self._transaction() as conn:
            self._require_project(conn, scope, project_id)
            rows = conn.execute(
                f"""SELECT {_PIN_FIELDS} {_PIN_FROM}
                    WHERE {where} ORDER BY p.{sort_column} DESC, p.id DESC LIMIT ?""",
                (*parameters, limit + 1),
            ).fetchall()

        next_cursor = None
        if len(rows) > limit:
            rows.pop()
            last = rows[-1]
            boundary = (
                f"{last[sort_column]}\n{last['id']}" if status is None
                else json.dumps([scope, project_id, status, last[sort_column], last["id"]])
            )
            next_cursor = urlsafe_b64encode(boundary.encode("utf-8")).decode("ascii")
        return PortfolioPinPage(
            pins=[_pin(dict(row)) for row in rows], next_cursor=next_cursor,
        )

    def resume(self, scope: PortfolioScope) -> PortfolioResume:
        with self._transaction() as conn:
            rows = conn.execute(
                f"""WITH ranked AS (
                        SELECT a.partition, a.id, project.sort_order,
                               COUNT(*) OVER (PARTITION BY a.project_id) AS total,
                               ROW_NUMBER() OVER (
                                   PARTITION BY a.project_id ORDER BY a.updated_at DESC, a.id DESC
                               ) AS rank
                        FROM portfolio_projects project
                        JOIN portfolio_pins a
                            ON (a.partition, a.project_id) = (project.partition, project.id)
                        WHERE project.partition = ? AND project.tracked = 1 AND project.focus = 'active'
                          AND a.status = 'next_up'
                    )
                    SELECT {_PIN_FIELDS}, ranked.total {_PIN_FROM}
                    JOIN ranked ON (ranked.partition, ranked.id) = (p.partition, p.id)
                    WHERE ranked.rank = 1 ORDER BY ranked.sort_order""",
                (scope,),
            ).fetchall()
        projects = []
        for row in rows:
            values = dict(row)
            total = values.pop("total")
            projects.append(PortfolioResumeProject(project_id=values["project_id"], pin=_pin(values), total=total))
        return PortfolioResume(projects=projects)

    def issue_target(self, scope: PortfolioScope, project_id: str, item_id: str) -> IssueTarget:
        # The durable anchor survives removal from the open-work snapshot.
        with self._transaction() as conn:
            row = conn.execute(
                f"""SELECT i.repository_id, i.source_id, i.created_at, i.url, i.title,
                           r.github_id, {_REPOSITORY_LINK_SLUG} AS slug, r.link_revision, r.retry_at
                    FROM portfolio_items i
                    JOIN portfolio_repositories r ON (r.partition, r.id) = (i.partition, i.repository_id)
                    JOIN portfolio_projects p ON (p.partition, p.id) = (i.partition, i.project_id)
                    WHERE (i.partition, i.project_id, i.id) = (?, ?, ?) AND i.kind = 'issue' AND p.tracked""",
                (scope, project_id, item_id),
            ).fetchone()
            generation = archive_generation(conn, scope, project_id)
        if row is None:
            raise PortfolioRepositoryNotFoundError("Tracked issue was not found.")
        if not is_github_item_url(row["url"], row["slug"], "issue"):
            raise PortfolioConflictError("Issue link is unresolved.")
        identity = GitHubItemIdentity("issue", row["source_id"], row["url"], datetime.fromisoformat(row["created_at"]))
        return IssueTarget(
            row["repository_id"], row["github_id"], row["slug"], row["link_revision"],
            int(identity.url.rsplit("/", 1)[1]), identity, row["title"],
            datetime.fromisoformat(row["retry_at"]) if row["retry_at"] else None, generation,
        )

    def refresh_target(
        self, scope: PortfolioScope, repository_id: str, *, include_open_work: bool = True,
    ) -> RefreshTarget:
        with self._transaction() as conn:
            row = conn.execute(
                f"""SELECT {_REPOSITORY_FIELDS}, r.github_id, r.project_id AS owner
                    FROM portfolio_repositories r
                    JOIN portfolio_projects p ON (p.partition, p.id) = (r.partition, r.project_id)
                    WHERE r.partition = ? AND r.id = ? AND p.tracked""",
                (scope, repository_id),
            ).fetchone()
            if row is None:
                raise PortfolioRepositoryNotFoundError("Tracked Portfolio repository was not found.")
            values = dict(row)
            generation = archive_generation(conn, scope, values.pop("owner"))
            github_id = values.pop("github_id")
            if include_open_work:
                previews = self._open_previews(
                    conn, "WHERE p.partition = :scope AND r.id = :repository_id",
                    {"scope": scope, "repository_id": repository_id},
                )
                if repository_id in previews:
                    values["open_work"] = previews[repository_id]
            return RefreshTarget(PortfolioRepository.model_validate(values), github_id, generation)

    def rate_limit_until(self, scope: PortfolioScope) -> datetime | None:
        with self._transaction() as conn:
            retry_at = conn.execute(_PROVIDER_COOLDOWN, {"scope": scope}).fetchone()[0]
            return datetime.fromisoformat(retry_at) if retry_at else None

    def save_refresh(
        self, scope: PortfolioScope, repository_id: str, observation: RefreshObservation, *, generation: int = 0,
    ) -> PortfolioRepository:
        identity = observation.identity
        status, reason, retry_at = observation.status, observation.reason_code, observation.retry_at
        with self._transaction(write=True) as conn:
            row = conn.execute(
                """SELECT project_id, github_id, COALESCE(canonical_slug, enrollment_slug) AS full_name
                    FROM portfolio_repositories WHERE partition = ? AND id = ?""",
                (scope, repository_id),
            ).fetchone()
            if (row is None or archive_generation(conn, scope, row["project_id"]) != generation
                    or not conn.execute("SELECT 1 FROM portfolio_projects WHERE partition=? AND id=? AND tracked",
                                        (scope, row["project_id"])).fetchone()):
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
                # Check the canonical URL after applying any verified repository rename.
                written = conn.executemany(
                    f"""INSERT INTO portfolio_items(
                        partition, id, project_id, repository_id, kind, source_id, title, url,
                        created_at, published_at, merged_at, closed_at, prerelease, routine
                    )
                    SELECT :scope, :id, :project_id, :repository_id, :kind, :source_id, :title, :url,
                        :created_at, :published_at, :merged_at, :closed_at, :prerelease, :routine
                    WHERE :kind != 'pull_request' OR NOT EXISTS ({_ANCHOR_URL_CONFLICT})
                    ON CONFLICT(partition, repository_id, kind, source_id) DO UPDATE SET
                        title = excluded.title, url = excluded.url, created_at = excluded.created_at,
                        published_at = excluded.published_at,
                        merged_at = COALESCE(excluded.merged_at, portfolio_items.merged_at),
                        closed_at = COALESCE(excluded.closed_at, portfolio_items.closed_at),
                        prerelease = excluded.prerelease, routine = excluded.routine
                    WHERE portfolio_items.kind != 'pull_request'
                       OR (portfolio_items.created_at = excluded.created_at AND portfolio_items.url = excluded.url)""",
                    (
                        {
                            "scope": scope, "id": str(uuid4()), "project_id": row["project_id"],
                            "repository_id": repository_id, "kind": item.kind, "source_id": item.source_id,
                            "title": item.title, "url": item.url, "created_at": _timestamp(item.created_at),
                            "published_at": _timestamp(item.published_at), "merged_at": _timestamp(item.merged_at),
                            "closed_at": _timestamp(item.closed_at), "prerelease": item.prerelease, "routine": item.routine,
                        }
                        for item in observation.items
                    ),
                ).rowcount
                if written < len(observation.items):
                    # Only the original PR can carry forward saved terminal events.
                    status = "partial" if written > 0 or observation.usable_empty_feed else "failed"
                    if reason in ("observed", "page_limit"):
                        reason = "invalid_response"
                        retry_at = observation.observed_at + timedelta(minutes=2)

            observed_at = _timestamp(observation.observed_at)
            # A skipped open feed can retain its attempt time while the repository's effective slug changes.
            conn.execute(
                f"""UPDATE portfolio_repositories AS r SET
                    link_revision = link_revision + (({_REPOSITORY_LINK_SLUG}) IS NOT (
                        CASE WHEN NOT COALESCE(:links_blocked, r.links_blocked)
                            THEN COALESCE(:canonical_slug, r.canonical_slug, r.enrollment_slug) END
                    )),
                    github_id = COALESCE(:github_id, github_id),
                    canonical_slug = COALESCE(:canonical_slug, canonical_slug),
                    links_blocked = COALESCE(:links_blocked, links_blocked),
                    status = :status, reason_code = :reason, retry_at = :retry_at, last_attempt_at = :attempted_at,
                    last_usable_at = COALESCE(:usable_at, last_usable_at),
                    last_complete_at = COALESCE(:complete_at, last_complete_at)
                WHERE partition = :scope AND id = :repository_id""",
                {
                    "github_id": identity.github_id if identity else None,
                    "canonical_slug": identity.full_name if identity else None,
                    "links_blocked": links_blocked,
                    "status": status, "reason": reason, "retry_at": _timestamp(retry_at),
                    "attempted_at": _timestamp(observation.attempted_at),
                    "usable_at": observed_at if status != "failed" else None,
                    "complete_at": observed_at if status == "complete" else None,
                    "scope": scope, "repository_id": repository_id,
                },
            )
            for feed in observation.open_feeds:
                if identity is None:
                    feed = replace(
                        feed, status="failed", items=(),
                        reason_code=feed.reason_code if feed.reason_code == "rate_limited" else reason,
                        retry_at=feed.retry_at if feed.reason_code == "rate_limited" else retry_at,
                    )
                self._save_open_feed(conn, scope, row["project_id"], repository_id, feed)

            saved = dict(conn.execute(
                f"SELECT {_REPOSITORY_FIELDS} FROM portfolio_repositories r WHERE r.partition = ? AND r.id = ?",
                (scope, repository_id),
            ).fetchone())
            previews = self._open_previews(
                conn, "WHERE p.partition = :scope AND p.id = :project_id",
                {"scope": scope, "project_id": row["project_id"]},
            )
            if repository_id in previews:
                saved["open_work"] = previews[repository_id]
            return PortfolioRepository.model_validate(saved)

    @classmethod
    def _save_open_feed(
        cls, conn: sqlite3.Connection, scope: PortfolioScope, project_id: str, repository_id: str,
        feed: OpenFeedObservation,
    ) -> None:
        keys = (scope, repository_id, feed.kind)
        verified = []
        for item in feed.items:
            anchor = item.anchor
            match = conn.execute(
                """SELECT i.source_id FROM portfolio_open_work w
                    JOIN portfolio_items i ON (i.partition, i.id) = (w.partition, w.item_id)
                    WHERE (w.partition, w.repository_id, w.kind, w.number) = (?, ?, ?, ?)""",
                (*keys, item.number),
            ).fetchone()
            if match is not None and match["source_id"] != anchor.source_id:
                continue
            saved = conn.execute(
                f"""INSERT INTO portfolio_items(
                    partition, id, project_id, repository_id, kind, source_id, title, url, created_at
                )
                SELECT :scope, :id, :project_id, :repository_id, :kind, :source_id, :title, :url, :created_at
                WHERE NOT EXISTS ({_ANCHOR_URL_CONFLICT})
                ON CONFLICT(partition, repository_id, kind, source_id) DO UPDATE SET title = excluded.title
                WHERE portfolio_items.created_at = excluded.created_at AND portfolio_items.url = excluded.url
                RETURNING id""",
                {
                    "scope": scope, "id": str(uuid4()), "project_id": project_id,
                    "repository_id": repository_id, "kind": feed.kind, "source_id": anchor.source_id,
                    "title": anchor.title, "url": anchor.url, "created_at": _timestamp(anchor.created_at),
                },
            ).fetchone()
            if saved is not None:
                verified.append((saved["id"], item))

        if len(verified) != len(feed.items):
            feed = replace(
                feed, status="partial" if verified else "failed",
                reason_code="invalid_response" if feed.reason_code in {"observed", "page_limit"} else feed.reason_code,
                retry_at=feed.retry_at or feed.observed_at + timedelta(minutes=2),
            )
        if feed.status == "complete":
            conn.execute(
                "DELETE FROM portfolio_open_work WHERE (partition, repository_id, kind) = (?, ?, ?)", keys,
            )
        elif feed.status == "partial":
            conn.execute(
                "UPDATE portfolio_open_work SET confirmed = 0 WHERE (partition, repository_id, kind) = (?, ?, ?)",
                keys,
            )
        conn.executemany(
            """INSERT INTO portfolio_open_work(partition, project_id, repository_id, kind, item_id,
                    number, updated_at, draft, confirmed)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
                ON CONFLICT(partition, item_id) DO UPDATE SET
                    updated_at = excluded.updated_at, draft = excluded.draft, confirmed = 1""",
            (
                (scope, project_id, repository_id, feed.kind, item_id, item.number, _timestamp(item.updated_at), item.draft)
                for item_id, item in verified
            ),
        )
        cls._save_open_coverage(
            conn, keys, status=feed.status, reason=feed.reason_code, attempt=feed.attempted_at,
            usable=feed.observed_at if feed.status != "failed" else None,
            complete=feed.observed_at if feed.status == "complete" else None, retry=feed.retry_at,
        )

    @staticmethod
    def _save_open_coverage(
        conn: sqlite3.Connection, keys: tuple[PortfolioScope, str, GitHubOpenKind], *,
        status: str, reason: str, attempt: datetime, usable: datetime | None,
        complete: datetime | None, retry: datetime | None,
    ) -> None:
        conn.execute(
            """INSERT INTO portfolio_open_feeds(partition, repository_id, kind, status, reason_code, last_attempt_at,
                    last_usable_at, last_complete_at, retry_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(partition, repository_id, kind) DO UPDATE SET status = excluded.status,
                    reason_code = excluded.reason_code, last_attempt_at = excluded.last_attempt_at,
                    last_usable_at = COALESCE(excluded.last_usable_at, portfolio_open_feeds.last_usable_at),
                    last_complete_at = COALESCE(excluded.last_complete_at, portfolio_open_feeds.last_complete_at),
                    retry_at = excluded.retry_at""",
            (*keys, status, reason, _timestamp(attempt), _timestamp(usable), _timestamp(complete), _timestamp(retry)),
        )

    def prepare_workspace(self, recovery, *, demo=False):
        from core.portfolio.migration import prepare_workspace
        prepare_workspace(self, recovery, demo=demo)

    def seed_synthetic(self, now: datetime) -> None:
        """Add sandbox fixtures once per enrollment, preserving local changes and dates."""
        fixtures = build_portfolio("sandbox", clock=lambda: now)
        with self._transaction(write=True) as conn:
            if validate_workspace(conn) and conn.execute(
                "SELECT 1 FROM workspace_projects WHERE partition='sandbox'"
            ).fetchone():
                return
            for project in fixtures.projects:
                (repo,) = project.repositories
                existing = conn.execute(
                    """SELECT id, project_id FROM portfolio_repositories
                        WHERE partition = 'sandbox' AND enrollment_slug = ?""",
                    (repo.full_name,),
                ).fetchone()
                if existing is not None:
                    if (existing["id"], existing["project_id"]) == (repo.id, project.id):
                        self._seed_open_work(conn, project.id, repo)
                    continue
                self._insert_project(conn, "sandbox", project.id, project.name, focus=project.focus)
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
                        created_at, published_at, merged_at, closed_at, routine
                    ) VALUES ('sandbox', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        (item.id, project.id, item.repository_id, item.kind, item.id, item.title, item.url,
                         _timestamp(item.created_at), _timestamp(item.published_at),
                         _timestamp(item.merged_at), _timestamp(item.closed_at), item.routine)
                        for item in project.items
                    ),
                )
                self._seed_open_work(conn, project.id, repo)

    @classmethod
    def _seed_open_work(cls, conn: sqlite3.Connection, project_id: str, repository: PortfolioRepository) -> None:
        for kind, preview in repository.open_work.items():
            coverage = preview.coverage
            keys = ("sandbox", repository.id, kind)
            if coverage.last_attempt_at is None or conn.execute(
                "SELECT 1 FROM portfolio_open_feeds WHERE (partition, repository_id, kind) = (?, ?, ?)", keys,
            ).fetchone() is not None:
                continue
            for item in preview.items:
                conn.execute(
                    """INSERT INTO portfolio_items(partition, id, project_id, repository_id, kind, source_id,
                            title, url, created_at) VALUES ('sandbox', ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (item.id, project_id, repository.id, kind, item.id, item.title, item.url,
                     _timestamp(item.updated_at)),
                )
                conn.execute(
                    """INSERT INTO portfolio_open_work(partition, project_id, repository_id, kind, item_id,
                            number, updated_at, draft, confirmed) VALUES ('sandbox', ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (project_id, repository.id, kind, item.id, item.number, _timestamp(item.updated_at),
                     item.draft, item.confirmed),
                )
            cls._save_open_coverage(
                conn, keys, status=coverage.status, reason=coverage.reason_code, attempt=coverage.last_attempt_at,
                usable=coverage.last_usable_at, complete=coverage.last_complete_at, retry=coverage.retry_at,
            )
