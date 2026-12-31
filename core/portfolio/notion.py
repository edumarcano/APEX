"""Project-scoped Notion snapshots. Only an explicit refresh uses the network."""

import sqlite3
from hashlib import sha256
from typing import Literal
from uuid import uuid4

from pydantic import Field, field_validator

from core.portfolio.demo import utc_now
from core.portfolio.models import PortfolioScope
from core.portfolio.notion_client import NotionClient, NotionError, NotionNote, NotionPage, PageText, normalize_page_id
from core.portfolio.project_choices import LinkSource, ProjectContract
from core.portfolio.store import PortfolioConflictError, PortfolioReferenceNotFoundError, PortfolioStore

Keys = tuple[PortfolioScope, str]
_MAX_DECISIONS = 256


class NotionMapping(ProjectContract):
    page_url: str = Field(max_length=2048)

    @field_validator("page_url")
    @classmethod
    def validate_url(cls, value: str) -> str:
        normalize_page_id(value)
        return value


class NotionDecision(ProjectContract):
    version: str = Field(min_length=1, max_length=128)


class Page(ProjectContract):
    id: str
    title: str
    url: str


class Source(Page):
    generation: str


class PendingNote(Page):
    preview: str
    version: str


class NotionSnapshot(ProjectContract):
    configured: bool
    source: Source | None = None
    last_success_at: str | None = None
    status: Literal["unlinked", "ready", "offline", "denied", "unconfigured", "limited", "error"] = "unlinked"
    notes: list[PendingNote] = Field(default_factory=list)
    truncated: bool = False


def _url(page_id: str) -> str:
    return f"https://www.notion.so/{page_id}"


def _source(conn: sqlite3.Connection, keys: Keys) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT * FROM portfolio_notion_sources WHERE (partition, project_id) = (?, ?)", keys,
    ).fetchone()


def _require_source(conn: sqlite3.Connection, keys: Keys, generation: str) -> sqlite3.Row:
    source = _source(conn, keys)
    if not source or source["generation"] != generation:
        raise PortfolioConflictError("Notion source changed.")
    return source


def _clear_pending(conn: sqlite3.Connection, keys: Keys) -> None:
    conn.execute(
        "DELETE FROM portfolio_notion_notes WHERE (partition, project_id) = (?, ?) AND state = 'pending'", keys,
    )


def _already_saved(conn: sqlite3.Connection, keys: Keys, note_id: str) -> bool:
    for (locator,) in conn.execute(
        "SELECT source_value FROM portfolio_references WHERE (partition, project_id) = (?, ?) AND source_kind = 'link'",
        keys,
    ):
        try:
            if normalize_page_id(locator) == note_id:
                return True
        except ValueError:
            continue
    return False


def _synthetic_page(page_id: str) -> NotionPage:
    note_id = sha256(page_id.encode()).hexdigest()[:32]
    return NotionPage(page_id, "Project notebook", (
        NotionNote(note_id, "Review checklist", "Check the release notes and confirm the next milestone.", "sample"),
    ), False)


class NotionService:
    def __init__(self, store: PortfolioStore, token: str | None):
        self.store = store
        self.client = NotionClient(token) if token and token.strip() else None
        if self.client is None:
            store.clear_notion_credentials_cache()

    def _configured(self, keys: Keys) -> bool:
        return keys[0] == "sandbox" or self.client is not None

    def _snapshot(self, conn: sqlite3.Connection, keys: Keys) -> NotionSnapshot:
        source = _source(conn, keys)
        configured = self._configured(keys)
        if source is None:
            return NotionSnapshot(configured=configured)
        rows = self.store.pending_notion_notes(conn, keys)
        page_id = source["page_id"]
        return NotionSnapshot(
            configured=configured,
            source=Source(id=page_id, title=source["title"], url=_url(page_id), generation=source["generation"]),
            status="ready" if configured and source["status"] == "unconfigured" else source["status"],
            last_success_at=source["last_success_at"], truncated=source["truncated"],
            notes=[PendingNote(id=row["id"], title=row["title"], url=_url(row["id"]),
                               preview=row["preview"], version=row["version"]) for row in rows],
        )

    def read(self, keys: Keys) -> NotionSnapshot:
        with self.store.project_transaction(*keys) as conn:
            return self._snapshot(conn, keys)

    def preview(self, keys: Keys, reference_id: str, revision: int) -> PageText:
        def target() -> str:
            snapshot = self.store.read_references(*keys)
            if snapshot.revision != revision:
                raise PortfolioConflictError("Library changed.")
            ref = next((r for r in snapshot.references if r.id == reference_id), None)
            if ref and isinstance(ref.source, LinkSource):
                try:
                    return normalize_page_id(ref.source.locator)
                except ValueError:
                    pass
            raise PortfolioReferenceNotFoundError("Notion page link unavailable.")

        page_id = target()
        if keys[0] == "sandbox":
            return PageText("Project notebook", (
                ("heading_2", "Review checklist"),
                ("paragraph", "Check the release notes and confirm the next milestone."),
            ), False)
        if self.client is None:
            raise NotionError("offline")
        page = self.client.read(page_id, text_only=True)
        # Never hold the store during network I/O or return a removed or replaced source.
        if target() != page_id:
            raise PortfolioConflictError("Library changed.")
        return page

    def map_page(self, keys: Keys, page_url: str) -> NotionSnapshot:
        page_id = normalize_page_id(page_url)
        with self.store.project_transaction(*keys, write=True) as conn:
            if _source(conn, keys):
                raise PortfolioConflictError("A Notion source is already connected.")
            conn.execute(
                """INSERT INTO portfolio_notion_sources(partition, project_id, page_id, generation, status)
                   VALUES (?, ?, ?, ?, ?)""",
                (*keys, page_id, uuid4().hex, "ready" if self._configured(keys) else "unconfigured"),
            )
            return self._snapshot(conn, keys)

    def disconnect(self, keys: Keys, generation: str) -> NotionSnapshot:
        with self.store.project_transaction(*keys, write=True) as conn:
            _require_source(conn, keys, generation)
            conn.execute("DELETE FROM portfolio_notion_sources WHERE (partition, project_id) = (?, ?)", keys)
            return self._snapshot(conn, keys)

    def refresh(self, keys: Keys, generation: str) -> NotionSnapshot:
        # Reserve this read without holding SQLite or the store lock during network I/O.
        refresh_id = uuid4().hex
        with self.store.project_transaction(*keys, write=True) as conn:
            source = _require_source(conn, keys, generation)
            if not self._configured(keys):
                return self._snapshot(conn, keys)
            conn.execute(
                "UPDATE portfolio_notion_sources SET refresh_id = ? WHERE (partition, project_id) = (?, ?)",
                (refresh_id, *keys),
            )
        page_id = source["page_id"]
        try:
            if keys[0] == "sandbox":
                page = _synthetic_page(page_id)
            else:
                assert self.client is not None
                page = self.client.read(page_id)
            if page.id != page_id:
                raise NotionError("error")
            status = "ready"
        except NotionError as exc:
            if exc.status == "denied":
                self.store.deny_notion_access(*keys, generation)
                with self.store.project_transaction(*keys) as conn:
                    _require_source(conn, keys, generation)
                    return self._snapshot(conn, keys)
            page = None
            status = exc.status

        with self.store.project_transaction(*keys, write=True) as conn:
            changed = conn.execute(
                """UPDATE portfolio_notion_sources SET status = ?, refresh_id = NULL
                   WHERE (partition, project_id, refresh_id) = (?, ?, ?)""",
                (status, *keys, refresh_id),
            )
            if not changed.rowcount:
                raise PortfolioConflictError("Notion source or refresh changed.")
            if page:
                self._replace_pending(conn, keys, source["generation"], page)
            return self._snapshot(conn, keys)

    @staticmethod
    def _replace_pending(conn: sqlite3.Connection, keys: Keys, generation: str, page: NotionPage) -> None:
        _clear_pending(conn, keys)
        conn.execute(
            """UPDATE portfolio_notion_sources SET title = ?, last_success_at = ?, truncated = ?
               WHERE (partition, project_id) = (?, ?)""",
            (page.title[:512], utc_now().isoformat(), page.truncated, *keys),
        )
        # Bind decisions to this mapping even after disconnecting and relinking the same page.
        conn.executemany(
            """INSERT INTO portfolio_notion_notes VALUES (?, ?, ?, ?, 'pending', ?, ?)
               ON CONFLICT(partition, project_id, id) DO UPDATE SET
                   state = 'pending', version = excluded.version, title = excluded.title, preview = excluded.preview
               WHERE state = 'dismissed' AND version != excluded.version""",
            ((*keys, note.id, sha256(f"{generation}:{note.id}:{note.version}".encode()).hexdigest(),
              note.title[:512].strip() or "Untitled", note.preview) for note in page.notes),
        )

    def decide(self, keys: Keys, note_id: str, version: str, action: Literal["keep", "dismiss"]) -> NotionSnapshot:
        with self.store.project_transaction(*keys, write=True) as conn:
            note = conn.execute(
                """SELECT title FROM portfolio_notion_notes
                   WHERE (partition, project_id, id, version) = (?, ?, ?, ?) AND state = 'pending'""",
                (*keys, note_id, version),
            ).fetchone()
            if not note:
                raise PortfolioConflictError("This note is no longer pending at that version.")
            if action == "keep" and not _already_saved(conn, keys, note_id):
                self.store.insert_project_link(conn, *keys, note["title"], _url(note_id))
            # A fresh rowid orders receipts by decision time, independent of first discovery.
            conn.execute(
                """INSERT OR REPLACE INTO portfolio_notion_notes
                   (partition, project_id, id, version, state) VALUES (?, ?, ?, ?, ?)""",
                (*keys, note_id, version, "kept" if action == "keep" else "dismissed"),
            )
            conn.execute(
                """DELETE FROM portfolio_notion_notes WHERE rowid IN (
                       SELECT rowid FROM portfolio_notion_notes WHERE (partition, project_id) = (?, ?)
                       AND state != 'pending' ORDER BY rowid DESC LIMIT -1 OFFSET ?)""", (*keys, _MAX_DECISIONS),
            )
            return self._snapshot(conn, keys)
