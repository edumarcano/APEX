"""Synthetic portfolio fixtures anchored to an injected, timezone-aware clock."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from core.portfolio.models import (
    PortfolioItem,
    PortfolioMode,
    PortfolioProject,
    PortfolioRepository,
    PortfolioResponse,
    RepositoryStatus,
)

WINDOW_DAYS = 56


@dataclass(frozen=True)
class _ProjectFixture:
    name: str
    slug: str
    status: RepositoryStatus
    reason_code: str
    pull_request_days: tuple[float, ...] = ()
    release_days: tuple[float, ...] = ()


# All names label synthetic examples, never activity from the owner's repositories.
DEMO_PROJECTS = (
    _ProjectFixture(
        "APEX", "apex", "complete", "complete",
        (1, 1.1, 1.2, 1.3, 1.4, 2, 2.1, 2.2, 3, 4, 6, 9, 12, 18, 24, 33, 42, 54),
        (2, 19, 44),
    ),
    _ProjectFixture("Vulpes", "vulpes", "complete", "complete", (3, 8, 14, 25, 39), (12,)),
    _ProjectFixture("Remora", "remora", "partial", "page_limit", (4, 9, 20, 35), (21,)),
    _ProjectFixture("Interests", "interests", "never_checked", "never_checked"),
    _ProjectFixture("Mimus", "mimus", "failed", "request_failed", (18, 40), (32,)),
    _ProjectFixture("Tyto", "tyto", "complete", "complete"),
)


def utc_now() -> datetime:
    return datetime.now(UTC)


def build_portfolio(
    mode: PortfolioMode, *, clock: Callable[[], datetime] = utc_now
) -> PortfolioResponse:
    """Build one 56-day UTC snapshot without persistence or connector access."""
    now = clock()
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Portfolio clock must return a timezone-aware datetime")
    now = now.astimezone(UTC)
    projects: list[PortfolioProject] = []
    if mode in ("demo", "sandbox"):
        for order, fixture in enumerate(DEMO_PROJECTS):
            repository_id = f"synthetic-repository-{fixture.slug}"
            url = f"https://github.com/example/{fixture.slug}"
            checked = fixture.status != "never_checked"
            complete = fixture.status == "complete"
            last_usable_at = now - timedelta(days=10) if fixture.status == "failed" else now
            last_complete_at = now if complete else now - timedelta(days=60)
            repository = PortfolioRepository(
                id=repository_id,
                full_name=f"example/{fixture.slug}",
                url=url,
                status=fixture.status,
                reason_code=fixture.reason_code,
                last_attempt_at=now if checked else None,
                last_usable_at=last_usable_at if checked else None,
                last_complete_at=last_complete_at if checked else None,
            )
            items: list[PortfolioItem] = []
            for number, days in enumerate(fixture.pull_request_days, start=1):
                merged_at = now - timedelta(days=days)
                items.append(
                    PortfolioItem(
                        id=f"synthetic-{fixture.slug}-pr-{number}",
                        repository_id=repository_id,
                        kind="pull_request",
                        title=f"Synthetic change {number}",
                        url=f"{url}/pull/{number}",
                        created_at=merged_at - timedelta(hours=6),
                        published_at=None,
                        merged_at=merged_at,
                        closed_at=merged_at,
                    )
                )
            for number, days in enumerate(fixture.release_days, start=1):
                published_at = now - timedelta(days=days)
                items.append(
                    PortfolioItem(
                        id=f"synthetic-{fixture.slug}-release-{number}",
                        repository_id=repository_id,
                        kind="release",
                        title=f"Synthetic release {number}",
                        url=f"{url}/releases/tag/demo-{number}",
                        created_at=published_at - timedelta(hours=1),
                        published_at=published_at,
                        merged_at=None,
                        closed_at=None,
                    )
                )
            items.sort(
                key=lambda item: item.published_at or item.merged_at or item.created_at,
                reverse=True,
            )
            projects.append(
                PortfolioProject(
                    id=f"synthetic-project-{fixture.slug}",
                    name=fixture.name,
                    order=order,
                    repositories=[repository],
                    items=items,
                )
            )
    return PortfolioResponse(
        window_start=now - timedelta(days=WINDOW_DAYS),
        window_end=now,
        mode=mode,
        projects=projects,
    )
