"""Project-local, read-only projection of committed changes and cached milestones."""

import json
from datetime import datetime

from pydantic import BaseModel, Field

from core.portfolio.models import PortfolioScope
from core.portfolio.store import PortfolioProjectNotFoundError, PortfolioStore
from core.portfolio.workspace import validate_workspace


class Revision(BaseModel):
    number: int
    text: str
    at: datetime | None
    decision: bool = False


class Moment(BaseModel):
    event: str
    node: str
    title: str
    kind: str
    at: datetime
    visit: str | None = None
    actions: list[str] = Field(default_factory=list)
    versions: list[Revision] = Field(default_factory=list)
    links: list[str] = Field(default_factory=list)


class Timeline(BaseModel):
    project_id: str
    moments: list[Moment]


def _thoughts(conn, keys):
    # Receipts describe the exact links, intent and bookmark at commit. Select
    # only events belonging to thoughts that still live in this project.
    rows = conn.execute("""
        SELECT e.thought_id, e.occurred_at, e.operation_id, o.result
        FROM workspace_events e JOIN workspace_operations o USING(partition,operation_id)
        JOIN workspace_thoughts t ON (t.partition,t.id,t.project_id)=(e.partition,e.thought_id,e.project_id)
        WHERE (e.partition,e.project_id)=(?,?) ORDER BY e.rowid""", keys)
    grouped = {}
    last = {}
    previous_op = None
    for row in rows:
        if row["operation_id"] != previous_op:
            previous_op = row["operation_id"]
            receipt = json.loads(row["result"])
            snapshots = {t["id"]: t for t in receipt["thoughts"]}
        identity = row["thought_id"]
        item = snapshots[identity]
        if item["project_id"] != keys[1]:
            continue
        visit = receipt.get("visit")
        key = (visit or previous_op, identity)
        at = datetime.fromisoformat(row["occurred_at"])
        if key not in grouped:
            grouped[key] = Moment(event=previous_op, node="thought:" + identity, title="", kind="Thought", at=at, visit=visit)
        moment = grouped[key]
        if moment.kind != "Decision":
            moment.title = item["text"].splitlines()[0][:180] or "Thought"
        moment.at = at
        number = item["text_version"]
        if not moment.versions or moment.versions[-1].number != number:
            moment.versions.append(Revision(number=number, text=item["text"], at=item["edited_at"]))
        current = moment.versions[-1]
        decision = item.get("decision_version")
        prior = last.get(identity, {})
        if decision and decision != prior.get("decision_version"):
            moment.kind = "Decision"
            current.decision = number == decision
        if item.get("bookmarked", False) != prior.get("bookmarked", False):
            moment.actions.append("Bookmarked" if item.get("bookmarked") else "Bookmark cleared")
        action = receipt["action"]
        if action in ("archive", "restore", "file", "move", "revert", "complete", "reopen"):
            moment.actions.append({"archive": "Archived", "restore": "Restored", "file": "Filed",
                                   "complete": "Completed", "reopen": "Reopened",
                                   "move": "Moved", "revert": "Undone"}[action])
        for link in item["links"]:
            target = link["kind"] + ":" + link["target"]
            if target not in moment.links:
                moment.links.append(target)
        last[identity] = item
    return list(grouped.values())


def read(store: PortfolioStore, scope: PortfolioScope, project: str, *, archived: bool = False) -> Timeline:
    keys = scope, project
    with store._transaction() as conn:
        version = validate_workspace(conn)
        if not version or not conn.execute("""
            SELECT 1 FROM workspace_projects WHERE (partition,project_id)=(?,?) AND (placement='archived')=?""",
            (*keys, archived),
        ).fetchone():
            raise PortfolioProjectNotFoundError("Project is unavailable.")
        moments = _thoughts(conn, keys)
        if version >= 4:
            labels = {"save": "Saved", "change": "Updated", "delete": "Removed",
                      "place": "Brought to project", "unplace": "Removed from References"}
            for row in conn.execute("""
                SELECT e.*, e.rowid AS event, r.title, r.source_kind, r.source_value FROM workspace_reference_events e
                LEFT JOIN portfolio_references r ON (r.partition,r.project_id,r.id)=(e.partition,e.project_id,e.reference_id)
                WHERE (e.partition,e.project_id)=(?,?) ORDER BY e.rowid""", keys):
                links = ["item:" + row["source_value"]] if row["source_kind"] == "github" else []
                moments.append(Moment(event=str(row["event"]), node="reference:" + row["reference_id"], kind="Reference",
                                      title=row["title"] or "Unavailable reference", visit=row["visit"],
                                      at=row["occurred_at"], actions=[labels[row["action"]]], links=links))
        if version >= 3:
            for row in conn.execute("""SELECT * FROM workspace_milestones
                                      WHERE (partition,project_id)=(?,?)""", keys):
                title = {"complete": "Project completed", "reopen": "Project reopened",
                         "archive": "Project archived", "restore": "Project restored"}[row["action"]]
                moments.append(Moment(event=row["operation_id"], node="project:" + row["operation_id"], kind="Project",
                                      at=row["occurred_at"], title=title))
        for row in conn.execute("""
            SELECT id,title,kind,CASE WHEN kind='release' THEN published_at ELSE merged_at END AS occurred_at FROM portfolio_items
            WHERE (partition,project_id)=(?,?) AND ((kind='release' AND published_at IS NOT NULL) OR (kind='pull_request' AND merged_at IS NOT NULL))
            """, keys):
            moments.append(Moment(event=row["id"], node="item:" + row["id"], title=row["title"], at=row["occurred_at"],
                                  kind="Release" if row["kind"] == "release" else "Merge"))
        return Timeline(project_id=project, moments=sorted(moments, key=lambda m: m.at))
