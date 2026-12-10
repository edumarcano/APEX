"""Build Portfolio schemas that predate open-work collection."""

import sqlite3

from core.portfolio.store import _LINK_BLOCK_COLUMN, _PIN_RECEIPT_SCHEMA, _REFRESH_COLUMNS, _SCHEMA


def create_legacy_portfolio(conn: sqlite3.Connection, version: int) -> None:
    for statement in _SCHEMA.values():
        conn.execute(statement)
    if version >= 2:
        for table, (column, _) in _REFRESH_COLUMNS.items():
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column}")
    if version >= 3:
        conn.execute(_PIN_RECEIPT_SCHEMA)
    if version == 4:
        conn.execute(f"ALTER TABLE portfolio_repositories ADD COLUMN {_LINK_BLOCK_COLUMN}")
    conn.execute("INSERT INTO schema_versions VALUES ('portfolio', ?)", (version,))
