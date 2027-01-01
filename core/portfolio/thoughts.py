"""Atomic local thought saves, filing and revision-checked reversal."""

import re
import sqlite3
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Annotated, Literal, Self
from uuid import UUID, uuid4

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from core.portfolio.models import LinkRevision, PortfolioScope
from core.portfolio.store import (
    PortfolioConflictError, PortfolioProjectNotFoundError, PortfolioReferenceNotFoundError, PortfolioStore,
)
from core.portfolio.workspace import completed_sql, initialize_workspace, validate_workspace

Text = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=100000, pattern=r"^[^\x00]+$")]
Intent = Literal["note", "thinking", "decided"]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Link(Contract):
    kind: Literal["reference", "item", "thought"]
    target: Text


class Thought(Contract):
    id: str
    project_id: str | None
    text: str
    intent: Intent
    next_visit_after: UUID | None = None
    scheduled_at: AwareDatetime | None
    revision: int
    text_version: int
    created_at: AwareDatetime | None
    edited_at: AwareDatetime | None
    group_id: str | None = None
    bookmarked: bool = False
    decision_version: int | None = None
    archived: bool
    completed: bool = False  # Receipts from workspace versions 1 to 4 omit this field.
    links: tuple[Link, ...]


class DraftKey(Contract):
    id: UUID
    revision: Annotated[int, Field(strict=True, ge=1, le=9007199254740991)]


class Draft(DraftKey):
    operation_id: UUID | None = None
    context: Literal["home", "project", "edit", "history", "develop"]
    origin: Text | None
    project_id: Text | None
    group_id: Text | None = None
    thought_id: Text | None = None
    expected_revision: LinkRevision | None = None
    base_text_version: LinkRevision | None = None
    text: Annotated[str, StringConstraints(strict=True, max_length=100000, pattern=r"^[^\x00]*$")]
    links: tuple[Link, ...] = Field(default=(), max_length=100)
    next_visit_after: UUID | None = None
    scheduled_at: AwareDatetime | None = None
    intent: Intent = "note"

    @model_validator(mode="after")
    def check_context(self) -> Self:
        if (self.context == "edit") != (self.thought_id is not None) or (
            (self.thought_id is None) != (self.expected_revision is None)
        ):
            raise ValueError("Edit drafts require a thought and revision.")
        if (self.context == "project" and not self.origin) or (self.context == "home" and self.origin):
            raise ValueError("Invalid draft context.")
        return self


def drafts(store: PortfolioStore, scope: PortfolioScope) -> list[Draft]:
    with store._transaction() as conn:
        if validate_workspace(conn) is None:
            return []
        return [Draft.model_validate_json(row[0]) for row in conn.execute(
            "SELECT payload FROM workspace_drafts WHERE partition=? AND payload IS NOT NULL ORDER BY rowid DESC",
            (scope,),
        )]


def _follow_moves(conn: sqlite3.Connection, scope: PortfolioScope, draft: Draft) -> Draft:
    """Normalize in-flight recovery writes without rebasing over an edit."""
    if draft.context != "edit":
        return draft
    row = conn.execute("SELECT project_id,revision FROM workspace_thoughts WHERE partition=? AND id=?",
                       (scope, draft.thought_id)).fetchone()
    if not row:
        raise PortfolioReferenceNotFoundError("Thought not found.")
    base = draft.expected_revision
    if base is not None and base < row["revision"]:
        moves = conn.execute(
            """SELECT count(*) FROM workspace_events WHERE partition=? AND thought_id=?
               AND revision>? AND action IN ('file','undo')""", (scope, draft.thought_id, base),
        ).fetchone()[0]
        if moves == row["revision"] - base:
            base = row["revision"]
    return draft.model_copy(update={"origin": row["project_id"], "project_id": row["project_id"],
                                    "expected_revision": base})


def preserve(store: PortfolioStore, scope: PortfolioScope, draft: Draft) -> DraftKey:
    with store._transaction(write=True) as conn:
        store._require_workspace(conn, scope)
        key = (scope, str(draft.id))
        draft = _follow_moves(conn, scope, draft)
        # A delayed first write has no tombstone. Check both owners under the
        # same writer lock as erasure, while allowing archived drafts to survive.
        for project in {draft.origin, draft.project_id} - {None}:
            if not conn.execute("SELECT 1 FROM workspace_projects WHERE partition=? AND project_id=?",
                                (scope, project)).fetchone():
                raise PortfolioProjectNotFoundError("Draft project no longer exists.")
        payload = draft.model_dump_json()
        row = conn.execute("SELECT revision,payload FROM workspace_drafts WHERE partition=? AND id=?", key).fetchone()
        if row:
            if row["payload"] is None or draft.revision < row["revision"]:
                raise PortfolioConflictError("Draft changed or retired.")
            old = Draft.model_validate_json(row["payload"])
            if (draft.revision == old.revision and draft != old) or (
                (old.context, old.origin, old.thought_id) != (draft.context, draft.origin, draft.thought_id)
            ):
                raise PortfolioConflictError("Draft identity changed.")
        conn.execute("""INSERT INTO workspace_drafts VALUES (?,?,?,?)
            ON CONFLICT(partition,id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload""",
            (*key, draft.revision, payload))
        return DraftKey(id=draft.id, revision=draft.revision)


def _retire(conn: sqlite3.Connection, scope: PortfolioScope, draft: DraftKey) -> None:
    # Keep just the key so even a delayed, higher sequence cannot revive it.
    updated = conn.execute("""INSERT INTO workspace_drafts VALUES (?,?,?,NULL)
        ON CONFLICT(partition,id) DO UPDATE SET payload=NULL,revision=excluded.revision
        WHERE workspace_drafts.revision<=excluded.revision""", (scope, str(draft.id), draft.revision))
    if not updated.rowcount:
        raise PortfolioConflictError("A newer draft exists.")


def discard(store: PortfolioStore, scope: PortfolioScope, draft: DraftKey) -> None:
    with store._transaction(write=True) as conn:
        store._require_workspace(conn, scope)
        _retire(conn, scope, draft)



class Save(Contract):
    group_id: Text | None = None
    draft: DraftKey | None = None
    operation_id: UUID
    project_id: Text | None
    text: Text
    thought_id: Text | None = None
    expected_revision: LinkRevision | None = None
    intent: Intent = "note"
    next_visit_after: UUID | None = None
    scheduled_at: AwareDatetime | None = None
    links: tuple[Link, ...] = Field(default=(), max_length=100)

    @model_validator(mode="after")
    def check_save(self) -> Self:
        if not self.text.strip() or (self.thought_id is None) != (self.expected_revision is None):
            raise ValueError("A save needs text and edits need a revision.")
        if len(set(self.links)) != len(self.links):
            raise ValueError("Duplicate link.")
        return self


class Target(Contract):
    id: Text
    revision: LinkRevision


class File(Contract):
    operation_id: UUID
    project_id: Text
    thoughts: tuple[Target, ...] = Field(min_length=1, max_length=100)


class Undo(Contract):
    operation_id: UUID
    receipt: UUID


class Group(Contract):
    id: str
    name: str


_LIFECYCLE = ("archive", "restore", "complete", "reopen")


class Organize(Contract):
    project_id: Text | None
    operation_id: UUID
    action: Literal["group", "remove", "move", "bookmark", "unbookmark", "archive", "restore", "complete", "reopen"]
    thoughts: tuple[Target, ...] = ()
    group_id: Text | None = None
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)] | None = None

    @model_validator(mode="after")
    def check_targets(self) -> Self:
        if self.project_id is None and self.action not in _LIFECYCLE:
            raise ValueError("This action requires a project.")
        if (self.action == "group") != bool(self.name) or (self.action == "group" and self.thoughts):
            raise ValueError("Supply a name only for a new group.")
        if self.action != "move" and (self.action == "remove") != bool(self.group_id):
            raise ValueError("Invalid group.")
        if self.action not in ("group", "remove") and not self.thoughts:
            raise ValueError("Select thoughts.")
        if len({t.id for t in self.thoughts}) != len(self.thoughts):
            raise ValueError("Duplicate selection.")
        return self


class OwnerMessage(Contract):
    operation_id: UUID
    project_id: Text | None
    message: Annotated[str, StringConstraints(min_length=1, max_length=10000)]
    targets: tuple[Target, ...] = Field(default=(), max_length=100)


def _owner_change(conn, scope, request: OwnerMessage, now):
    project, message, targets = request.project_id, request.message.strip(), request.targets
    _destination(conn, scope, project)
    save = re.fullmatch(r"save (?:a |this )?(?:thought|note):\s*(.+)", message, re.I | re.S)
    if save and not targets:
        row, _ = _save(conn, scope, Save(operation_id=request.operation_id, project_id=project,
                                        text=save[1]), now.isoformat())
        return "create", [row], [], None
    group = re.fullmatch(r"create (?:a )?group (?:called )?([^?\n]{1,64})", message, re.I)
    if group and not targets and project:
        created = Group(id=str(uuid4()), name=group[1].strip())
        _add_group(conn, scope, project, created)
        return "group", [], [], created
    reminder = re.fullmatch(r"remind me (?:about (?:this|this thought) )?in ([1-9]\d{0,2}) (hours?|days?|weeks?)", message, re.I)
    move = re.fullmatch(r"(?:move|group|organize) (this thought|all(?: \d+)? thoughts|unsorted thoughts) (?:in|into|to) (?:group )?([^?\n]{1,64})", message, re.I)
    if not targets or not (move or reminder):
        raise PortfolioConflictError("Specify a destination and selection.")
    if reminder:
        if len(targets) != 1:
            raise PortfolioConflictError("Choose one thought.")
        rows = _load(conn, scope, "t.project_id IS ? AND t.id=? AND t.archived=0", [project, targets[0].id])
        if not rows or rows[0].completed or rows[0].revision != targets[0].revision:
            raise PortfolioConflictError("Thought changed.")
        delta = timedelta(**{reminder[2].lower().rstrip("s") + "s": int(reminder[1])})
        _update_details(conn, scope, rows[0], rows[0].model_copy(update={
            "scheduled_at": now + delta, "next_visit_after": None,
        }))
        return "remind", [rows[0].id], rows, None
    if not project:
        raise PortfolioConflictError("Choose a project.")
    which = move[1].lower()
    if which == "this thought":
        if len(targets) != 1:
            raise PortfolioConflictError("Choose one thought.")
    else:
        rows = _load(conn, scope, "t.project_id=? AND t.archived=0", [project])
        expected = {(t.id, t.revision) for t in rows if which != "unsorted thoughts" or not t.group_id}
        if expected != {(t.id, t.revision) for t in targets} or which not in (
            "all thoughts", "unsorted thoughts", f"all {len(expected)} thoughts",
        ):
            raise PortfolioConflictError("Selection changed.")
    name = move[2].strip()
    existing = conn.execute("SELECT id FROM workspace_groups WHERE partition=? AND project_id=? AND folded=?",
                            (scope, project, name.casefold())).fetchone()
    created = None
    if not existing and name.casefold() != "unsorted":
        created = Group(id=str(uuid4()), name=name)
        _add_group(conn, scope, project, created)
    destination = existing[0] if existing else created.id if created else None
    before, _ = _organize(conn, scope, Organize(action="move", project_id=project, thoughts=targets,
                                              operation_id=request.operation_id, group_id=destination))
    return "move", [t.id for t in before], before, created


class Result(Contract):
    owner_request: bool = False
    visit: UUID | None = None
    changed: bool = True
    operation_id: UUID
    action: Literal["create", "edit", "file", "undo", "group", "remove", "move", "bookmark", "unbookmark", "archive", "restore", "complete", "reopen", "revert", "remind"]
    previous: list[Thought] = []
    group: Group | None = None
    project_id: str | None = None
    thoughts: list[Thought]


def _load(conn: sqlite3.Connection, scope: PortfolioScope, condition: str, args: Sequence) -> list[Thought]:
    version = conn.execute("SELECT version FROM schema_versions WHERE domain='workspace'").fetchone()[0]
    fields = "CASE WHEN t.intent='decided' THEN t.text_version END AS decision_version"
    join = ""
    if version >= 2:
        fields = "d.group_id,d.decision_version,d.next_visit_after,d.bookmark_project IS NOT NULL AS bookmarked"
        join = "LEFT JOIN workspace_details d ON (d.partition,d.thought_id)=(t.partition,t.id)"
    select = f"""SELECT t.*,v.text,{fields},{completed_sql(version)} AS completed FROM workspace_thoughts t JOIN workspace_versions v
        ON (v.partition,v.thought_id,v.version)=(t.partition,t.id,t.text_version) {join}"""
    rows = conn.execute(
        f"{select} WHERE t.partition=? AND {condition} ORDER BY t.created_at DESC,t.id", (scope, *args),
    ).fetchall()
    links = {row["id"]: [] for row in rows}
    for key, kind, target in conn.execute(
        f"""SELECT l.thought_id,l.kind,l.target FROM workspace_links l JOIN workspace_thoughts t
            ON (l.partition,l.thought_id)=(t.partition,t.id)
            WHERE t.partition=? AND {condition} ORDER BY l.kind,l.target""", (scope, *args),
    ):
        links[key].append(Link(kind=kind, target=target))
    return [Thought(**{key: row[key] for key in row.keys() if key != "partition"}, links=links[row["id"]])
            for row in rows]


def _destination(conn: sqlite3.Connection, scope: PortfolioScope, project: str | None) -> None:
    if project is not None:
        PortfolioStore._require_project(conn, scope, project, tracked=True)
        if not conn.execute(
            "SELECT 1 FROM workspace_projects WHERE partition=? AND project_id=? AND placement!='archived'",
            (scope, project),
        ).fetchone():
            raise PortfolioProjectNotFoundError("Project is unavailable.")


def read(store: PortfolioStore, scope: PortfolioScope, project: str | None, *,
         include_archived: bool = False) -> list[Thought]:
    with store._transaction() as conn:
        version = validate_workspace(conn)
        if version is None:
            if project is not None:
                raise PortfolioProjectNotFoundError("Project is unavailable.")
            return []
        _destination(conn, scope, project)
        condition = "t.project_id IS ?"
        if not include_archived:
            condition += f" AND t.archived=0 AND NOT {completed_sql(version)}"
        return _load(conn, scope, condition, [project])


def _receipt(conn: sqlite3.Connection, scope: PortfolioScope, operation_id: UUID, digest: bytes | None = None) -> Result:
    row = conn.execute(
        "SELECT * FROM workspace_operations WHERE partition=? AND operation_id=?", (scope, str(operation_id)),
    ).fetchone()
    if not row or row["kind"] != "thought":
        if digest is not None and row:
            raise PortfolioConflictError("Operation already used.")
        raise PortfolioReferenceNotFoundError("Operation not found.")
    if digest is not None and digest != row["digest"]:
        raise PortfolioConflictError("Operation already used.")
    return Result.model_validate_json(row["result"])


def reconcile(store: PortfolioStore, scope: PortfolioScope, operation_id: UUID) -> Result:
    with store._transaction() as conn:
        if validate_workspace(conn) is None:
            raise PortfolioReferenceNotFoundError("Operation not found.")
        return _receipt(conn, scope, operation_id)


def _validate_links(conn: sqlite3.Connection, scope: PortfolioScope, project: str | None,
                    identity: str, links: set[Link]) -> None:
    for link in links:
        if link.kind == "thought":
            sql = "SELECT 1 FROM workspace_thoughts WHERE partition=? AND project_id IS ? AND id=? AND archived=0"
            if link.target == identity:
                raise PortfolioConflictError("A thought cannot link to itself.")
        elif link.kind == "item":
            sql = "SELECT 1 FROM portfolio_items WHERE partition=? AND project_id=? AND id=?"
        else:
            sql = "SELECT 1 FROM portfolio_references WHERE partition=? AND project_id=? AND id=?"
        if not conn.execute(sql, (scope, project, link.target)).fetchone():
            raise PortfolioReferenceNotFoundError("Link target is unavailable.")


def _save(conn: sqlite3.Connection, scope: PortfolioScope, request: Save, now: str) -> tuple[str, bool]:
    _destination(conn, scope, request.project_id)
    identity = request.thought_id or str(uuid4())
    key = (scope, identity)
    old = None
    if request.thought_id:
        rows = _load(conn, scope, "t.id=? AND t.project_id IS ? AND t.archived=0", [identity, request.project_id])
        if not rows:
            raise PortfolioReferenceNotFoundError("Thought not found.")
        old = rows[0]
        if old.revision != request.expected_revision:
            raise PortfolioConflictError("Thought has changed.")
    fields = request.model_fields_set
    group = old.group_id if old and "group_id" not in fields else request.group_id
    _require_group(conn, scope, request.project_id, group)
    intent = old.intent if old and "intent" not in fields else request.intent
    scheduled = old.scheduled_at if old and "scheduled_at" not in fields else request.scheduled_at
    visit = old.next_visit_after if old and "next_visit_after" not in fields else request.next_visit_after
    if old and old.completed and (scheduled or visit):
        raise PortfolioConflictError("Reopen the thought before setting a reminder.")
    if visit and (scheduled or not request.project_id):
        raise PortfolioConflictError("Next visit requires a project and no scheduled time.")
    links = set(old.links if old and "links" not in fields else request.links)
    previous = set(old.links) if old else set()
    changed = not old or old.text != request.text
    if old and not changed and (group, intent, scheduled, visit, links) == (
        old.group_id, old.intent, old.scheduled_at, old.next_visit_after, previous,
    ):
        return identity, False
    _validate_links(conn, scope, request.project_id, identity, links - previous)
    date = scheduled.astimezone(UTC).isoformat() if scheduled else None
    version = (old.text_version if old else 0) + int(changed)
    if old:
        conn.execute(
            """UPDATE workspace_thoughts SET revision=revision+1,text_version=?,intent=?,scheduled_at=?,
               edited_at=CASE WHEN ? THEN ? ELSE edited_at END WHERE partition=? AND id=?""",
            (version, intent, date, changed, now, *key),
        )
    else:
        conn.execute(
            """INSERT INTO workspace_thoughts
               (partition,id,project_id,created_at,edited_at,revision,text_version,intent,scheduled_at)
               VALUES (?,?,?,?,?,1,1,?,?)""", (*key, request.project_id, now, now, intent, date),
        )
    if changed:
        conn.execute("INSERT INTO workspace_versions VALUES (?,?,?,?,?)", (*key, version, request.text, now))
    decision = None
    if intent == "decided":
        decision = old.decision_version if old and old.intent == "decided" else version
    conn.execute("""INSERT INTO workspace_details(partition,thought_id,group_id,decision_version,next_visit_after) VALUES (?,?,?,?,?)
        ON CONFLICT(partition,thought_id) DO UPDATE SET group_id=excluded.group_id,
        decision_version=excluded.decision_version,next_visit_after=excluded.next_visit_after""",
        (*key, group, decision, str(visit) if visit else None))
    if previous != links:
        conn.execute("DELETE FROM workspace_links WHERE partition=? AND thought_id=?", key)
        conn.executemany("INSERT INTO workspace_links VALUES (?,?,?,?)",
                         [(*key, link.kind, link.target) for link in links])
    return identity, True


def _move(conn: sqlite3.Connection, scope: PortfolioScope, request: File | Undo) -> list[str]:
    if isinstance(request, File):
        source, destination, targets = None, request.project_id, request.thoughts
    else:
        prior = _receipt(conn, scope, request.receipt)
        if prior.action != "file":
            raise PortfolioConflictError("Only filing can be undone.")
        source, destination = prior.thoughts[0].project_id, None
        targets = [Target(id=t.id, revision=t.revision) for t in prior.thoughts]
    _destination(conn, scope, source or destination)
    for target in targets:
        updated = conn.execute(
            """UPDATE workspace_thoughts SET project_id=?,revision=revision+1
               WHERE partition=? AND id=? AND project_id IS ? AND revision=? AND archived=0""",
            (destination, scope, target.id, source, target.revision),
        )
        if not updated.rowcount:
            raise PortfolioConflictError("Filing has changed.")
        # Keep the writer sequence unchanged. The draft may still have keystrokes in flight.
        conn.execute(
            """UPDATE workspace_drafts SET payload=json_set(payload,
                    '$.origin', ?, '$.project_id', ?, '$.expected_revision',
                    CASE WHEN json_extract(payload,'$.expected_revision')=? THEN ?
                         ELSE json_extract(payload,'$.expected_revision') END)
               WHERE partition=? AND payload IS NOT NULL AND json_extract(payload,'$.context')='edit'
                 AND json_extract(payload,'$.thought_id')=?""",
            (destination, destination, target.revision, target.revision + 1, scope, target.id),
        )
    return [t.id for t in targets]


def apply(store: PortfolioStore, scope: PortfolioScope, request: Save | File | Undo | Organize | OwnerMessage, now: datetime, *,
          visit: UUID | None = None) -> Result:
    if now.utcoffset() is None:
        raise ValueError("Expected a timezone-aware clock.")
    timestamp = now.astimezone(UTC).isoformat()
    digest = sha256(request.model_dump_json(exclude_unset=True).encode()).digest()
    operation = str(request.operation_id)
    with store._transaction(write=True) as conn:
        store._require_workspace(conn, scope)
        try:
            return _receipt(conn, scope, request.operation_id, digest)
        except PortfolioReferenceNotFoundError:
            pass
        initialize_workspace(conn, upgrade=True)
        group = project = None
        previous = []
        if isinstance(request, OwnerMessage):
            project = request.project_id
            action, ids, previous, group = _owner_change(conn, scope, request, now.astimezone(UTC))
            changed = True
        elif isinstance(request, Save):
            if request.draft:
                row = conn.execute(
                    "SELECT payload FROM workspace_drafts WHERE partition=? AND id=? AND revision=?",
                    (scope, str(request.draft.id), request.draft.revision),
                ).fetchone()
                if not row or not row[0]:
                    raise PortfolioConflictError("Draft is unavailable.")
                draft = Draft.model_validate_json(row[0])
                if draft.group_id != request.group_id or any(
                    getattr(draft, field) != getattr(request, field)
                    for field in ("project_id", "thought_id", "expected_revision", "text", "intent", "links", "scheduled_at", "next_visit_after")
                ):
                    raise PortfolioConflictError("Resolve the draft destination and content first.")
                _retire(conn, scope, request.draft)
            identity, changed = _save(conn, scope, request, timestamp)
            ids = [identity]
            action = "edit" if request.thought_id else "create"
        elif isinstance(request, Organize):
            action, project = request.action, request.project_id
            previous, group = _organize(conn, scope, request)
            ids = [t.id for t in previous]
            changed = True
        elif isinstance(request, Undo) and (prior := _receipt(conn, scope, request.receipt)).action != "file":
            action, project = "revert", prior.project_id
            ids = _revert(conn, scope, prior)
            changed = True
        else:
            ids = _move(conn, scope, request)
            action = "file" if isinstance(request, File) else "undo"
            changed = True
        condition = "t.id IN (" + ",".join("?" for _ in ids) + ")"
        saved = {t.id: t for t in _load(conn, scope, condition, ids)}
        result = Result(owner_request=isinstance(request, OwnerMessage), visit=visit if changed else None, operation_id=request.operation_id, action=action, changed=changed, thoughts=[saved[key] for key in ids],
                        previous=previous, group=group, project_id=project)
        conn.execute("INSERT INTO workspace_operations VALUES (?,?,'thought',?,?)",
                     (scope, operation, digest, result.model_dump_json()))
        if changed:
            event = action if action in ("create", "edit", "file", "undo") else "edit"
            conn.executemany("INSERT INTO workspace_events VALUES (?,?,?,?,?,?,?)", [
                (scope, operation, t.id, t.revision, event, t.project_id, timestamp) for t in result.thoughts
            ])
        return result


def scheduled(store: PortfolioStore, scope: PortfolioScope) -> list[Thought]:
    with store._transaction() as conn:
        version = validate_workspace(conn)
        if version is None:
            return []
        return _load(conn, scope, f"""t.archived=0 AND NOT {completed_sql(version)} AND t.scheduled_at IS NOT NULL AND (
            t.project_id IS NULL OR EXISTS (
                SELECT 1 FROM workspace_projects p WHERE p.partition=t.partition
                AND p.project_id=t.project_id AND p.placement!='archived'))""", [])


class StripReference(Contract):
    id: str
    title: str
    available: bool


class Board(Contract):
    link_titles: dict[str, str]
    groups: list[Group]
    thoughts: list[Thought]
    references: list[StripReference]


def board(store: PortfolioStore, scope: PortfolioScope, project: str, *, archived: bool = False) -> Board:
    with store._transaction() as conn:
        version = validate_workspace(conn)
        if not version:
            raise PortfolioProjectNotFoundError("Project is unavailable.")
        if archived:
            if not conn.execute("""SELECT 1 FROM workspace_projects
                WHERE partition=? AND project_id=? AND placement='archived'""", (scope, project)).fetchone():
                raise PortfolioProjectNotFoundError("Archived project is unavailable.")
        else:
            _destination(conn, scope, project)
        groups = [] if version == 1 else [Group(**dict(row)) for row in conn.execute(
            "SELECT id,name FROM workspace_groups WHERE partition=? AND project_id=? ORDER BY folded",
            (scope, project),
        )]
        items = store._desk_snapshot(conn, scope, project)["items"]
        return Board(link_titles=store.linked_titles(conn, scope, project), groups=groups, thoughts=_load(conn, scope, "t.project_id=?", [project]),
                     references=[StripReference(id=r.id, title=r.title, available=r.available) for r in items if r.source.kind != "pin"])


def _require_group(conn, scope, project, group_id):
    if group_id is None:
        return None
    row = conn.execute("SELECT id,name FROM workspace_groups WHERE partition=? AND project_id=? AND id=?",
                       (scope, project, group_id)).fetchone()
    if not row:
        raise PortfolioConflictError("Group is no longer available.")
    return Group(**dict(row))


def _add_group(conn, scope, project, group):
    if group.name.casefold() in ("unsorted", "all", "archive") or "\x00" in group.name:
        raise PortfolioConflictError("Choose another group name.")
    try:
        conn.execute("INSERT INTO workspace_groups VALUES (?,?,?,?,?)",
                     (scope, group.id, project, group.name, group.name.casefold()))
    except sqlite3.IntegrityError as exc:
        raise PortfolioConflictError("Group already exists.") from exc


def _update_details(conn, scope, before: Thought, after: Thought):
    _require_group(conn, scope, before.project_id, after.group_id)
    scheduled = after.scheduled_at.isoformat() if after.scheduled_at else None
    if not conn.execute("""UPDATE workspace_thoughts SET archived=?,scheduled_at=?,revision=revision+1
                           WHERE partition=? AND id=? AND project_id IS ? AND revision=?""",
                        (after.archived, scheduled, scope, before.id, before.project_id, before.revision)).rowcount:
        raise PortfolioConflictError("Selection has changed.")
    if before.completed != after.completed:
        if after.completed:
            conn.execute("INSERT INTO workspace_completions VALUES (?,?)", (scope, before.id))
        else:
            conn.execute("DELETE FROM workspace_completions WHERE partition=? AND thought_id=?", (scope, before.id))
    try:
        conn.execute("""INSERT INTO workspace_details(partition,thought_id,group_id,bookmark_project,next_visit_after)
                     VALUES (?,?,?,?,?) ON CONFLICT(partition,thought_id) DO UPDATE SET
                     group_id=excluded.group_id,bookmark_project=excluded.bookmark_project,next_visit_after=excluded.next_visit_after""",
                     (scope, before.id, after.group_id, before.project_id if after.bookmarked else None,
                      str(after.next_visit_after) if after.next_visit_after else None))
    except sqlite3.IntegrityError as exc:
        raise PortfolioConflictError("Bookmark has changed.") from exc


def _organize(conn, scope, request: Organize):
    project, action = request.project_id, request.action
    _destination(conn, scope, project)
    if action == "group":
        group = Group(id=str(uuid4()), name=request.name)
        _add_group(conn, scope, project, group)
        return [], group
    group = _require_group(conn, scope, project, request.group_id)
    selection = {target.id: target.revision for target in request.thoughts}
    placeholders = ",".join("?" for _ in selection)
    rows = _load(conn, scope, f"t.project_id IS ? AND t.id IN ({placeholders})", [project, *selection])
    before = [t for t in rows if selection.get(t.id) == t.revision]
    if len(before) != len(selection):
        raise PortfolioConflictError("Selection has changed.")
    if action == "remove":
        members = conn.execute("SELECT thought_id FROM workspace_details WHERE partition=? AND group_id=?",
                               (scope, group.id))
        if {row[0] for row in members} != selection.keys():
            raise PortfolioConflictError("Group contents have changed.")
    elif any(t.archived != (action == "restore") for t in before):
        raise PortfolioConflictError("Archive status changed.")
    if action in ("complete", "reopen", "bookmark") and any(t.completed != (action == "reopen") for t in before):
        raise PortfolioConflictError("Completion status changed.")
    if action in ("bookmark", "unbookmark"):
        # The first target is the desired thought. Include the displaced bookmark in the guard.
        target = request.thoughts[0].id
        current = conn.execute("SELECT thought_id FROM workspace_details WHERE partition=? AND bookmark_project=?",
                               (scope, project))
        expected = {target} | {row[0] for row in current}
        if selection.keys() != expected or not any(
            t.id == target and t.bookmarked == (action == "unbookmark") for t in before
        ):
            raise PortfolioConflictError("Bookmark has changed.")
        before.sort(key=lambda t: not t.bookmarked)
    for t in before:
        if action in ("remove", "move"):
            patch = {"group_id": None if action == "remove" else request.group_id}
        elif action in _LIFECYCLE:
            patch = {"bookmarked": False, "scheduled_at": None, "next_visit_after": None}
            if action in ("complete", "reopen"):
                patch["completed"] = action == "complete"
            else:
                patch["archived"] = action == "archive"
        else:
            patch = {"bookmarked": action == "bookmark" and t.id == target}
        if action == "move" and t.group_id == request.group_id:
            continue
        _update_details(conn, scope, t, t.model_copy(update=patch))
    if action == "remove":
        conn.execute("DELETE FROM workspace_groups WHERE partition=? AND id=?", (scope, group.id))
    if action == "move":
        before = [t for t in before if t.group_id != request.group_id]
        if not before:
            raise PortfolioConflictError("Already in this group.")
    return before, group


def _revert(conn, scope, prior: Result):
    project = prior.project_id
    if prior.owner_request and prior.action in ("create", "remind"):
        _destination(conn, scope, project)
        current, = prior.thoughts
        restore = prior.previous[0] if prior.previous else current.model_copy(update={"archived": True})
        _update_details(conn, scope, current, restore)
        return [current.id]
    if prior.action not in _LIFECYCLE and (
        not project or prior.action not in ("group", "remove", "move", "bookmark", "unbookmark")
    ):
        raise PortfolioConflictError("Cannot undo this operation.")
    _destination(conn, scope, project)
    if prior.action == "group":
        _require_group(conn, scope, project, prior.group.id)
        if conn.execute("SELECT 1 FROM workspace_details WHERE partition=? AND group_id=?",
                        (scope, prior.group.id)).fetchone():
            raise PortfolioConflictError("Group is in use.")
        conn.execute("DELETE FROM workspace_groups WHERE partition=? AND id=?", (scope, prior.group.id))
    if prior.action == "remove":
        _add_group(conn, scope, project, prior.group)
    for current, old in sorted(zip(prior.thoughts, prior.previous, strict=True), key=lambda pair: pair[1].bookmarked):
        _update_details(conn, scope, current, old)
    if prior.owner_request and prior.action == "move" and prior.group:
        if conn.execute("SELECT 1 FROM workspace_details WHERE partition=? AND group_id=?",
                        (scope, prior.group.id)).fetchone():
            raise PortfolioConflictError("Group is in use.")
        conn.execute("DELETE FROM workspace_groups WHERE partition=? AND id=?", (scope, prior.group.id))
    return [t.id for t in prior.thoughts]
