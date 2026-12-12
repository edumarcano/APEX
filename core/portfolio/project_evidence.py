"""Resolve explicitly selected evidence from one tracked project."""

import json
import sqlite3
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from threading import Event
from typing import Literal
from urllib.parse import urlsplit

from clients.github_client import is_github_item_url
from core.portfolio.models import PortfolioMode, PortfolioScope
from core.portfolio.notion import NotionService
from core.portfolio.notion_client import normalize_page_id
from core.portfolio.project_choices import LinkSource, ProjectContract
from core.portfolio.service import PortfolioRefreshService
from core.portfolio.store import PortfolioStore

Kind = Literal["pin", "github", "notion", "link", "waiting"]
MAX_SOURCES = 6
MAX_EXCERPT = 1200


class Candidate(ProjectContract):
    key: str
    title: str
    kind: Kind
    remote: bool
    location: str | None = None


class Evidence(ProjectContract):
    id: str
    title: str
    excerpt: str
    url: str | None
    kind: Kind


@dataclass(frozen=True)
class _Source:
    candidate: Candidate
    text: str
    url: str | None
    remote_id: str | None


def _scope(mode: PortfolioMode) -> PortfolioScope:
    return "production" if mode == "production" else "sandbox"


def _cached_work(row: sqlite3.Row) -> str:
    for field, label in (("published_at", "Release published"), ("merged_at", "Pull request merged")):
        if row[field]:
            return f"{label} {row[field]}: {row['title']}"
    closed = datetime.fromisoformat(row["closed_at"]) if row["closed_at"] else None
    updated = datetime.fromisoformat(row["updated_at"]) if row["updated_at"] else None
    if closed and (not updated or closed > updated):
        return f"Pull request closed {row['closed_at']}: {row['title']}"
    if row["confirmed"] and updated and (not closed or updated > closed):
        label = "Draft pull request" if row["draft"] else "Open pull request"
        return f"{label} in cached results, last updated {row['updated_at']}: {row['title']}"
    return f"Pull request, current status unknown: {row['title']}"


def _sources(store: PortfolioStore, mode: PortfolioMode, project_id: str) -> list[_Source]:
    keys = (_scope(mode), project_id)
    sources = []
    targets = {}

    def add(kind: Kind, version: tuple, title: str, text: str, url: str | None = None,
            remote_id: str | None = None) -> _Source:
        digest = sha256(json.dumps([mode, project_id, kind, version]).encode()).hexdigest()
        location = urlsplit(url)._replace(query="", fragment="").geturl() if url and remote_id else None
        candidate = Candidate(key=digest, title=title, kind=kind, remote=remote_id is not None, location=location)
        source = _Source(candidate, text, url, remote_id)
        sources.append(source)
        return source

    with store.project_transaction(*keys) as conn:
        for row in conn.execute(
            """SELECT waiting_reason, waiting_reference_id FROM portfolio_project_choices
               WHERE (partition, project_id) = (?, ?) AND waiting_reason IS NOT NULL""", keys,
        ):
            add("waiting", tuple(row), "Waiting", row["waiting_reason"])
        for row in conn.execute(
            """SELECT id, revision, text, status FROM portfolio_pins
               WHERE (partition, project_id) = (?, ?) ORDER BY updated_at DESC, id""", keys,
        ):
            status = {"note": "Note", "next_up": "Next up", "done": "Done"}[row["status"]]
            targets["pin", row["id"]] = add("pin", tuple(row), row["text"][:120], f"{status}: {row['text']}")
        for row in conn.execute(
            """SELECT i.*, r.link_revision, r.github_id,
                      CASE WHEN NOT r.links_blocked THEN COALESCE(r.canonical_slug, r.enrollment_slug) END AS slug,
                      w.updated_at, w.confirmed, w.draft
               FROM portfolio_items i
               JOIN portfolio_repositories r ON (r.partition, r.id) = (i.partition, i.repository_id)
               LEFT JOIN portfolio_open_work w ON (w.partition, w.item_id) = (i.partition, i.id)
               WHERE (i.partition, i.project_id) = (?, ?) ORDER BY i.created_at DESC, i.id""", keys,
        ):
            url = row["url"] if is_github_item_url(row["url"], row["slug"], row["kind"]) else None
            issue = row["kind"] == "issue"
            if issue and not url:
                continue
            targets["github", row["id"]] = add(
                "github", tuple(row), row["title"], "" if issue else _cached_work(row), url, row["id"] if issue else None,
            )
        for row in conn.execute(
            """SELECT id, title, source_kind, source_value FROM portfolio_references
               WHERE (partition, project_id) = (?, ?) AND source_kind != 'local_file' ORDER BY title, id""", keys,
        ):
            kind, value, title = row["source_kind"], row["source_value"], row["title"]
            if kind != "link":
                target = targets.get((kind, value))
                if target and title != target.candidate.title:
                    add(target.candidate.kind, (*row, target.candidate.key), title, target.text,
                        target.url, target.remote_id)
                continue
            url = LinkSource(kind="link", locator=value).url
            try:
                page_id = normalize_page_id(value)
            except ValueError:
                add("link", tuple(row), title, title, url)
            else:
                add("notion", tuple(row), title, title, url, page_id)
    return sources


def candidates(store: PortfolioStore, mode: PortfolioMode, project_id: str) -> list[Candidate]:
    return [source.candidate for source in _sources(store, mode, project_id)]


def resolve(
    store: PortfolioStore, mode: PortfolioMode, project_id: str, keys: list[str],
    refresh: PortfolioRefreshService, notion: NotionService,
    cancelled: Event | None = None,
) -> list[Evidence]:
    if not 1 <= len(keys) <= MAX_SOURCES or len(set(keys)) != len(keys):
        raise ValueError("Select one to six distinct sources.")
    available = {source.candidate.key: source for source in _sources(store, mode, project_id)}
    if any(key not in available for key in keys):
        raise ValueError("Project evidence changed. Reload sources.")

    evidence = []
    # Saved references can point to the same issue or page as another selection.
    issues = {}
    pages = {}
    for index, key in enumerate(keys, 1):
        if cancelled is not None and cancelled.is_set():
            raise ValueError("Preview cancelled.")
        source = available[key]
        candidate = source.candidate
        title, text, more = candidate.title, source.text, False
        if source.remote_id and candidate.kind == "github":
            if source.remote_id not in issues:
                issues[source.remote_id] = refresh.issue(mode, project_id, source.remote_id)
            issue = issues[source.remote_id]
            title = issue.title
            details = [f"Issue #{issue.number} ({issue.state})"]
            if issue.milestone:
                details.append(f"Milestone: {issue.milestone}")
            if issue.labels:
                details.append("Labels: " + ", ".join(issue.labels))
            text = "\n".join([*details, issue.body]).strip()
        elif source.remote_id and candidate.kind == "notion":
            if source.remote_id not in pages:
                pages[source.remote_id] = notion.read_text(_scope(mode), source.remote_id)
            text, more = pages[source.remote_id]
        if more or len(text) > MAX_EXCERPT:
            marker = " [truncated]"
            text = text[:MAX_EXCERPT - len(marker)] + marker
        evidence.append(Evidence(id=f"S{index}", title=title, excerpt=text, url=source.url, kind=candidate.kind))
    return evidence
