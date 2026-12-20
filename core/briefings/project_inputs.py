"""Collect saved briefing citations from the same cache exports as Lynx."""

import sqlite3
from datetime import datetime
from functools import partial

from core.briefings.daily_inputs import _content_hash
from core.briefings.models import NORMALIZATION_VERSION, BriefingCoverage, BriefingEvidence
from core.portfolio import lynx
from core.portfolio.store import PortfolioStoreError
from core.project_scope import ProjectAccess

_MAX_DETAIL_PROJECTS = 8


def _desk_items(snapshot: dict) -> list[dict]:
    items = {
        item["item_id"]: dict(item, position=index)
        for index, item in enumerate(snapshot["queue"], 1)
    }
    for role in ("start_here", "waiting"):
        if item := snapshot[role]:
            row = items.setdefault(item["item_id"], item.copy())
            row[role] = True
            if role == "waiting":
                row["waiting_reason"] = snapshot["waiting_reason"]
    queue = sorted(items.values(), key=lambda row: not (row.get("start_here") or row.get("waiting")))
    return queue + snapshot["pins"]


def _description(project: dict, item: dict) -> str:
    name = project["name"]
    if item["kind"] == "project":
        bucket = project["bucket"].replace("_", " ")
        if project["focus_order"] is not None:
            bucket += f" #{project['focus_order'] + 1}"
        return (
            f"{name} ({bucket}). "
            f"Confirmed open issues: {project['confirmed_open_issues']}. "
            f"Confirmed open pull requests: {project['confirmed_open_pull_requests']}."
        )
    parts = [name, item.get("title") or item["text"]]
    if item.get("start_here"):
        parts.append("Start here")
    if item.get("waiting"):
        parts.append("Waiting: " + (item["waiting_reason"] or "reason unspecified"))
    for key in (
        "position", "source", "item_kind", "status", "state",
        "created_at", "merged_at", "closed_at", "published_at",
    ):
        if item.get(key) is not None:
            parts.append(f"{key.replace('_', ' ')}: {item[key]}")
    return " | ".join(parts)


def project_inputs(
    access: ProjectAccess, now: datetime,
) -> tuple[list[BriefingCoverage], list[BriefingEvidence]]:
    """Bound detail reads independently of the saved snapshot and model budgets."""
    coverage, evidence = [], []
    try:
        snapshot = lynx.list_portfolio_projects(access)
    except (sqlite3.Error, PortfolioStoreError):
        snapshot = {"available": False}
    projects = snapshot.get("projects", [])
    sources = (
        ("projects", "Tracked project summaries", None),
        ("desk", "Cached Desk roles, queue and open pins", lynx.get_project_desk),
        ("library", "Cached Library references and GitHub items", partial(lynx.search_project_library, query="")),
        ("activity", "Cached recent project Activity", lynx.get_project_activity),
    )
    for source, scope, read in sources:
        targets = projects[:_MAX_DETAIL_PROJECTS] if read else projects
        truncated = snapshot.get("truncated", False) or len(targets) < len(projects)
        missing = 0
        window = {}
        for index, project in enumerate(targets):
            project_id = project["project_id"]
            if read is None:
                items = [{"kind": "project", "item_id": project_id}]
            else:
                try:
                    result = read(access, project_id=project_id)
                except PermissionError:
                    # An All projects member may have disappeared between cache reads.
                    access.validate()
                    if access.scope.project_id:
                        raise
                    missing += 1
                    continue
                except (sqlite3.Error, PortfolioStoreError):
                    missing += 1
                    continue
                if result.get("available") is False:
                    missing += 1
                    continue
                truncated |= result["truncated"]
                if source == "activity":
                    window = {key: result[key] for key in ("window_start", "window_end")}
                items = _desk_items(result) if source == "desk" else result["items"]
            for rank, item in enumerate(items):
                if item.get("available") is False or (
                    read and not (item.get("title") or item.get("text"))
                ):
                    truncated = True
                    continue
                kind, item_id = item["kind"], item["item_id"]
                content = _description(project, item)
                encoded = content.encode()
                truncated |= bool(item.get("truncated")) or len(encoded) > 2000
                # Interleave projects and sources before a long queue consumes the budget.
                priority = 100 - index if not read else max(0, 90 - 10 * rank - index)
                evidence.append(BriefingEvidence(
                    source=source, source_id=f"{project_id}:{kind}:{item_id}",
                    project_id=project_id, item_kind=kind, item_id=item_id,
                    observed_at=now, trust="observed", selection_priority=priority,
                    content=encoded[:2000].decode(errors="ignore"),
                    semantic_fingerprint=_content_hash(content), normalization_version=NORMALIZATION_VERSION,
                ))
        unavailable = snapshot.get("available") is False or (missing > 0 and missing == len(targets))
        coverage.append(BriefingCoverage(
            source=source, scope=scope, scope_key=f"{access.key}:cache-v1",
            normalization_version=NORMALIZATION_VERSION, observed_at=now, **window,
            status="unavailable" if unavailable else "partial" if truncated or missing else "complete",
            truncated=truncated, reason="Project cache unavailable" if unavailable or missing else None,
        ))
    return coverage, evidence
