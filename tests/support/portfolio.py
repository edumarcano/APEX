"""Build historical Portfolio schemas for migration and import tests."""

import sqlite3
from datetime import datetime, timedelta

from core.portfolio.store import (
    _LINK_BLOCK_COLUMN,
    _PIN_RECEIPT_SCHEMA,
    _REFRESH_COLUMNS,
    _SCHEMA,
    _V5_ITEMS,
    _V5_OPEN_SCHEMA,
    _V6_FOCUS_COLUMN,
    _V6_LINK_REVISION_COLUMN,
    _V7_NEXT_UP_INDEX,
    _V7_PIN_STATUS_COLUMN,
    _V8_ACKNOWLEDGEMENTS,
    _V9_PROJECT_CHOICES,
)


def create_legacy_portfolio(conn: sqlite3.Connection, version: int) -> None:
    for name, statement in _SCHEMA.items():
        conn.execute(_V5_ITEMS if version >= 5 and name == "portfolio_items" else statement)
    if version >= 2:
        for table, (column, _) in _REFRESH_COLUMNS.items():
            if version >= 5 and table == "portfolio_items":
                continue
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column}")
    if version >= 3:
        conn.execute(_PIN_RECEIPT_SCHEMA)
    if version >= 4:
        conn.execute(f"ALTER TABLE portfolio_repositories ADD COLUMN {_LINK_BLOCK_COLUMN}")
    if version >= 5:
        for statement in _V5_OPEN_SCHEMA.values():
            conn.execute(statement)
    if version >= 6:
        conn.execute(f"ALTER TABLE portfolio_projects ADD COLUMN {_V6_FOCUS_COLUMN}")
        conn.execute(f"ALTER TABLE portfolio_repositories ADD COLUMN {_V6_LINK_REVISION_COLUMN}")
    if version >= 7:
        conn.execute(f"ALTER TABLE portfolio_pins ADD COLUMN {_V7_PIN_STATUS_COLUMN}")
        conn.execute(_V7_NEXT_UP_INDEX)
    if version >= 8:
        conn.execute(_V8_ACKNOWLEDGEMENTS)
    if version >= 9:
        for statement in _V9_PROJECT_CHOICES.values():
            conn.execute(statement)
    conn.execute("INSERT INTO schema_versions VALUES ('portfolio', ?)", (version,))


def seed_workspace_legacy(conn: sqlite3.Connection) -> None:
    create_legacy_portfolio(conn, 9)
    for number in range(7):
        project = f"local-{number}"
        conn.execute(
            "INSERT INTO portfolio_projects VALUES ('production',?,?,?,?,?)",
            (project, project, number, int(number != 1), "paused" if number == 2 else "active"),
        )
        conn.execute(
            "INSERT INTO portfolio_project_choices(partition,project_id,shortlist_position) VALUES ('production',?,?)",
            (project, 6 - number),
        )
    conn.execute("""INSERT INTO portfolio_repositories(partition,id,project_id,enrollment_slug,canonical_slug)
                    VALUES ('production','repo','local-1','org/old','org/renamed')""")



def seed_version_eight_projects(conn: sqlite3.Connection, now: datetime) -> None:
    """Populate a legacy profile with stable IDs shared by upgrade and launcher checks."""
    create_legacy_portfolio(conn, 8)
    conn.executemany("INSERT INTO portfolio_projects VALUES ('production', ?, ?, ?, 1, 'active')", [
        ("beacon", "Beacon", 0),
        ("atlas", "Atlas quiet project with an intentionally long title for compact layout and keyboard return", 1),
        ("cedar", "Cedar", 2),
    ])
    old = (now - timedelta(days=2)).isoformat()
    conn.executemany(
        """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug, canonical_slug, github_id,
                status, reason_code, last_attempt_at, last_usable_at, last_complete_at)
            VALUES ('production', ?, ?, ?, ?, ?, 'complete', 'ok', ?, ?, ?)""",
        [(f"{id}-repo", id, f"example/{id}", f"example/{id}", i, old, old, old)
         for i, id in enumerate(("beacon", "atlas", "cedar"), start=1)],
    )
    conn.executemany(
        """INSERT INTO portfolio_items(partition, id, project_id, repository_id, kind, source_id, title, url,
                created_at, published_at)
            VALUES ('production', ?, 'beacon', 'beacon-repo', ?, ?, ?, ?, ?, ?)""",
        [
            ("beacon-issue", "issue", "511", "Waiting for approval", "https://github.com/example/beacon/issues/11", old, None),
            ("beacon-release", "release", "512", "Beacon v1 release", "https://github.com/example/beacon/releases/tag/v1", old, old),
        ],
    )
    conn.execute("INSERT INTO portfolio_open_work VALUES ('production', 'beacon', 'beacon-repo', 'issue', 'beacon-issue', 11, ?, NULL, 1)", (old,))
    conn.execute(
        """INSERT INTO portfolio_open_feeds(partition, repository_id, kind, status, reason_code, last_attempt_at)
            VALUES ('production', 'beacon-repo', 'issue', 'complete', 'ok', ?)""",
        (old,),
    )
    conn.execute("INSERT INTO portfolio_acknowledgements VALUES ('production', 'beacon', 'beacon-release')")
    conn.executemany(
        """INSERT INTO portfolio_pins(partition, id, project_id, item_id, text, created_at, updated_at, revision, status)
            VALUES ('production', ?, ?, ?, ?, ?, ?, 1, 'next_up')""",
        [
            ("atlas-pin", "atlas", None, "Original Atlas Next up", old, old),
            ("beacon-pin", "beacon", "beacon-issue", "Original Beacon Next up", old, old),
        ],
    )
    conn.execute("INSERT INTO portfolio_pin_receipts VALUES ('production', 'atlas-pin', zeroblob(32)), "
                 "('production', 'beacon-pin', zeroblob(32)), ('production', 'deleted-pin', NULL)")


def add_version_nine_project_choices(conn: sqlite3.Connection) -> None:
    """Add Packet 1 choices to the populated v8 fixture."""
    for statement in _V9_PROJECT_CHOICES.values():
        conn.execute(statement)
    conn.execute("UPDATE schema_versions SET version=9 WHERE domain='portfolio'")
    conn.execute("INSERT INTO portfolio_home_revisions VALUES ('production', 12)")
    conn.execute("""INSERT INTO portfolio_references VALUES
        ('production', 'beacon', 'saved-plan', 'Original plan', 'link', 'https://example.test/plan'),
        ('production', 'beacon', 'saved-review', 'Issue for review', 'github', 'beacon-issue')""")
    conn.execute("""INSERT INTO portfolio_project_choices VALUES
        ('production', 'beacon', 0, 'saved-plan', 'saved-review', 'Review pending')""")
