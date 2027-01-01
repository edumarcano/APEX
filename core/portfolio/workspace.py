"""Workspace storage is initialized separately from interpreting legacy choices."""

import sqlite3

from core.persistence_schema import validate_versioned_schema

_SCHEMA = {
    "workspace_projects": """CREATE TABLE workspace_projects (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        placement TEXT NOT NULL CHECK(placement IN ('focus','deck','archived')),
        position INTEGER NOT NULL CHECK(typeof(position) = 'integer' AND position >= 0
            AND (placement != 'focus' OR position < 4)),
        color TEXT CHECK(length(color) = 7 AND color GLOB '#[a-fA-F0-9][a-fA-F0-9][a-fA-F0-9][a-fA-F0-9][a-fA-F0-9][a-fA-F0-9]'),
        completed_at TEXT CHECK(datetime(completed_at) IS NOT NULL OR completed_at IS NULL),
        revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision) = 'integer' AND revision BETWEEN 1 AND 9007199254740991),
        PRIMARY KEY (partition, project_id),
        UNIQUE (partition, placement, position),
        FOREIGN KEY (partition, project_id) REFERENCES portfolio_projects(partition, id)
    )""",
    "workspace_thoughts": """CREATE TABLE workspace_thoughts (
        partition TEXT NOT NULL CHECK(partition IN ('production','sandbox')),
        id TEXT NOT NULL,
        project_id TEXT,
        created_at TEXT,
        edited_at TEXT,
        revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
        text_version INTEGER NOT NULL CHECK(text_version BETWEEN 1 AND revision),
        intent TEXT NOT NULL CHECK(intent IN ('note','thinking','decided')),
        scheduled_at TEXT,
        archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
        PRIMARY KEY (partition,id),
        FOREIGN KEY (partition,project_id) REFERENCES workspace_projects(partition,project_id),
        FOREIGN KEY (partition,id,text_version) REFERENCES workspace_versions(partition,thought_id,version)
            DEFERRABLE INITIALLY DEFERRED
    )""",
    "workspace_versions": """CREATE TABLE workspace_versions (
        partition TEXT NOT NULL,
        thought_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version>=1),
        text TEXT NOT NULL CHECK(length(text)>0),
        saved_at TEXT,
        PRIMARY KEY (partition,thought_id,version),
        FOREIGN KEY (partition,thought_id) REFERENCES workspace_thoughts(partition,id)
    )""",
    "workspace_links": """CREATE TABLE workspace_links (
        partition TEXT NOT NULL,
        thought_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('reference','item','thought')),
        target TEXT NOT NULL,
        PRIMARY KEY (partition,thought_id,kind,target),
        FOREIGN KEY (partition,thought_id) REFERENCES workspace_thoughts(partition,id)
    )""",
    "workspace_pin_aliases": """CREATE TABLE workspace_pin_aliases (
        partition TEXT NOT NULL,
        project_id TEXT NOT NULL,
        reference_id TEXT NOT NULL,
        thought_id TEXT NOT NULL,
        PRIMARY KEY (partition,project_id,reference_id),
        FOREIGN KEY (partition,thought_id) REFERENCES workspace_thoughts(partition,id)
    )""",
    "workspace_events": """CREATE TABLE workspace_events (
        partition TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        thought_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('create','edit','file','undo')),
        project_id TEXT,
        occurred_at TEXT NOT NULL,
        PRIMARY KEY (partition,thought_id,revision),
        FOREIGN KEY (partition,thought_id) REFERENCES workspace_thoughts(partition,id),
        FOREIGN KEY (partition,operation_id) REFERENCES workspace_operations(partition,operation_id)
            DEFERRABLE INITIALLY DEFERRED
    )""",
    "workspace_drafts": """CREATE TABLE workspace_drafts (
        partition TEXT NOT NULL CHECK(partition IN ('production','sandbox')),
        id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
        payload TEXT,
        PRIMARY KEY (partition,id)
    )""",
    "workspace_operations": """CREATE TABLE workspace_operations (
        partition TEXT NOT NULL CHECK(partition IN ('production','sandbox')),
        operation_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        digest BLOB NOT NULL CHECK(length(digest) = 32),
        result TEXT NOT NULL,
        PRIMARY KEY (partition, operation_id)
    )""",
}


_ORGANIZATION = {
    "workspace_groups": """CREATE TABLE workspace_groups (
        partition TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
        name TEXT NOT NULL, folded TEXT NOT NULL,
        PRIMARY KEY(partition,id), UNIQUE(partition,project_id,folded),
        FOREIGN KEY(partition,project_id) REFERENCES workspace_projects(partition,project_id)
    )""",
    "workspace_details": """CREATE TABLE workspace_details (
        partition TEXT NOT NULL, thought_id TEXT NOT NULL, group_id TEXT,
        bookmark_project TEXT, decision_version INTEGER, next_visit_after TEXT,
        PRIMARY KEY(partition,thought_id), UNIQUE(partition,bookmark_project),
        FOREIGN KEY(partition,thought_id) REFERENCES workspace_thoughts(partition,id),
        FOREIGN KEY(partition,group_id) REFERENCES workspace_groups(partition,id),
        FOREIGN KEY(partition,bookmark_project) REFERENCES workspace_projects(partition,project_id),
        FOREIGN KEY(partition,thought_id,decision_version) REFERENCES workspace_versions(partition,thought_id,version)
    )""",
}


_MANAGEMENT = {
    "workspace_milestones": """CREATE TABLE workspace_milestones (
        partition TEXT NOT NULL, project_id TEXT NOT NULL, operation_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('complete','reopen','archive','restore')),
        occurred_at TEXT NOT NULL CHECK(datetime(occurred_at) IS NOT NULL),
        PRIMARY KEY(partition,operation_id),
        FOREIGN KEY(partition,project_id) REFERENCES workspace_projects(partition,project_id)
    )""",
    "workspace_logos": """CREATE TABLE workspace_logos (
        partition TEXT NOT NULL, project_id TEXT NOT NULL, pixels BLOB NOT NULL CHECK(length(pixels)=16384),
        PRIMARY KEY(partition,project_id),
        FOREIGN KEY(partition,project_id) REFERENCES workspace_projects(partition,project_id)
    )""",
}


_HISTORY = {
    "workspace_reference_events": """CREATE TABLE workspace_reference_events (
        partition TEXT NOT NULL, project_id TEXT NOT NULL, reference_id TEXT NOT NULL,
        visit TEXT NOT NULL, occurred_at TEXT NOT NULL CHECK(datetime(occurred_at) IS NOT NULL),
        action TEXT NOT NULL CHECK(action IN ('save','change','delete','place','unplace')),
        FOREIGN KEY(partition,project_id) REFERENCES workspace_projects(partition,project_id)
    )""",
}


_COMPLETION = {
    "workspace_completions": """CREATE TABLE workspace_completions (
        partition TEXT NOT NULL, thought_id TEXT NOT NULL,
        PRIMARY KEY(partition,thought_id),
        FOREIGN KEY(partition,thought_id) REFERENCES workspace_thoughts(partition,id) ON DELETE CASCADE
    )""",
}

_STAGES = (_SCHEMA, _ORGANIZATION, _MANAGEMENT, _HISTORY, _COMPLETION)
WORKSPACE_VERSION = len(_STAGES)


def completed_sql(version: int) -> str:
    """Completion for a workspace_thoughts row aliased as t, including older read-only profiles."""
    if version < 5:
        return "0"
    return """EXISTS (SELECT 1 FROM workspace_completions c
                      WHERE (c.partition,c.thought_id)=(t.partition,t.id))"""


def validate_workspace(conn: sqlite3.Connection) -> int | None:
    version = validate_versioned_schema(
        conn, domain="workspace", version=WORKSPACE_VERSION, legacy_versions=frozenset(range(1, WORKSPACE_VERSION)),
        tables=dict.fromkeys(_SCHEMA, ()),
        optional_tables=dict.fromkeys((name for stage in _STAGES[1:] for name in stage), ()),
    )
    if version is not None:
        definitions = dict(conn.execute("SELECT name,sql FROM sqlite_master WHERE type='table' AND name GLOB 'workspace_*'"))
        for introduced, stage in enumerate(_STAGES, 1):
            for name, sql in stage.items():
                actual = definitions.get(name)
                if version < introduced and not actual:
                    continue
                if not actual or version < introduced or actual.split() != sql.split():
                    raise RuntimeError(f"Invalid workspace definition for {name}.")
    return version


def initialize_workspace(conn: sqlite3.Connection, *, upgrade: bool = False) -> None:
    version = validate_workspace(conn)
    if version is not None and not upgrade:
        return
    for number, stage in enumerate(_STAGES, 1):
        if number <= (version or 0):
            continue
        for sql in stage.values():
            conn.execute(sql)
        if stage is _ORGANIZATION:
            conn.execute("""INSERT INTO workspace_details(partition,thought_id,decision_version)
                            SELECT partition,id,text_version FROM workspace_thoughts WHERE intent='decided'""")
        conn.execute("""INSERT INTO schema_versions VALUES ('workspace', ?)
                        ON CONFLICT(domain) DO UPDATE SET version=excluded.version""", (number,))


def reference_event(conn, keys, visit, action, reference, timestamp):
    if not visit or not validate_workspace(conn) or not conn.execute(
        "SELECT 1 FROM workspace_projects WHERE partition=? AND project_id=?", keys,
    ).fetchone():
        return
    initialize_workspace(conn, upgrade=True)
    conn.execute("INSERT INTO workspace_reference_events VALUES (?,?,?,?,?,?)",
                 (*keys, reference, str(visit), timestamp, action))


def archive_generation(conn: sqlite3.Connection, scope: str, project: str) -> int:
    if (validate_workspace(conn) or 0) < 3:
        return 0
    return conn.execute("""SELECT count(*) FROM workspace_milestones
        WHERE partition=? AND project_id=? AND action='archive'""", (scope, project)).fetchone()[0]
