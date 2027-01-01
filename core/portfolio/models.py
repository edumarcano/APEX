"""Portfolio request and response contracts."""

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

from clients.github_client import GITHUB_REPOSITORY_SLUG_MAX_LENGTH, GitHubOpenKind, is_github_repository_slug

PortfolioMode = Literal["demo", "sandbox", "production"]
PortfolioScope = Literal["production", "sandbox"]
ProjectFocus = Literal["active", "paused"]
PinStatus = Literal["note", "next_up", "done"]
RepositoryStatus = Literal["never_checked", "complete", "partial", "failed"]
OPEN_WORK_KINDS: tuple[GitHubOpenKind, ...] = ("pull_request", "issue")
OPEN_WORK_PREVIEW_SIZE = 2
MAX_LINK_REVISION = (1 << 53) - 1
LinkRevision = Annotated[int, Field(strict=True, ge=0, le=MAX_LINK_REVISION)]
ProjectName = Annotated[
    str,
    StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00]+$"),
]
PinText = Annotated[
    str,
    StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=2000, pattern=r"^[^\x00]+$"),
]
PortfolioItemId = Annotated[str, StringConstraints(strict=True, pattern=r"^[^\x00]+$")]
WINDOW_DAYS = 56


def portfolio_window(now: datetime) -> tuple[datetime, datetime]:
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Portfolio clock must return a timezone-aware datetime")
    end = now.astimezone(UTC)
    return end - timedelta(days=WINDOW_DAYS), end


# A 64px square of RGBA pixels, never an executable file or external URL.
ProjectLogo = Annotated[str, StringConstraints(min_length=32768, max_length=32768, pattern="^[0-9a-f]+$")]


class LocalProjectCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: ProjectName
    color: Annotated[str, StringConstraints(pattern=r"^#[a-fA-F0-9]{6}$")] | None = None
    operation_id: UUID
    logo: ProjectLogo | None = None


class ManageProject(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    operation_id: UUID
    expected_revision: LinkRevision
    project_revision: LinkRevision
    action: Literal["edit", "complete", "reopen", "archive", "restore"]
    replacement: PortfolioItemId | None = None
    name: ProjectName | None = None
    color: Annotated[str, StringConstraints(pattern=r"^#[a-fA-F0-9]{6}$")] | None = None
    logo: ProjectLogo | None = None

    @model_validator(mode="after")
    def valid_action(self) -> Self:
        if self.action == "edit":
            if not self.name:
                raise ValueError("A name is required.")
        elif self.model_fields_set.intersection({"name", "color", "logo"}):
            raise ValueError("Unexpected identity changes.")
        if self.replacement and self.action != "archive":
            raise ValueError("Unexpected replacement.")
        return self


class Arrangement(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    operation_id: UUID
    expected_revision: LinkRevision
    focus: tuple[PortfolioItemId, ...] = Field(min_length=1, max_length=4)
    deck: tuple[PortfolioItemId, ...]

    @model_validator(mode="after")
    def unique_projects(self) -> Self:
        if len(set(self.focus + self.deck)) != len(self.focus) + len(self.deck):
            raise ValueError("Each project needs one position.")
        return self


class StarActivity(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    saved: int = 0
    active: int = 0
    days_since_edit: float = 60
    weeks: int = 0


class WorkspaceProject(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    name: ProjectName
    bookmark: str | None = None
    has_logo: bool = False
    activity: StarActivity = StarActivity()
    placement: Literal["focus", "deck", "archived"]
    position: int
    color: str | None
    completed_at: AwareDatetime | None
    revision: int


class WorkspaceSnapshot(BaseModel):
    mode: PortfolioMode
    revision: LinkRevision
    projects: list[WorkspaceProject]


class RepositoryAttachment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    repository: Annotated[
        str, StringConstraints(strict=True, strip_whitespace=True, max_length=GITHUB_REPOSITORY_SLUG_MAX_LENGTH),
    ]

    @field_validator("repository")
    @classmethod
    def _normalize_repository(cls, value: str) -> str:
        if not is_github_repository_slug(value):
            raise ValueError("Use a GitHub repository slug in owner/repo format")
        return value.lower()


class PortfolioEnrollment(RepositoryAttachment):
    name: ProjectName


class PortfolioProjectPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, json_schema_extra={"minProperties": 1})

    name: ProjectName | SkipJsonSchema[None] = Field(default_factory=lambda: None)
    tracked: StrictBool | SkipJsonSchema[None] = Field(default_factory=lambda: None)
    focus: ProjectFocus | SkipJsonSchema[None] = Field(default_factory=lambda: None)

    @field_validator("name", "tracked", "focus")
    @classmethod
    def _reject_null(cls, value: str | bool | None) -> str | bool:
        if value is None:
            raise ValueError("Portfolio patch values cannot be null")
        return value

    @model_validator(mode="after")
    def _require_changes(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("Provide a project name, tracked state, or focus")
        return self


class OpenWorkCoverage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    status: RepositoryStatus = "never_checked"
    reason_code: str = "never_checked"
    last_attempt_at: AwareDatetime | None = None
    last_usable_at: AwareDatetime | None = None
    last_complete_at: AwareDatetime | None = None
    retry_at: AwareDatetime | None = None
    cached_count: int = Field(default=0, ge=0)
    confirmed_count: int = Field(default=0, ge=0)


class OpenWorkItem(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    repository_id: str
    kind: GitHubOpenKind
    number: int
    title: str
    url: str | None
    updated_at: AwareDatetime
    draft: bool | None
    confirmed: bool


class PortfolioIssue(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    item_id: str
    repository_id: str
    link_revision: LinkRevision
    number: int
    repository: str
    title: str
    state: Literal["open", "closed"]
    body: str
    labels: list[str]
    milestone: str | None
    url: str


class OpenWorkPreview(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    coverage: OpenWorkCoverage = Field(default_factory=OpenWorkCoverage)
    items: list[OpenWorkItem] = Field(default_factory=list)


class RepositoryLink(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    url: str | None
    revision: LinkRevision


class OpenWorkPage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    items: list[OpenWorkItem]
    coverage: dict[str, OpenWorkCoverage]
    repository_links: dict[str, RepositoryLink]
    next_cursor: str | None


class PortfolioRepository(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    full_name: str
    url: str | None
    link_revision: LinkRevision
    status: RepositoryStatus
    reason_code: str
    last_attempt_at: AwareDatetime | None
    last_usable_at: AwareDatetime | None
    last_complete_at: AwareDatetime | None
    retry_at: AwareDatetime | None = None
    latest_event_at: AwareDatetime | None = None
    latest_event_title: str | None = None
    latest_event_url: str | None = None
    open_work: dict[GitHubOpenKind, OpenWorkPreview] = Field(
        default_factory=lambda: {kind: OpenWorkPreview() for kind in OPEN_WORK_KINDS},
    )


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
    routine: bool | None = None
    acknowledged: bool


class PortfolioCatchUp(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    item_ids: list[PortfolioItemId] = Field(min_length=1, max_length=100)


class PortfolioCatchUpResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    acknowledged_item_ids: list[str]


class RoutineMergePage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    items: list[PortfolioItem]
    next_cursor: str | None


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
    status: PinStatus = "note"


class PortfolioPinPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, json_schema_extra={"minProperties": 2})

    expected_revision: Annotated[int, Field(strict=True, gt=0)]
    text: PinText | SkipJsonSchema[None] = Field(default_factory=lambda: None)
    status: PinStatus | SkipJsonSchema[None] = Field(default_factory=lambda: None)

    @field_validator("text", "status")
    @classmethod
    def _reject_null(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("Portfolio pin patch values cannot be null")
        return value

    @model_validator(mode="after")
    def _require_changes(self) -> Self:
        if self.text is None and self.status is None:
            raise ValueError("Provide pin text or status")
        return self


class PortfolioPin(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    project_id: str
    item_id: str | None
    anchor_title: str | None
    source_url: str | None
    text: str
    status: PinStatus
    created_at: AwareDatetime
    updated_at: AwareDatetime
    revision: int


class PortfolioPinPage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    pins: list[PortfolioPin]
    next_cursor: str | None


class PortfolioResumeProject(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    project_id: str
    pin: PortfolioPin
    total: int = Field(ge=1)


class PortfolioResume(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    projects: list[PortfolioResumeProject]


class PortfolioProject(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    name: str
    order: int
    focus: ProjectFocus
    repositories: list[PortfolioRepository]
    items: list[PortfolioItem]
    tracked: bool = True
    has_caught_up: bool
    pin_count: int = Field(default=0, ge=0)
    pin_markers: list[PortfolioPinMarker] = Field(default_factory=list)


class PortfolioResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    window_start: AwareDatetime
    window_end: AwareDatetime
    mode: PortfolioMode
    projects: list[PortfolioProject]
