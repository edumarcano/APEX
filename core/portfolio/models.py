"""Portfolio request and response contracts."""

import re
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

PortfolioMode = Literal["demo", "sandbox", "production"]
PortfolioScope = Literal["production", "sandbox"]
RepositoryStatus = Literal["never_checked", "complete", "partial", "failed"]
ProjectName = Annotated[
    str,
    StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00]+$"),
]
PinText = Annotated[
    str,
    StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=2000, pattern=r"^[^\x00]+$"),
]
_REPOSITORY_SLUG = re.compile(r"[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*/[a-zA-Z0-9._-]{1,100}")
WINDOW_DAYS = 56


def portfolio_window(now: datetime) -> tuple[datetime, datetime]:
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Portfolio clock must return a timezone-aware datetime")
    end = now.astimezone(UTC)
    return end - timedelta(days=WINDOW_DAYS), end


class PortfolioEnrollment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: ProjectName
    repository: Annotated[str, StringConstraints(strict=True, strip_whitespace=True, max_length=140)]

    @field_validator("repository")
    @classmethod
    def _normalize_repository(cls, value: str) -> str:
        owner, _, repo = value.partition("/")
        if len(owner) > 39 or repo in (".", "..") or _REPOSITORY_SLUG.fullmatch(value) is None:
            raise ValueError("Use a GitHub repository slug in owner/repo format")
        return value.lower()


class PortfolioProjectPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, json_schema_extra={"minProperties": 1})

    name: ProjectName | SkipJsonSchema[None] = Field(default_factory=lambda: None)
    tracked: StrictBool | SkipJsonSchema[None] = Field(default_factory=lambda: None)

    @field_validator("name", "tracked")
    @classmethod
    def _reject_null(cls, value: str | bool | None) -> str | bool:
        if value is None:
            raise ValueError("Portfolio patch values cannot be null")
        return value

    @model_validator(mode="after")
    def _require_changes(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("Provide a project name or tracked state")
        return self


class PortfolioRepository(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    full_name: str
    url: str | None
    status: RepositoryStatus
    reason_code: str
    last_attempt_at: AwareDatetime | None
    last_usable_at: AwareDatetime | None
    last_complete_at: AwareDatetime | None
    retry_at: AwareDatetime | None = None
    latest_event_at: AwareDatetime | None = None
    latest_event_title: str | None = None
    latest_event_url: str | None = None


class PortfolioItem(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    repository_id: str
    kind: Literal["release", "pull_request"]
    title: str
    url: str | None
    created_at: AwareDatetime
    published_at: AwareDatetime | None
    merged_at: AwareDatetime | None
    closed_at: AwareDatetime | None
    prerelease: bool = False


class PortfolioPinMarker(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    item_id: str | None = None
    created_at: AwareDatetime


class PortfolioPinCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    text: PinText
    item_id: str | None = None


class PortfolioPinPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    text: PinText
    expected_revision: Annotated[int, Field(strict=True, gt=0)]


class PortfolioPin(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    project_id: str
    item_id: str | None
    anchor_title: str | None
    text: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    revision: int


class PortfolioPinPage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    pins: list[PortfolioPin]
    next_cursor: str | None


class PortfolioProject(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    name: str
    order: int
    repositories: list[PortfolioRepository]
    items: list[PortfolioItem]
    tracked: bool = True
    pin_count: int = Field(default=0, ge=0)
    pin_markers: list[PortfolioPinMarker] = Field(default_factory=list)


class PortfolioResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    window_start: AwareDatetime
    window_end: AwareDatetime
    mode: PortfolioMode
    projects: list[PortfolioProject]
