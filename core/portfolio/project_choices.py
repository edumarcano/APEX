"""Local project choices and reference contracts."""

import re
from typing import Annotated, Literal, Self
from unicodedata import category

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, HttpUrl, StrictBool, StringConstraints, TypeAdapter, field_validator, model_validator

from clients.github_client import GitHubItemKind, GitHubOpenKind
from core.portfolio.models import OpenWorkCoverage, PinStatus, PortfolioItemId, PortfolioPin, PortfolioMode, ProjectFocus, RepositoryLink

MAX_POSITION = (1 << 53) - 1
Revision = Annotated[int, Field(strict=True, ge=0, le=(1 << 53) - 1)]
ReferenceTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=512, pattern=r"^[^\x00]+$")]
WaitReason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]+$")]
_HTTP_URL = TypeAdapter(HttpUrl)
_THREAD_SCHEMES = frozenset({
    "claude", "codex", "cursor", "t3", "t3-thread", "t3code", "vscode", "vscode-insiders", "windsurf",
})
_UNSAFE_FILENAME_CHARACTERS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]')


class ProjectContract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class LinkSource(ProjectContract):
    kind: Literal["link"]
    locator: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2048)]

    @field_validator("locator")
    @classmethod
    def validate_locator(cls, value: str) -> str:
        if any(char.isspace() or char == "\\" or category(char) in {"Cc", "Cf"} for char in value):
            raise ValueError("Invalid reference link")
        match = re.fullmatch(r"([a-zA-Z][a-zA-Z0-9+.-]*)://([^/?#]+)(.*)", value)
        if not match:
            raise ValueError("Invalid reference link")
        scheme = match[1].lower()
        if scheme in _THREAD_SCHEMES:
            if "@" in match[2] or match[2].casefold() == "file":
                raise ValueError("Invalid thread locator")
            return value
        if scheme not in {"http", "https"} or "@" in match[2]:
            raise ValueError("Invalid reference link")
        if len(str(_HTTP_URL.validate_python(value))) > 2048:
            raise ValueError("Invalid reference link")
        return value

    @property
    def url(self) -> str | None:
        return self.locator if self.locator.lower().startswith(("http://", "https://")) else None

    @property
    def default_title(self) -> str:
        if self.url:
            return _HTTP_URL.validate_python(self.url).host or "Saved link"
        return f"{self.locator.split(':', 1)[0].lower()} thread"


class GitHubSource(ProjectContract):
    kind: Literal["github"]
    item_id: PortfolioItemId


class PinSource(ProjectContract):
    kind: Literal["pin"]
    pin_id: PortfolioItemId


_DOCUMENT_EXTENSIONS = {
    "md", "markdown", "txt", "png", "jpg", "jpeg", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
}


class LocalFileSource(ProjectContract):
    kind: Literal["local_file"]
    binding_id: Annotated[str, StringConstraints(
        pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
    )]
    filename: Annotated[str, StringConstraints(min_length=1, max_length=255)]

    @field_validator("filename")
    @classmethod
    def validate_filename(cls, value: str) -> str:
        _, separator, extension = value.rpartition(".")
        if (not separator or extension.lower() not in _DOCUMENT_EXTENSIONS
                or _UNSAFE_FILENAME_CHARACTERS.search(value)):
            raise ValueError("Invalid attachment filename")
        return value


ReferenceSource = Annotated[LinkSource | GitHubSource | PinSource | LocalFileSource, Field(discriminator="kind")]


class ReferenceWrite(ProjectContract):
    expected_revision: Revision
    source: ReferenceSource
    title: ReferenceTitle | None = None

    @model_validator(mode="after")
    def attachment_label(self) -> Self:
        if isinstance(self.source, LocalFileSource) and self.title is not None:
            raise ValueError("Attachments use their saved filename as the label")
        return self


class ReferenceRepository(ProjectContract):
    id: str
    full_name: str
    link: RepositoryLink


class ReferenceContext(ProjectContract):
    available: bool
    url: str | None = None
    repository: ReferenceRepository | None = None
    item_kind: GitHubItemKind | None = None
    number: int | None = None
    state: Literal["open", "closed", "merged", "published"] | None = None


class ProjectReference(ReferenceContext):
    pin_completed: bool = False
    id: str
    project_id: str
    title: str
    source: ReferenceSource


class WaitingChoice(ProjectContract):
    reference_id: PortfolioItemId | None = None
    reason: WaitReason | None = None

    @model_validator(mode="after")
    def require_context(self) -> Self:
        if self.reference_id is None and self.reason is None:
            raise ValueError("Choose a reference or enter a reason")
        return self


class ProjectDesk(ProjectContract):
    revision: Revision
    desk_revision: Revision
    items: list[ProjectReference]
    start_here_id: PortfolioItemId | None
    waiting: WaitingChoice | None


class PinLifecycleRequest(ProjectContract):
    action: Literal["complete", "undo"]
    expected_revision: Annotated[int, Field(strict=True, gt=0)]
    revision: Revision
    desk_revision: Revision


class PinLifecycleResult(ProjectContract):
    pin: PortfolioPin
    desk: ProjectDesk


class DeskPlacementSource(ProjectContract):
    kind: Literal["reference", "pin", "github"]
    id: PortfolioItemId


class ProjectDeskPlacementRequest(ProjectContract):
    revision: Revision
    desk_revision: Revision
    sources: list[DeskPlacementSource] = Field(min_length=1, max_length=100)
    before_reference_id: PortfolioItemId | None = None
    role: Literal["start_here", "waiting"] | None = None

    @model_validator(mode="after")
    def validate_role(self) -> Self:
        if self.role is not None and len(self.sources) != 1:
            raise ValueError("Choose one source for a Desk role")
        return self


class DeskWrite(ProjectContract):
    revision: Revision
    desk_revision: Revision
    items: list[PortfolioItemId]
    start_here_id: PortfolioItemId | None
    waiting_id: PortfolioItemId | None
    pin_id: PortfolioItemId | None = None
    github_item_id: PortfolioItemId | None = None

    @model_validator(mode="after")
    def validate_placements(self) -> Self:
        if self.pin_id is not None and self.github_item_id is not None:
            raise ValueError("Choose one source to place")
        placed = set(self.items)
        if len(placed) != len(self.items) or any(
            role is not None and role not in placed for role in (self.start_here_id, self.waiting_id)
        ):
            raise ValueError("Desk roles require distinct placed objects")
        return self


class ShortlistAction(ProjectContract):
    action: Literal["enter", "leave", "move_up", "move_down"]
    expected_revision: Revision


class PlacementAction(ProjectContract):
    action: Literal["exchange", "insert", "undo_insert"]
    expected_revision: Revision
    target_id: PortfolioItemId


class RestoreAction(ProjectContract):
    action: Literal["restore"]
    expected_revision: Revision
    position: Annotated[int, Field(strict=True, ge=0, le=MAX_POSITION)]


class FocusAction(ProjectContract):
    action: Literal["focus"]
    expected_revision: Revision
    focus: ProjectFocus


class WaitingAction(ProjectContract):
    action: Literal["waiting"]
    expected_revision: Revision
    waiting: WaitingChoice | None


class StartHereAction(ProjectContract):
    action: Literal["start_here"]
    expected_revision: Revision
    reference_id: PortfolioItemId | None


ProjectChoiceAction = Annotated[
    ShortlistAction | PlacementAction | RestoreAction | FocusAction | WaitingAction | StartHereAction,
    Field(discriminator="action"),
]


class NextUp(ProjectContract):
    id: str
    text: str


class ProjectHomeEntry(ProjectContract):
    id: str
    name: str
    focus: ProjectFocus
    shortlist_position: int | None
    start_here: ProjectReference | None
    waiting: WaitingChoice | None
    waiting_reference: ProjectReference | None
    next_up: NextUp | None


class ProjectsHome(ProjectContract):
    mode: PortfolioMode
    revision: Revision
    projects: list[ProjectHomeEntry]


class ProjectReferences(ProjectContract):
    revision: Revision
    start_here_id: str | None
    references: list[ProjectReference]


class AttachmentContext(ProjectContract):
    revision: Revision
    source: LocalFileSource | None


class ReferenceCandidate(ReferenceContext):
    reference_id: str | None
    pin_status: PinStatus | None = None
    anchor_title: str | None = None
    source: Annotated[GitHubSource | PinSource, Field(discriminator="kind")]
    title: str


class ReferenceCandidates(ProjectContract):
    candidates: list[ReferenceCandidate]
    has_more: bool
    coverage: dict[str, dict[GitHubOpenKind, OpenWorkCoverage]]


class ReferenceCandidateSearch(ProjectContract):
    kind: Literal["github", "pin"]
    query: Annotated[str, StringConstraints(max_length=200)] = ""
    offset: Revision = 0
    next_up_only: StrictBool = False

    @model_validator(mode="after")
    def require_pin_filter(self) -> Self:
        if self.next_up_only and self.kind != "pin":
            raise ValueError("Next up applies only to pins")
        return self


LibrarySource = Literal["github", "pins", "documents", "links", "threads", "notion"]
LibraryState = Literal[
    "open", "closed", "merged", "published", "unknown", "note", "next_up", "done", "saved", "review", "unavailable",
]
LibraryFilter = LibraryState | Literal["issue", "pull_request", "release", "draft", "history", "in_focus", "active"]
LIBRARY_PAGE_SIZE = 25


class LibraryIdentity(ProjectContract):
    kind: Literal["github", "pin", "reference", "notion"]
    id: PortfolioItemId


class ProjectLibraryQuery(ProjectContract):
    drawer: Literal["browse", "issues", "linked", "activity"] | None = None
    repository_id: PortfolioItemId | None = None
    pending_items: tuple[PortfolioItemId, ...] = Field(default=(), max_length=100)
    key: LibraryIdentity | None = None
    scope: Literal["all", "issues", "pull_requests", "pins", "saved"] = "all"
    query: Annotated[str, StringConstraints(strict=True, max_length=200, pattern=r"^[^\x00]*$")] = ""
    source: LibrarySource | None = None
    state: LibraryFilter | None = None
    sort: Literal["recent", "oldest", "title"] = "recent"
    group_by_source: StrictBool = False
    cursor: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128)] | None = None


class ProjectLibraryRow(ProjectContract):
    key: LibraryIdentity
    source: LibrarySource
    title: str
    reference_id: str | None = None
    in_focus: bool = False
    start_here: bool = False
    waiting: bool = False
    available: bool
    state: LibraryState
    updated_at: AwareDatetime | None = None
    time_kind: Literal["updated", "closed", "merged", "published"] | None = None
    repository: ReferenceRepository | None = None
    item_kind: GitHubItemKind | None = None
    number: Revision | None = None
    number_label: str | None = None
    draft: bool | None = None
    anchor_title: str | None = None
    anchor_id: str | None = None
    review_version: str | None = None


class ProjectLibraryPage(ProjectContract):
    revision: Revision
    desk_revision: Revision
    rows: list[ProjectLibraryRow] = Field(max_length=LIBRARY_PAGE_SIZE)
    next_cursor: str | None
    total: int = Field(ge=0)
    coverage: dict[str, dict[GitHubOpenKind, OpenWorkCoverage]]
    repository_links: dict[str, RepositoryLink]
