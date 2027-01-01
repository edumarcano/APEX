"""Rehearse the workspace upgrade without opening the source for writes."""

import json
from itertools import zip_longest
import shutil
import sqlite3
from hashlib import sha256
from uuid import uuid4
from collections import Counter
from collections.abc import Iterator, Mapping
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path

from core.host.profile_lock import ProfileLock
from core.persistence_validation import validate_persistence
from core.portfolio.models import PortfolioScope
from core.portfolio.store import PortfolioConflictError, PortfolioStore, PortfolioStoreError
from core.portfolio.workspace import WORKSPACE_VERSION, initialize_workspace, validate_workspace


@dataclass(frozen=True)
class LegacyProject:
    partition: PortfolioScope
    id: str
    tracked: bool
    focus: str | None
    rank: int | None
    start: str | None
    waiting: str | None
    reason: str | None


@dataclass(frozen=True)
class Inventory:
    portfolio_version: int | None
    workspace_version: int | None
    projects: tuple[LegacyProject, ...]
    placements: tuple[tuple[str, str, str, int], ...]
    counts: dict[tuple[str, str], int]


def inventory(conn: sqlite3.Connection) -> Inventory:
    version = PortfolioStore.validate_schema(conn)
    if version is None:
        return Inventory(None, None, (), (), {})
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    counts = {}
    for table in ("portfolio_projects", "portfolio_repositories", "portfolio_pins", "portfolio_references",
                  "portfolio_desk_items", "portfolio_acknowledgements"):
        if table in tables:
            for scope, count in conn.execute(f"SELECT partition,count(*) FROM {table} GROUP BY partition"):
                counts[scope, table] = count
    focus = "p.focus" if version >= 6 else "NULL"
    choices = "c.shortlist_position,c.start_here_id,c.waiting_reference_id,c.waiting_reason"
    join = "LEFT JOIN portfolio_project_choices c ON (p.partition,p.id)=(c.partition,c.project_id)"
    if version < 9:
        choices, join = "NULL,NULL,NULL,NULL", ""
    rows = conn.execute(f"""SELECT p.partition,p.id,p.tracked,{focus},{choices}
        FROM portfolio_projects p {join} ORDER BY p.partition,p.sort_order""")
    projects = tuple(LegacyProject(*row) for row in rows)
    placements = tuple(tuple(row) for row in conn.execute(
        """SELECT partition,project_id,reference_id,position FROM portfolio_desk_items
           ORDER BY partition,project_id,position"""
    )) if version >= 12 else ()
    return Inventory(version, validate_workspace(conn), projects, placements, counts)


def plan_projects(source: tuple[LegacyProject, ...], selections: Mapping[PortfolioScope, str]) -> tuple[list[tuple], list[str]]:
    rows, unresolved = [], []
    for scope in ("production", "sandbox"):
        projects = [p for p in source if p.partition == scope]
        live = [p for p in projects if p.tracked]
        shortlist = sorted((p for p in live if p.rank is not None and p.focus == "active"), key=lambda p: p.rank)
        focus = shortlist[:4]
        if scope in selections:
            if focus or selections[scope] not in {p.id for p in live}:
                raise PortfolioConflictError("Invalid focus selection.")
            focus = [p for p in live if p.id == selections[scope]]
        elif live and not focus:
            unresolved.append(scope)
        positions = Counter()
        shortlisted = {p.id for p in shortlist}
        ordered = shortlist + [p for p in projects if p.id not in shortlisted]
        for project in ordered:
            placement = "archived" if not project.tracked else "focus" if project in focus else "deck"
            rows.append((scope, project.id, placement, positions[placement]))
            positions[placement] += 1
    return rows, unresolved


@dataclass
class Rehearsal:
    source: Inventory
    unresolved_focus: list[str]
    planned: list[tuple]
    scratch: sqlite3.Connection


def import_pins(conn: sqlite3.Connection, projects: tuple[LegacyProject, ...]) -> None:
    """Keep pin identities and aliases. No invented activity or dates for legacy text."""
    scopes = {(p.partition,) for p in projects}
    conn.executemany("""INSERT INTO workspace_thoughts
        (partition,id,project_id,created_at,edited_at,revision,text_version,intent,archived)
        SELECT partition,id,project_id,created_at,updated_at,revision,1,'note',status='done'
        FROM portfolio_pins WHERE partition=?""", scopes)
    conn.executemany("""INSERT INTO workspace_versions
        SELECT partition,id,1,text,updated_at FROM portfolio_pins WHERE partition=?""", scopes)
    conn.executemany("""INSERT INTO workspace_links
        SELECT partition,id,'item',item_id FROM portfolio_pins WHERE partition=? AND item_id IS NOT NULL""", scopes)
    conn.executemany("""INSERT INTO workspace_pin_aliases
        SELECT r.partition,r.project_id,r.id,p.id FROM portfolio_references r JOIN portfolio_pins p
          ON (p.partition,p.project_id,p.id)=(r.partition,r.project_id,r.source_value)
        WHERE r.partition=? AND r.source_kind='pin'""", scopes)
    for project in projects:
        if project.start:
            target = conn.execute("""SELECT a.thought_id FROM workspace_pin_aliases a
                JOIN workspace_thoughts t ON (t.partition,t.id)=(a.partition,a.thought_id)
                WHERE a.partition=? AND a.project_id=? AND a.reference_id=? AND t.archived=0""",
                (project.partition, project.id, project.start)).fetchone()
            if target:
                conn.execute("INSERT INTO workspace_details(partition,thought_id,bookmark_project) VALUES (?,?,?)",
                             (project.partition, target[0], project.id))
        _place_sources(conn, project)
        if not project.reason:
            continue
        identity = f"waiting:{project.id}"
        conn.execute("""INSERT INTO workspace_thoughts
            (partition,id,project_id,revision,text_version,intent) VALUES (?,?,?,1,1,'note')""",
            (project.partition, identity, project.id))
        conn.execute("INSERT INTO workspace_versions VALUES (?,?,1,?,NULL)",
                     (project.partition, identity, project.reason))
        if project.waiting:
            target = conn.execute("""SELECT thought_id FROM workspace_pin_aliases
                WHERE partition=? AND project_id=? AND reference_id=?""",
                (project.partition, project.id, project.waiting)).fetchone()
            kind, key = ("thought", target[0]) if target else ("reference", project.waiting)
            conn.execute("INSERT INTO workspace_links VALUES (?,?,?,?)", (project.partition, identity, kind, key))



@contextmanager
def rehearse(root: Path, *, focus: Mapping[PortfolioScope, str] | None = None) -> Iterator[Rehearsal]:
    """Hold the profile lease only for a consistent read. Copies live in memory."""
    root = root.resolve(strict=True)
    path = root / "apex_memory.db"
    with closing(sqlite3.connect(":memory:")) as backup, closing(sqlite3.connect(":memory:")) as scratch:
        with ProfileLock(root):
            if path.is_symlink():
                raise PortfolioStoreError("Cannot rehearse a database outside the profile lease.")
            if path.exists():
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as original:
                    original.execute("BEGIN")
                    validate_persistence(original, check_integrity=True)
                    source = inventory(original)
                    original.backup(backup)
            else:
                source = inventory(backup)
        backup.backup(scratch)
        validate_persistence(scratch, check_integrity=True)
        if inventory(scratch) != source:
            raise PortfolioStoreError("Restored inventory does not match.")
        # Capture legacy roles above, before supported Portfolio upgrades can retire them.
        store = PortfolioStore(scratch)
        try:
            existing = [] if source.workspace_version is None else [tuple(row) for row in scratch.execute(
                "SELECT partition,project_id,placement,position FROM workspace_projects ORDER BY partition,position"
            )]
            mapped = {(partition, project) for partition, project, _, _ in existing}
            pending = tuple(p for p in source.projects if (p.partition, p.id) not in mapped)
            mapped_partitions = {key[0] for key in mapped}
            if any(p.partition in mapped_partitions for p in pending):
                raise PortfolioConflictError("Review mixed legacy and workspace projects before conversion.")
            rows, unresolved = plan_projects(pending, focus or {})
            if not unresolved:
                with store._transaction(write=True) as conn:
                    _convert(conn, pending, rows)
            PortfolioStore.validate_schema(scratch)
            if scratch.execute("PRAGMA foreign_key_check").fetchone() or scratch.execute(
                "PRAGMA integrity_check"
            ).fetchone()[0] != "ok":
                raise PortfolioStoreError("Workspace rehearsal failed integrity checks.")
            yield Rehearsal(source, unresolved, existing + rows, scratch)
        finally:
            store.close()


def _place_sources(conn, project):
    keys = project.partition, project.id
    source_ids = {r[0] for r in conn.execute(
        "SELECT id FROM portfolio_references WHERE partition=? AND project_id=? AND source_kind!='pin'", keys)}
    placed = [r[0] for r in conn.execute("""SELECT reference_id FROM portfolio_desk_items
        WHERE partition=? AND project_id=? ORDER BY position""", keys)]
    ordered = dict.fromkeys([*([project.start] if project.start in source_ids else []), *placed,
                             *([project.waiting] if project.waiting in source_ids else [])])
    conn.execute("DELETE FROM portfolio_desk_items WHERE partition=? AND project_id=?", keys)
    conn.executemany("INSERT INTO portfolio_desk_items VALUES (?,?,?,?)",
                     [(*keys, ref, i) for i, ref in enumerate(ordered)])
    # Retain pin placement identities for recovery. The visible strip filters aliases.
    conn.execute("""UPDATE portfolio_project_choices SET start_here_id=NULL,waiting_reference_id=NULL,
        waiting_reason=NULL WHERE partition=? AND project_id=?""", keys)


def _convert(conn, projects, rows):
    initialize_workspace(conn, upgrade=True)
    conn.executemany("INSERT INTO workspace_projects(partition,project_id,placement,position) VALUES (?,?,?,?)", rows)
    if projects:
        import_pins(conn, projects)
        for scope in {p.partition for p in projects}:
            missing = conn.execute("""SELECT 1 FROM portfolio_pins p LEFT JOIN workspace_thoughts t
                ON (p.partition,p.project_id,p.id)=(t.partition,t.project_id,t.id)
                LEFT JOIN workspace_versions v ON (v.partition,v.thought_id,v.version)=(t.partition,t.id,1)
                WHERE p.partition=? AND (v.text IS NULL OR v.text!=p.text OR t.archived!=(p.status='done')
                    OR t.created_at IS NOT p.created_at OR t.edited_at IS NOT p.updated_at) LIMIT 1""", (scope,))
            if missing.fetchone():
                raise PortfolioStoreError("Thought verification failed.")
    conn.execute("UPDATE schema_versions SET version=14 WHERE domain='portfolio'")
    if conn.execute("PRAGMA foreign_key_check").fetchone():
        raise PortfolioStoreError("Invalid converted relationships.")


def _pending(conn, source, scope):
    projects = tuple(p for p in source.projects if p.partition == scope)
    if not source.workspace_version:
        return projects
    mapped = {r[0] for r in conn.execute("SELECT project_id FROM workspace_projects WHERE partition=?", (scope,))}
    remaining = tuple(p for p in projects if p.id not in mapped)
    if mapped and remaining:
        raise PortfolioConflictError("Mixed ownership requires recovery.")
    return remaining


def _recovery_digest(target: Path) -> bytes:
    digest = sha256()
    for path in (target, target.parent / "config.json", target.parent / "config.local.json"):
        if path.is_symlink() or target.parent.is_symlink():
            raise PortfolioStoreError("Linked recovery files are unsupported.")
        if path == target or path.exists():
            digest.update(path.name.encode())
            with path.open("rb") as stream:
                while chunk := stream.read(1024 * 1024):
                    digest.update(chunk)
    return digest.digest()


def preflight(path: Path) -> Path | None:
    """Called under the host profile lock before the first writable constructor."""
    if not path.exists():
        return None
    if path.is_symlink():
        raise PortfolioStoreError("Cannot upgrade a linked database.")
    path = path.resolve()
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as original:
        original.execute("BEGIN")
        source = inventory(original)
        needs_schema = source.workspace_version is not None and source.workspace_version < WORKSPACE_VERSION
        if not needs_schema and not any(_pending(original, source, part) for part in ("production", "sandbox")):
            return None
        validate_persistence(original, check_integrity=True)
        configs = [path.parent / name for name in ("config.json", "config.local.json")]

        def matches(target: Path) -> bool:
            if target.is_symlink() or not target.is_file():
                return False
            for file in configs:
                copied = target.parent / file.name
                if copied.is_symlink() or copied.exists() != (file.is_file() and not file.is_symlink()):
                    return False
                if copied.exists() and copied.read_bytes() != file.read_bytes():
                    return False
            with closing(sqlite3.connect(target.as_uri() + "?mode=ro", uri=True)) as check:
                validate_persistence(check, check_integrity=True)
                return inventory(check) == source and all(
                    a == b for a, b in zip_longest(check.iterdump(), original.iterdump())
                )

        # Never overwrite a previous recovery point, including a damaged one.
        candidates = [d for d in path.parent.glob("workspace-recovery-*")
                      if d.is_dir() and not d.is_symlink() and not d.is_junction()]
        if candidates:
            try:
                previous = max(candidates, key=lambda d: d.stat().st_mtime_ns) / path.name
                if matches(previous):
                    return previous
            except (OSError, sqlite3.Error, ValueError, RuntimeError):
                pass
        folder = path.parent / ("workspace-recovery-" + uuid4().hex)
        folder.mkdir(mode=0o700)
        try:
            for file in configs:
                if file.is_file() and not file.is_symlink():
                    shutil.copyfile(file, folder / file.name)
            target = folder / path.name
            with closing(sqlite3.connect(target)) as backup:
                original.backup(backup)
            if not matches(target):
                raise PortfolioStoreError("Recovery copy differs from the original.")
            return target
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise


def upgrade(store, scope, *, focus=None, confirm=None):
    """Preview on a disposable copy and compare the same inputs at commit."""
    with closing(sqlite3.connect(":memory:")) as scratch:
        with store._transaction() as conn:
            conn.backup(scratch)
        scratch.row_factory = sqlite3.Row
        source = inventory(scratch)
        projects = _pending(scratch, source, scope)
        if not projects:
            return {"ready": True}
        rows, unresolved = plan_projects(projects, {scope: focus} if focus else {})
        def fingerprint(db):
            digest = sha256()
            for name in ("projects", "pins", "project_choices", "references", "desk_items"):
                for r in db.execute(f"SELECT * FROM portfolio_{name} WHERE partition=? ORDER BY rowid", (scope,)):
                    digest.update(json.dumps(tuple(r)).encode())
            return digest.hexdigest()
        proof = fingerprint(scratch)
        names = dict(scratch.execute("SELECT id,name FROM portfolio_projects WHERE partition=?", (scope,)))
        if not unresolved:
            scratch.execute("PRAGMA foreign_keys=ON")
            with scratch:
                _convert(scratch, projects, rows)
            scratch.row_factory = None
            validate_persistence(scratch, check_integrity=True)
        if confirm is None:
            return dict(ready=False, proof=proof, choose=bool(unresolved),
                        pins=source.counts.get((scope, "portfolio_pins"), 0),
                        references=source.counts.get((scope, "portfolio_references"), 0),
                        projects=[dict(id=pid, name=names[pid], placement=place) for _,pid,place,_ in rows])
        if unresolved or proof != confirm:
            raise PortfolioConflictError("Review the current upgrade preview.")
        if store.workspace_host:
            try:
                if not store.recovery or _recovery_digest(store.recovery) != store.recovery_digest:
                    raise PortfolioConflictError("Recovery copy changed. Restart before upgrading.")
            except OSError as exc:
                raise PortfolioStoreError("Recovery copy unavailable.") from exc
        with store._transaction(write=True) as conn:
            if fingerprint(conn) != proof or _pending(conn, inventory(conn), scope) != projects:
                raise PortfolioConflictError("Project data changed.")
            _convert(conn, projects, rows)
            store._advance_home_revision(conn, scope)
        return {"ready": True}


def prepare_workspace(store, recovery, *, demo=False):
    """A real host owns one writer. Demo is ephemeral and needs no upgrade decision."""
    digest = _recovery_digest(recovery) if recovery else None
    with store._transaction(write=True) as conn:
        source = inventory(conn)
        if source.workspace_version is not None and source.workspace_version < WORKSPACE_VERSION:
            if not demo:
                if not recovery or not recovery.is_file():
                    raise PortfolioStoreError("Missing workspace recovery copy.")
                with closing(sqlite3.connect(recovery.as_uri() + "?mode=ro", uri=True)) as backup:
                    validate_persistence(backup, check_integrity=True)
                    # DEV_MODE may seed Portfolio rows between preflight and activation.
                    if validate_workspace(backup) != source.workspace_version or any(
                        a != b for a, b in zip_longest(
                            backup.iterdump(filter="workspace_%"), conn.iterdump(filter="workspace_%")
                        )
                    ):
                        raise PortfolioStoreError("Recovery inventory changed.")
            initialize_workspace(conn, upgrade=True)
        pending = _pending(conn, source, "sandbox")
        if pending and (demo or (all(p.id.startswith("synthetic-project-") for p in pending))):
            live = next((p.id for p in pending if p.tracked), None)
            rows, unresolved = plan_projects(pending, {})
            if unresolved and live:
                rows, unresolved = plan_projects(pending, {"sandbox": live})
            _convert(conn, pending, rows)
        if not source.projects or not any(_pending(conn, inventory(conn), scope) for scope in ("production", "sandbox")):
            _convert(conn, (), [])
    store.recovery_digest = digest
    store.recovery = recovery
    store.workspace_host = True
