"""Build historical Portfolio schemas for migration and import tests."""

import sqlite3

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
    conn.execute("INSERT INTO schema_versions VALUES ('portfolio', ?)", (version,))
