"""Read-only, project-scoped evidence for Lynx. Search only the exported fields."""

import json
import re
import sqlite3
from collections import defaultdict
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from itertools import islice

from core.agent.types import ProjectSource
from core.portfolio.demo import utc_now
from core.portfolio.models import portfolio_window
from core.portfolio.store import (
    _GITHUB_FIELDS,
    _GITHUB_JOINS,
    _REFERENCE_ROWS,
    _VISIBLE_EVENTS,
    PortfolioProjectNotFoundError,
    PortfolioStore,
)
from core.project_scope import ProjectAccess

_LIMIT = 25
_SOURCE_LIMIT = 32


def merge_sources(*groups: list[ProjectSource]) -> list[ProjectSource]:
    unique = {}
    for group in groups:
        for source in group:
            unique.setdefault((source.project_id, source.item_kind, source.item_id), source)
            if len(unique) == _SOURCE_LIMIT:
                return list(unique.values())
    return list(unique.values())


def project_sources(name: str, result: object) -> list[ProjectSource]:
    """Project only complete, returned records. Never parse previews or call arguments."""
    if not isinstance(result, dict) or result.get("available") is False or "error" in result:
        return []
    summary = name in ("list_projects", "read_desk", "read_activity")
    if name == "list_projects":
        rows = result.get("projects", [])
    elif name == "search_library":
        rows = result.get("items", [])
    elif name in ("read_desk", "read_activity", "read_item"):
        rows = [result]
    else:
        return []

    sources = []
    for row in rows:
        pid = row.get("project_id")
        if not pid or row.get("available") is False:
            continue
        if summary:
            kind, item_id = "project", pid
            label = row.get("name") or "Project"
            if not re.fullmatch(r"[\w -]{1,80}", label) or not label.strip():
                label = "Project"
        else:
            kind, item_id = row.get("kind"), row.get("item_id")
            if not row.get("available") or not item_id or kind not in _DETAIL:
                continue
            # Pin text, titles, paths and search excerpts stay in provider history.
            label = {"pin": "Pin", "reference": "Saved reference", "github": "GitHub item"}[kind]
            if kind == "github" and isinstance(row.get("number"), int):
                label += f" #{row['number']}"
        sources.append(ProjectSource(project_id=pid, item_kind=kind, item_id=item_id, label=label))
    return sources


# Even a single entry can exceed the budget after Unicode escaping.
def _shorten(item: dict) -> None:
    for key, value in list(item.items()):
        if isinstance(value, dict):
            _shorten(value)
        elif isinstance(value, list):
            for entry in value:
                _shorten(entry)
        elif key == "url" and len(value) > 512:
            del item[key]
            item["truncated"] = True
        elif key in ("name", "title", "text", "excerpt", "waiting_reason") and value and len(value) > 64:
            item["truncated"] = True
            item[key] = value[:63] + "\u2026"


def _bounded(**result) -> dict:
    """Keep whole citations within the native capability's serialized output budget."""
    lists = [value for value in result.values() if isinstance(value, list)]
    if lists:
        result["truncated"] = any(len(items) > _LIMIT for items in lists)
    for items in lists:
        del items[_LIMIT:]
    while len(json.dumps(result)) > 8_000:
        result["truncated"] = True
        longest = max(lists, key=len, default=None)
        if longest and len(longest) > 1:
            longest.pop()
            continue
        _shorten(result)
        if len(json.dumps(result)) <= 8_000:
            break
        if not longest:
            return {"available": False, "truncated": True}
        longest.pop()
    return result


@contextmanager
def _project(access: ProjectAccess, project_id: str) -> Iterator[sqlite3.Connection]:
    _validate(project_id, 128)
    if access.scope.project_id not in (None, project_id):
        raise PermissionError("Project unavailable.")
    access.validate()
    try:
        with access.store.project_transaction(access.partition, project_id) as conn:
            yield conn
    except PortfolioProjectNotFoundError as exc:
        raise PermissionError("Project unavailable.") from exc


def _citation(project_id: str, kind: str, item_id: str) -> dict:
    return {"project_id": project_id, "kind": kind, "item_id": item_id}


def _reference(row: sqlite3.Row) -> dict:
    item = _citation(row["project_id"], "reference", row["id"])
    source = row["source_kind"]
    item.update(source=source, title=row["title"], available=True, status="saved")
    if source == "pin":
        if row["matched_pin"] is None:
            return {**item, "title": None, "available": False, "status": "unavailable"}
        if row["pin_blocked"]:
            item["title"] = None
        item.update(text=row["pin_text"][:512], status=row["pin_status"], pin_id=row["matched_pin"],
                    created_at=row["pin_created"], updated_at=row["pin_updated"])
        if len(row["pin_text"]) > 512:
            item["truncated"] = True
    elif source == "github":
        context = PortfolioStore._github_context(row)
        if not context["available"]:
            return {**item, "title": None, "available": False, "status": "unavailable"}
        item.update(item_kind=context["item_kind"], state=context["state"], url=context["url"],
                    github_id=row["source_value"], created_at=row["github_created"],
                    updated_at=row["open_updated_at"], merged_at=row["merged_at"], closed_at=row["closed_at"],
                    published_at=row["github_published"])
    elif source == "link" and re.fullmatch(r"https://www\.notion\.so/[0-9a-f]{32}", row["source_value"]):
        # Keep creates a saved link with this canonical URL. Never forward arbitrary locators.
        item.update(source="notion", url=row["source_value"])
    return item


def _roles(row: sqlite3.Row, refs: dict) -> dict:
    return {
        "start_here": refs.get(row["start_here_id"]),
        "waiting": refs.get(row["waiting_reference_id"]),
        "waiting_reason": row["waiting_reason"],
    }


def list_projects(access: ProjectAccess) -> dict:
    access.validate()
    project_id = access.scope.project_id
    if project_id is not None:
        _validate(project_id, 128)
    with access.store._transaction() as conn:
        rows = conn.execute(
            """SELECT p.id, p.name, p.focus, c.shortlist_position, c.start_here_id,
                      c.waiting_reference_id, c.waiting_reason,
                      COUNT(w.item_id) FILTER (WHERE w.kind='issue') AS issues,
                      COUNT(w.item_id) FILTER (WHERE w.kind='pull_request') AS pull_requests
               FROM portfolio_projects p
               LEFT JOIN portfolio_project_choices c ON (c.partition,c.project_id)=(p.partition,p.id)
               LEFT JOIN portfolio_open_work w ON (w.partition,w.project_id)=(p.partition,p.id) AND w.confirmed
               WHERE p.partition=? AND p.tracked AND (? IS NULL OR p.id=?)
               GROUP BY p.id
               ORDER BY p.focus, c.shortlist_position IS NULL, c.shortlist_position, p.sort_order
               LIMIT ?""", (access.partition, project_id, project_id, _LIMIT + 1),
        ).fetchall()
        if project_id is not None and not rows:
            raise PermissionError("Project unavailable.")
        ids = ",".join("?" for _ in rows)
        refs = {row["id"]: {} for row in rows}
        for row in conn.execute(
            f"""{_REFERENCE_ROWS}
                JOIN portfolio_project_choices c ON (c.partition,c.project_id)=(ref.partition,ref.project_id)
                WHERE ref.partition=? AND ref.project_id IN ({ids})
                  AND ref.id IN (c.start_here_id,c.waiting_reference_id)""",
            (access.partition, *(row["id"] for row in rows)),
        ):
            refs[row["project_id"]][row["id"]] = _reference(row)
        coverage = _coverage(conn, access.partition, list(refs), utc_now())
        latest = dict(conn.execute(
            f"""SELECT project_id, MAX(event_at) FROM (
                SELECT project_id, published_at AS event_at FROM portfolio_items WHERE kind='release' AND partition=?
                UNION ALL SELECT project_id, COALESCE(merged_at,closed_at,created_at)
                    FROM portfolio_items WHERE kind='pull_request' AND partition=?
                ) WHERE project_id IN ({ids}) GROUP BY project_id""",
            (access.partition, access.partition, *refs),
        ))
    result = []
    for row in rows:
        paused = row["focus"] == "paused"
        position = None if paused else row["shortlist_position"]
        result.append({
            "project_id": row["id"], "name": row["name"], "paused": paused,
            "bucket": "paused" if paused else "in_focus" if position is not None else "on_deck",
            "latest_activity_at": latest.get(row["id"]), "coverage": coverage[row["id"]],
            "focus_order": position, "confirmed_open_issues": row["issues"],
            "confirmed_open_pull_requests": row["pull_requests"], **_roles(row, refs[row["id"]]),
        })
    return _bounded(projects=result)


def _validate(value: str, limit: int) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > limit or "\x00" in value:
        raise ValueError("Invalid project read argument.")


def _coverage(conn: sqlite3.Connection, partition: str, ids: list[str], now: datetime) -> dict:
    params = {f"id{i}": value for i, value in enumerate(ids)}
    placeholders = ",".join(f":{key}" for key in params)
    where = f"WHERE p.partition=:scope AND p.id IN ({placeholders})"
    params["scope"] = partition
    feeds = PortfolioStore._open_coverage(conn, where, params)
    repos = defaultdict(list)
    for row in conn.execute(
        f"""SELECT r.project_id,r.id,r.status,r.last_usable_at,r.links_blocked
            FROM portfolio_projects p JOIN portfolio_repositories r
            ON (p.partition,p.id)=(r.partition,r.project_id) {where}""", params,
    ):
        repos[row["project_id"]].append(row)

    def summarize(rows, kind):
        statuses, dates = [], []
        for row in rows:
            feed = feeds.get(row["id"], {}).get(kind)
            if kind == "activity":
                status = row["status"]
                usable = datetime.fromisoformat(row["last_usable_at"]) if row["last_usable_at"] else None
            else:
                status = feed.status if feed else "never_checked"
                usable = feed.last_usable_at if feed else None
            statuses.append("failed" if row["links_blocked"] else status)
            if usable:
                dates.append(usable)
        available = bool(dates) or any(s in ("complete", "partial") for s in statuses)
        complete = available and all(s == "complete" for s in statuses) and len(dates) == len(rows)
        return {
            "status": "complete" if complete else "partial" if available else "unavailable",
            "last_usable_at": min(dates).isoformat() if dates else None,
            "stale": any(d < now - timedelta(days=1) for d in dates),
        }

    return {pid: {kind: summarize(repos[pid], kind) for kind in ("activity", "issue", "pull_request")}
            for pid in ids}


def _pin(row: sqlite3.Row) -> dict:
    return {**_citation(row["project_id"], "pin", row["id"]), "available": True,
            "text": row["text"], "status": row["status"],
            "created_at": row["created_at"], "updated_at": row["updated_at"]}


def read_desk(access: ProjectAccess, *, project_id: str) -> dict:
    keys = access.partition, project_id
    with _project(access, project_id) as conn:
        desk = access.store._desk_snapshot(conn, *keys, project_reference=_reference)
        queue = desk["items"]
        refs = {item["item_id"]: item for item in queue}
        waiting = desk["waiting"]
        pins = [_pin(row) for row in conn.execute(
            """SELECT id,project_id,text,status,created_at,updated_at FROM portfolio_pins pin
               WHERE (partition,project_id)=(?,?) AND status!='done' AND NOT EXISTS (
                   SELECT 1 FROM portfolio_references ref JOIN portfolio_desk_items d
                     ON (d.partition,d.project_id,d.reference_id)=(ref.partition,ref.project_id,ref.id)
                   WHERE (ref.partition,ref.project_id,ref.source_kind,ref.source_value)=
                         (pin.partition,pin.project_id,'pin',pin.id))
               ORDER BY updated_at DESC,id LIMIT ?""", (*keys, _LIMIT + 1),
        )]
    return _bounded(project_id=project_id, start_here=refs.get(desk["start_here_id"]),
                    waiting=refs.get(waiting.reference_id) if waiting else None,
                    waiting_reason=waiting.reason if waiting else None, queue=queue, pins=pins)


_GITHUB = ("issue", "pull_request", "release")
_SEARCH = ("pin", "reference", *_GITHUB)
_DETAIL = ("pin", "reference", "github")
_MISSING = object()


def _items(conn: sqlite3.Connection, keys: tuple[str, str], kind, item_id: str | None = None) -> Iterator[dict]:
    params = (*keys, item_id, item_id)
    if kind in (_MISSING, "reference"):
        for row in conn.execute(
            f"""{_REFERENCE_ROWS} WHERE (ref.partition,ref.project_id)=(?,?)
                AND (? IS NULL OR ref.id=?) ORDER BY ref.id""", params,
        ):
            yield _reference(row)
    if kind in (_MISSING, "pin"):
        for row in conn.execute(
            """SELECT id,project_id,text,status,created_at,updated_at FROM portfolio_pins
               WHERE (partition,project_id)=(?,?) AND (? IS NULL OR id=?) ORDER BY id""", params,
        ):
            yield _pin(row)
    if kind in (_MISSING, "github", *_GITHUB):
        subtype = kind if kind in _GITHUB else None
        for row in conn.execute(
            f"""SELECT i.id,i.title,i.created_at,i.published_at,w.draft,{_GITHUB_FIELDS}
                FROM portfolio_items i {_GITHUB_JOINS}
                WHERE (i.partition,i.project_id)=(?,?) AND (? IS NULL OR i.id=?)
                  AND (? IS NULL OR i.kind=?) ORDER BY i.id""", (*params, subtype, subtype),
        ):
            context = PortfolioStore._github_context(row)
            if not context["available"]:
                continue
            yield {**_citation(keys[1], "github", row["id"]), "available": True, "title": row["title"],
                   "item_kind": context["item_kind"], "state": context["state"], "url": context["url"],
                   "repository": row["slug"], "number": context["number"], "draft": row["draft"],
                   "created_at": row["created_at"], "updated_at": row["open_updated_at"],
                   "merged_at": row["merged_at"], "closed_at": row["closed_at"], "published_at": row["published_at"]}


def _match(item: dict, term: str) -> dict | None:
    if not item["available"]:
        return None
    fields = [item[key] for key in ("text", "title") if item.get(key)]
    if item.get("repository"):
        fields.append(item["repository"])
    if item.get("number"):
        fields.append(f"{item['repository']}#{item['number']}")
    if item.get("url"):
        fields.append(item["url"])
    for field in fields:
        index = field.casefold().find(term)
        if index < 0:
            continue
        # A folded character may expand, so locate the match in the original string.
        start = 0
        while index >= len(field[start].casefold()):
            index -= len(field[start].casefold())
            start += 1
        left = max(0, start - 48)
        excerpt = field[left:left + max(200, len(term) + 48)]
        hit = {key: value for key, value in item.items() if key not in ("text", "title")}
        return {**hit, "excerpt": excerpt, "truncated": item.get("truncated", False) or len(excerpt) < len(field)}
    return None


def search_library(access: ProjectAccess, *, project_id: str, query: str, kind=_MISSING) -> dict:
    with _project(access, project_id) as conn:
        if kind is not _MISSING and kind not in _SEARCH:
            raise ValueError("Invalid Library kind.")
        term = query.strip() if isinstance(query, str) else ""
        _validate(term, 500)
        folded = term.casefold()
        matches = (_match(item, folded) for item in _items(conn, (access.partition, project_id), kind))
        items = list(islice(filter(None, matches), _LIMIT + 1))
        coverage = _coverage(conn, access.partition, [project_id], utc_now())[project_id]
    return _bounded(project_id=project_id, items=items, coverage=coverage)


def read_item(access: ProjectAccess, *, project_id: str, kind: str, item_id: str) -> dict:
    with _project(access, project_id) as conn:
        _validate(item_id, 512)
        if kind not in _DETAIL:
            raise ValueError("Invalid project item.")
        item = next(_items(conn, (access.partition, project_id), kind, item_id), None)
        if not item:
            return {"available": False}
        if item.get("item_kind"):
            coverage = _coverage(conn, access.partition, [project_id], utc_now())[project_id]
            if item["item_kind"] == "pull_request":
                item["coverage"] = {key: coverage[key] for key in ("activity", "pull_request")}
            else:
                item["coverage"] = coverage["activity" if item["item_kind"] == "release" else "issue"]
        return _bounded(**item)


def read_attachment(access: ProjectAccess, *, project_id: str, item_kind: str, item_id: str) -> dict:
    """Use the same field allowlists and bounds as the corresponding native read."""
    if access.scope.project_id != project_id:
        raise PermissionError("Project unavailable.")
    if item_kind == "project":
        if item_id == project_id:
            projects = list_projects(access)["projects"]
            if projects:
                return projects[0]
    else:
        item = read_item(access, project_id=project_id, kind=item_kind, item_id=item_id)
        if item.get("available"):
            return item
    raise ValueError("Attachment unavailable.")


def _day(value: str) -> date:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Invalid activity date.")
    return date.fromisoformat(value)


def read_activity(access: ProjectAccess, *, project_id: str, since=_MISSING, until=_MISSING) -> dict:
    with _project(access, project_id) as conn:
        first = _day(since) if since is not _MISSING else date.min
        last = _day(until) if until is not _MISSING else date.max
        if first > last:
            raise ValueError("Invalid activity range.")
        now = utc_now()
        lower, upper = portfolio_window(now)
        start = max(lower, datetime.combine(first, time.min, UTC))
        end = min(upper, datetime.combine(last, time.max, UTC))
        coverage = _coverage(conn, access.partition, [project_id], now)[project_id]["activity"]
        if start > end:
            return _bounded(project_id=project_id, available=False, window_start=None, window_end=None,
                            coverage=coverage, items=[])
        rows = conn.execute(
            _VISIBLE_EVENTS + f"""
            SELECT i.id,i.title,e.event,e.event_at,{_GITHUB_FIELDS}
            FROM events e JOIN portfolio_items i ON (i.partition,i.id)=(e.partition,e.id)
            {_GITHUB_JOINS} ORDER BY e.event_at DESC,i.id,e.event LIMIT :limit""",
            {"scope": access.partition, "project_id": project_id, "include_inactive": False,
             "start": start.isoformat(), "end": end.isoformat(), "limit": _LIMIT + 1},
        )
        items = []
        for row in rows:
            available = PortfolioStore._github_context(row)["available"]
            items.append({**_citation(project_id, "github", row["id"]), "item_kind": row["item_kind"],
                          "title": row["title"] if available else None, "available": available,
                          "event": row["event"], "occurred_at": row["event_at"]})
    return _bounded(project_id=project_id, available=bool(items) or coverage["status"] != "unavailable",
                    window_start=start.isoformat(), window_end=end.isoformat(), coverage=coverage,
                    clipped=(since is not _MISSING and first < lower.date()) or
                            (until is not _MISSING and last > upper.date()),
                    items=items)


@dataclass(frozen=True)
class ProjectTool:
    title: str
    description: str
    input_schema: dict
    handler: Callable[..., dict]


def _tool(handler, title, description, properties, optional=()) -> ProjectTool:
    return ProjectTool(title, description, {
        "type": "object", "properties": properties, "additionalProperties": False,
        "required": [name for name in properties if name not in optional],
    }, handler)


_ID = {"type": "string", "minLength": 1, "maxLength": 128}
_DATE = {"type": "string", "format": "date"}
PROJECT_TOOLS = {
    "list_projects": _tool(
        list_projects, "List Projects",
        "Compare projects available here by priority, resume point, blockers and recent activity.", {},
    ),
    "read_desk": _tool(
        read_desk, "Read Desk",
        "Recover the user's intentions from their Desk, working queue and open pins.",
        {"project_id": _ID},
    ),
    "search_library": _tool(
        search_library, "Search Library",
        "Find saved references, pins and cached GitHub items by keyword. Use the returned identity with read_item.",
        {"project_id": _ID, "query": {"type": "string", "minLength": 1, "maxLength": 500},
         "kind": {"type": "string", "enum": list(_SEARCH)}}, optional=("kind",),
    ),
    "read_item": _tool(
        read_item, "Read Item",
        "Read one saved item in more detail, including any limits on what is available.",
        {"project_id": _ID, "kind": {"type": "string", "enum": list(_DETAIL)},
         "item_id": {"type": "string", "minLength": 1, "maxLength": 512}},
    ),
    "read_activity": _tool(
        read_activity, "Read Activity",
        "Establish what happened during a date range from recorded project events.",
        {"project_id": _ID, "since": _DATE, "until": _DATE}, optional=("since", "until"),
    ),
}
