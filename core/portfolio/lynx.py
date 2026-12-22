"""Read-only, project-scoped evidence for Lynx. Search only the exported fields."""

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from itertools import islice

from core.portfolio.demo import utc_now
from core.portfolio.models import portfolio_window
from core.portfolio.store import (
    _GITHUB_FIELDS,
    _GITHUB_JOINS,
    _REFERENCE_ROWS,
    _VISIBLE_ITEMS,
    PortfolioProjectNotFoundError,
    PortfolioStore,
)
from core.project_scope import ProjectAccess

_LIMIT = 25


# Even a single entry can exceed the budget after Unicode escaping.
def _shorten(item: dict) -> None:
    for key, value in item.items():
        if isinstance(value, dict):
            _shorten(value)
        elif isinstance(value, list):
            for entry in value:
                _shorten(entry)
        elif key in ("title", "text", "waiting_reason") and value and len(value) > 64:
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
        if len(json.dumps(result)) > 8_000:
            return {"available": False, "truncated": True}
    return result


@contextmanager
def _project(access: ProjectAccess, project_id: str) -> Iterator[sqlite3.Connection]:
    if not project_id or access.scope.project_id not in (None, project_id):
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
    item.update(source=source, title=row["title"][:512])
    if source == "pin":
        if row["matched_pin"] is None:
            return {**item, "title": None, "available": False}
        item.update(title=row["pin_text"][:512], status=row["pin_status"], pin_id=row["matched_pin"])
        if len(row["pin_text"]) > 512:
            item["truncated"] = True
    elif source == "github":
        context = PortfolioStore._github_context(row)
        if not context["available"]:
            return {**item, "title": None, "available": False}
        item.update(item_kind=context["item_kind"], state=context["state"], url=context["url"])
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


def list_portfolio_projects(access: ProjectAccess) -> dict:
    access.validate()
    project_id = access.scope.project_id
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
    result = []
    for row in rows:
        paused = row["focus"] == "paused"
        position = None if paused else row["shortlist_position"]
        result.append({
            "project_id": row["id"], "name": row["name"], "paused": paused,
            "bucket": "paused" if paused else "in_focus" if position is not None else "on_deck",
            "focus_order": position, "confirmed_open_issues": row["issues"],
            "confirmed_open_pull_requests": row["pull_requests"], **_roles(row, refs[row["id"]]),
        })
    return _bounded(projects=result)


def _pin(row: sqlite3.Row) -> dict:
    return {**_citation(row["project_id"], "pin", row["id"]), "text": row["text"][:2000], "status": row["status"]}


def get_project_desk(access: ProjectAccess, *, project_id: str) -> dict:
    keys = access.partition, project_id
    with _project(access, project_id) as conn:
        choices = access.store._desk_choices(conn, keys)
        rows = conn.execute(
            f"""{_REFERENCE_ROWS}
                JOIN portfolio_desk_items d ON (d.partition,d.project_id,d.reference_id)=(ref.partition,ref.project_id,ref.id)
                WHERE (d.partition,d.project_id)=(?,?) ORDER BY d.position""", keys,
        )
        queue, refs = [], {}
        for row in rows:
            assigned = row["id"] in (choices["start_here_id"], choices["waiting_reference_id"])
            if assigned or len(queue) <= _LIMIT:
                item = _reference(row)
                if assigned:
                    refs[row["id"]] = item
                if len(queue) <= _LIMIT:
                    queue.append(item)
        pins = [_pin(row) for row in conn.execute(
            """SELECT id,project_id,text,status FROM portfolio_pins pin
               WHERE (partition,project_id)=(?,?) AND status!='done' AND NOT EXISTS (
                   SELECT 1 FROM portfolio_references ref JOIN portfolio_desk_items d
                     ON (d.partition,d.project_id,d.reference_id)=(ref.partition,ref.project_id,ref.id)
                   WHERE (ref.partition,ref.project_id,ref.source_kind,ref.source_value)=
                         (pin.partition,pin.project_id,'pin',pin.id))
               ORDER BY updated_at DESC,id LIMIT ?""", (*keys, _LIMIT + 1),
        )]
    return _bounded(project_id=project_id, **_roles(choices, refs), queue=queue, pins=pins)


def _items(conn: sqlite3.Connection, keys: tuple[str, str], kind: str | None = None,
           item_id: str | None = None) -> Iterator[dict]:
    if kind in (None, "reference"):
        for row in conn.execute(
            f"""{_REFERENCE_ROWS} WHERE (ref.partition,ref.project_id)=(?,?)
                AND (? IS NULL OR ref.id=?) ORDER BY ref.id""", (*keys, item_id, item_id),
        ):
            yield _reference(row)
    if kind in (None, "github"):
        for row in conn.execute(
            f"""SELECT i.id,i.title,{_GITHUB_FIELDS} FROM portfolio_items i {_GITHUB_JOINS}
                WHERE (i.partition,i.project_id)=(?,?) AND (? IS NULL OR i.id=?)
                  AND (i.kind!='release' OR ? IS NOT NULL) ORDER BY i.id""", (*keys, item_id, item_id, item_id),
        ):
            context = PortfolioStore._github_context(row)
            if context["available"]:
                yield {**_citation(keys[1], "github", row["id"]), "title": row["title"][:512],
                       "item_kind": context["item_kind"], "state": context["state"], "url": context["url"],
                       "repository": row["slug"], "number": context["number"]}
    if kind == "pin":
        for row in conn.execute(
            "SELECT id,project_id,text,status FROM portfolio_pins WHERE (partition,project_id,id)=(?,?,?)",
            (*keys, item_id),
        ):
            yield _pin(row)


def _matches(item: dict, term: str) -> bool:
    if not item["title"]:
        return False
    fields = [item["title"], item.get("url", "")]
    if item.get("number"):
        fields.append(f"{item['repository']}#{item['number']}")
    return any(term in field.casefold() for field in fields)


def search_project_library(access: ProjectAccess, *, project_id: str, query: str) -> dict:
    with _project(access, project_id) as conn:
        if len(query) > 500 or "\x00" in query:
            raise ValueError("Invalid Library query.")
        term = query.strip().casefold()
        matches = (
            item for item in _items(conn, (access.partition, project_id))
            if _matches(item, term)
        )
        items = list(islice(matches, _LIMIT + 1))
    return _bounded(project_id=project_id, items=items)


def get_project_item(access: ProjectAccess, *, project_id: str, kind: str, item_id: str) -> dict:
    with _project(access, project_id) as conn:
        if not item_id or kind not in ("reference", "github", "pin"):
            raise ValueError("Invalid project item.")
        item = next(_items(conn, (access.partition, project_id), kind, item_id), None)
        return _bounded(**item) if item else {"available": False}


def get_project_activity(access: ProjectAccess, *, project_id: str) -> dict:
    with _project(access, project_id) as conn:
        start, end = portfolio_window(utc_now())
        rows = conn.execute(
            _VISIBLE_ITEMS + " LIMIT :limit",
            {"scope": access.partition, "project_id": project_id, "include_inactive": False,
             "start": start.isoformat(), "end": end.isoformat(), "limit": _LIMIT + 1},
        ).fetchall()
    items = [
        {**_citation(project_id, "github", row["id"]), "item_kind": row["kind"],
         "title": row["title"][:512] if row["url"] else None,
         "created_at": row["created_at"], "merged_at": row["merged_at"],
         "closed_at": row["closed_at"], "published_at": row["published_at"]}
        for row in rows
    ]
    return _bounded(project_id=project_id, window_start=start.isoformat(), window_end=end.isoformat(), items=items)
