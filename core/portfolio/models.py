"""Read-only portfolio response contract."""

from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict

PortfolioMode = Literal["demo", "sandbox", "production"]
RepositoryStatus = Literal["never_checked", "complete", "partial", "failed"]


class PortfolioRepository(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    full_name: str
    url: str
    status: RepositoryStatus
    reason_code: str
    last_attempt_at: AwareDatetime | None
    last_usable_at: AwareDatetime | None
    last_complete_at: AwareDatetime | None


class PortfolioItem(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    repository_id: str
    kind: Literal["release", "pull_request"]
    title: str
    url: str
    created_at: AwareDatetime
    published_at: AwareDatetime | None
    merged_at: AwareDatetime | None
    closed_at: AwareDatetime | None


class PortfolioProject(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    name: str
    order: int
    repositories: list[PortfolioRepository]
    items: list[PortfolioItem]
    pin_count: Literal[0] = 0


class PortfolioResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    window_start: AwareDatetime
    window_end: AwareDatetime
    mode: PortfolioMode
    projects: list[PortfolioProject]
