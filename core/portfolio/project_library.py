"""Filter and page a single local Project Library snapshot."""

from datetime import UTC, datetime
from hashlib import blake2b
from secrets import token_bytes

from core.portfolio.project_choices import LIBRARY_PAGE_SIZE, ProjectLibraryQuery, ProjectLibraryRow

_CURSOR_KEY = token_bytes(32)


def matches(row: ProjectLibraryRow, request: ProjectLibraryQuery, labels: list[str]) -> bool:
    if request.source and row.source != request.source:
        return False
    active = row.state in ("note", "next_up")
    if request.scope == "issues" and (row.item_kind != "issue" or row.state != "open"):
        return False
    if request.scope == "pull_requests" and (row.item_kind != "pull_request" or row.state != "open"):
        return False
    if request.scope == "pins" and not active:
        return False
    if request.scope == "saved" and row.key.kind != "reference":
        return False
    state = request.state
    if state and state not in (row.state, row.item_kind):
        if not {
            "active": active,
            "draft": row.draft is True,
            "history": row.state in ("closed", "merged", "published"),
            "saved": row.reference_id is not None,
            "in_focus": row.in_focus,
        }.get(state):
            return False
    query = request.query.strip().casefold()
    return not query or any(query in text.casefold() for text in (row.title, row.source, *labels))


def ordered_page(
    rows: list[ProjectLibraryRow], request: ProjectLibraryQuery, binding: bytes,
) -> tuple[list[ProjectLibraryRow], str | None] | None:
    rows.sort(key=lambda row: (row.key.kind, row.key.id))
    if request.sort == "title":
        rows.sort(key=lambda row: row.title.casefold())
    else:
        recent = request.sort == "recent"
        missing = (datetime.min if recent else datetime.max).replace(tzinfo=UTC)
        rows.sort(key=lambda row: row.updated_at or missing, reverse=recent)
    if request.group_by_source:
        rows.sort(key=lambda row: row.source)

    if len(rows) <= LIBRARY_PAGE_SIZE:
        return (rows, None) if request.cursor is None else None

    # Only issue tokens for real page boundaries of this exact, visible result set.
    snapshot = blake2b(key=_CURSOR_KEY, digest_size=24)
    snapshot.update(binding)
    snapshot.update(request.model_dump_json(exclude={"cursor"}).encode())
    for row in rows:
        snapshot.update(row.model_dump_json().encode())

    def cursor(offset: int) -> str:
        digest = snapshot.copy()
        digest.update(str(offset).encode())
        return digest.hexdigest()

    start = 0
    if request.cursor is not None:
        for start in range(LIBRARY_PAGE_SIZE, len(rows), LIBRARY_PAGE_SIZE):
            if request.cursor == cursor(start):
                break
        else:
            return None
    end = start + LIBRARY_PAGE_SIZE
    return rows[start:end], cursor(end) if end < len(rows) else None
