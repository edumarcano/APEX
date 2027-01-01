"""Local Portfolio reads, enrollment, refresh, catch-up, and private pins."""

import sqlite3
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from datetime import datetime
from math import ceil
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from clients.github_client import GitHubError, GitHubOpenKind
from core.config import DEMO_MODE, is_dev_mode
from core.portfolio import thoughts
from core.portfolio.demo import utc_now
from core.portfolio.models import (
    Arrangement,
    ManageProject,
    LocalProjectCreate,
    RepositoryAttachment,
    WorkspaceProject,
    WorkspaceSnapshot,
    OpenWorkPage,
    PortfolioCatchUp,
    PortfolioCatchUpResult,
    PortfolioEnrollment,
    PortfolioIssue,
    PortfolioMode,
    PortfolioPin,
    PortfolioPinCreate,
    PortfolioPinPage,
    PortfolioPinPatch,
    PortfolioProject,
    PortfolioProjectPatch,
    PortfolioRepository,
    PortfolioResponse,
    PortfolioResume,
    PortfolioScope,
    RoutineMergePage,
)
from core.portfolio import history
from core.portfolio.notion import NotionDecision, NotionMapping, NotionService, NotionSnapshot
from core.portfolio.notion_client import NotionError, PageText
from core.portfolio.project_choices import (
    AttachmentContext,
    DeskWrite,
    PinLifecycleRequest,
    PinLifecycleResult,
    ProjectChoiceAction,
    ProjectDesk,
    ProjectDeskPlacementRequest,
    ProjectLibraryPage,
    ProjectLibraryQuery,
    ProjectReference,
    ProjectReferences,
    ProjectsHome,
    ReferenceCandidateSearch,
    ReferenceCandidates,
    ReferenceWrite,
    Revision,
)
from core.portfolio.service import PortfolioRefreshService, RefreshDeferred, RefreshInProgress, RefreshUnavailable
from core.portfolio.store import (
    PortfolioAcknowledgementError,
    PortfolioConflictError,
    PortfolioPinCursorError,
    PortfolioPinNotFoundError,
    PortfolioProjectNotFoundError,
    PortfolioReferenceNotFoundError,
    PortfolioRepositoryNotFoundError,
    PortfolioStore,
    PortfolioStoreError,
    PortfolioWorkCursorError,
    RepositoryOwnedError,
)
from core.settings import get_settings_store

def _current_writer(request: Request) -> None:
    store = getattr(request.app.state, "portfolio_store", None)
    if not getattr(store, "workspace_host", False) or request.method in {"GET", "OPTIONS", "HEAD"}:
        return
    path = request.url.path.removeprefix("/api/v1/portfolio/")
    if (path.startswith("workspace/") or path.startswith("repositories/") or
            path.endswith(("/library/query", "/reference-candidates")) or "/notion/preview/" in path):
        return
    if request.headers.get("X-APEX-Workspace") == "1" and (
            "/references" in path or path.endswith(("/desk", "/desk/placements"))):
        return
    raise HTTPException(status_code=409, detail="Reload the workspace before changing projects.",
                        headers={"Cache-Control": "no-store"})


router = APIRouter(prefix="/api/v1/portfolio", tags=["portfolio"], dependencies=[Depends(_current_writer)])


class _PrivatePortfolioRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Awaitable[Response]]:
        handler = super().get_route_handler()

        async def handle(request: Request) -> Response:
            try:
                response = await handler(request)
            except RequestValidationError:
                # FastAPI's default handler can echo the entire request body.
                error = {"loc": ["request"], "msg": "Invalid Portfolio request.", "type": "value_error"}
                response = JSONResponse(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    content={"detail": [error]},
                )
            except HTTPException as exc:
                exc.headers = {**(exc.headers or {}), "Cache-Control": "no-store"}
                raise
            response.headers["Cache-Control"] = "no-store"
            return response

        return handle


_private_router = APIRouter(route_class=_PrivatePortfolioRoute)


def _portfolio_mode() -> PortfolioMode:
    if DEMO_MODE:
        return "demo"
    if is_dev_mode() and get_settings_store().get_snapshot().ask_apex.sandbox_mode:
        return "sandbox"
    return "production"


def _portfolio_store(request: Request) -> PortfolioStore:
    store = getattr(request.app.state, "portfolio_store", None)
    if store is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Portfolio storage is unavailable.")
    return store


def _refresh_service(request: Request) -> PortfolioRefreshService:
    service = getattr(request.app.state, "portfolio_refresh", None)
    if service is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Portfolio refresh is unavailable.")
    return service


def _partition(mode: PortfolioMode) -> PortfolioScope:
    # Demo owns a separate database and uses its synthetic partition.
    return "production" if mode == "production" else "sandbox"


Store = Annotated[PortfolioStore, Depends(_portfolio_store)]
Mode = Annotated[PortfolioMode, Depends(_portfolio_mode)]


def _write_mode(
    mode: Mode,
    displayed_mode: Annotated[PortfolioMode | None, Header(alias="X-APEX-Portfolio-Mode")] = None,
) -> PortfolioMode:
    if displayed_mode is not None and displayed_mode != mode:
        raise HTTPException(
            status_code=status.HTTP_412_PRECONDITION_FAILED,
            detail="Portfolio mode changed. Reload projects before saving.",
        )
    return mode


def _required_write_mode(
    mode: Mode,
    displayed_mode: Annotated[PortfolioMode, Header(alias="X-APEX-Portfolio-Mode")],
) -> PortfolioMode:
    return _write_mode(mode, displayed_mode)


WriteMode = Annotated[PortfolioMode, Depends(_write_mode)]
RequiredWriteMode = Annotated[PortfolioMode, Depends(_required_write_mode)]
Clock = Annotated[datetime, Depends(utc_now)]


@router.get("", response_model=PortfolioResponse)
def get_portfolio(
    store: Store,
    mode: Mode,
    now: Clock,
    include_inactive: bool = False,
) -> PortfolioResponse:
    return store.read(_partition(mode), mode=mode, now=now, include_inactive=include_inactive)


@contextmanager
def _choice_errors() -> Iterator[None]:
    try:
        yield
    except (PortfolioProjectNotFoundError, PortfolioReferenceNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except PortfolioConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@_private_router.get("/home", response_model=ProjectsHome)
def get_projects_home(store: Store, mode: WriteMode) -> ProjectsHome:
    return store.read_home(_partition(mode), mode)


@_private_router.patch("/projects/{project_id}/choices", status_code=status.HTTP_204_NO_CONTENT)
def change_project_choice(project_id: str, payload: ProjectChoiceAction, store: Store, mode: RequiredWriteMode) -> Response:
    with _choice_errors():
        store.change_project_choice(_partition(mode), project_id, payload)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@_private_router.post("/projects/{project_id}/library/query", response_model=ProjectLibraryPage)
def query_project_library(
    project_id: str, payload: ProjectLibraryQuery, store: Store, mode: RequiredWriteMode,
) -> ProjectLibraryPage:
    with _choice_errors():
        return store.query_project_library(_partition(mode), project_id, payload, mode=mode)


@_private_router.get("/projects/{project_id}/issues/{item_id}", response_model=PortfolioIssue)
def get_project_issue(
    project_id: str, item_id: str, mode: RequiredWriteMode,
    service: Annotated[PortfolioRefreshService, Depends(_refresh_service)],
) -> PortfolioIssue:
    try:
        return service.issue(mode, project_id, item_id)
    except PortfolioRepositoryNotFoundError as exc:
        raise HTTPException(404, "Issue unavailable.") from exc
    except RefreshInProgress as exc:
        raise HTTPException(423, "Repository is busy. Try again later.") from exc
    except PortfolioConflictError as exc:
        raise HTTPException(409, "Refresh the repository before opening this issue.") from exc
    except RefreshDeferred as exc:
        seconds = max(1, ceil((exc.retry_at - exc.now).total_seconds()))
        code = 503 if exc.scope == "issue" else 429
        raise HTTPException(code, "Try again later.", headers={"Retry-After": str(seconds)}) from exc
    except RefreshUnavailable as exc:
        raise HTTPException(503, "GitHub unavailable.") from exc
    except GitHubError as exc:
        if exc.reason_code in ("unauthorized", "forbidden"):
            raise HTTPException(403, "Issue access denied.") from exc
        if exc.reason_code in ("identity_mismatch", "unsafe_redirect", "invalid_repository"):
            raise HTTPException(409, "Issue identity could not be verified.") from exc
        if exc.reason_code in ("not_found", "invalid_response"):
            raise HTTPException(404, "Issue unavailable.") from exc
        raise HTTPException(503, "GitHub unavailable.") from exc


def _notion_service(request: Request) -> NotionService:
    service = getattr(request.app.state, "portfolio_notion", None)
    if service is None:
        raise HTTPException(503, "Notion storage is unavailable.")
    return service


Notion = Annotated[NotionService, Depends(_notion_service)]
NotionGeneration = Annotated[str, Header(alias="X-APEX-Notion-Generation")]
_NOTION_PATH = "/projects/{project_id}/notion"


@_private_router.post(_NOTION_PATH + "/preview/{reference_id}")
def preview_notion(
    project_id: str, reference_id: str, expected_revision: Annotated[int, Query(ge=0, le=(1 << 53) - 1)],
    mode: RequiredWriteMode, service: Notion,
) -> PageText:
    with _choice_errors():
        try:
            return service.preview((_partition(mode), project_id), reference_id, expected_revision)
        except NotionError as exc:
            code = {"denied": 403, "limited": 429}.get(exc.status, 503)
            raise HTTPException(code, "Notion preview unavailable.") from exc


@_private_router.get(_NOTION_PATH)
def get_notion(project_id: str, mode: RequiredWriteMode, service: Notion) -> NotionSnapshot:
    with _choice_errors():
        return service.read((_partition(mode), project_id))


@_private_router.put(_NOTION_PATH)
def map_notion(project_id: str, payload: NotionMapping, mode: RequiredWriteMode, service: Notion) -> NotionSnapshot:
    with _choice_errors():
        return service.map_page((_partition(mode), project_id), payload.page_url)


@_private_router.delete(_NOTION_PATH)
def disconnect_notion(
    project_id: str, mode: RequiredWriteMode, service: Notion, generation: NotionGeneration,
) -> NotionSnapshot:
    with _choice_errors():
        return service.disconnect((_partition(mode), project_id), generation)


@_private_router.post(_NOTION_PATH + "/refresh")
def refresh_notion(
    project_id: str, mode: RequiredWriteMode, service: Notion, generation: NotionGeneration,
) -> NotionSnapshot:
    with _choice_errors():
        return service.refresh((_partition(mode), project_id), generation)


@_private_router.post(_NOTION_PATH + "/notes/{note_id}/{action}")
def decide_notion_note(
    project_id: str, note_id: str, action: Literal["keep", "dismiss"], payload: NotionDecision,
    mode: RequiredWriteMode, service: Notion,
) -> NotionSnapshot:
    with _choice_errors():
        return service.decide((_partition(mode), project_id), note_id, payload.version, action)


@_private_router.get("/projects/{project_id}/desk", response_model=ProjectDesk)
def get_project_desk(project_id: str, store: Store, mode: RequiredWriteMode) -> ProjectDesk:
    with _choice_errors():
        return ProjectDesk.model_validate(store.project_desk(_partition(mode), project_id))


@_private_router.put("/projects/{project_id}/desk", response_model=ProjectDesk)
def update_project_desk(project_id: str, payload: DeskWrite, store: Store, mode: RequiredWriteMode, visit: UUID | None = None) -> ProjectDesk:
    with _choice_errors():
        result = store.update_project_desk(_partition(mode), project_id, visit=visit, **payload.model_dump())
        return ProjectDesk.model_validate(result)


@_private_router.post("/projects/{project_id}/desk/placements", response_model=ProjectDesk)
def place_project_desk(
    project_id: str, payload: ProjectDeskPlacementRequest, store: Store, mode: RequiredWriteMode, visit: UUID | None = None) -> ProjectDesk:
    with _choice_errors():
        return ProjectDesk.model_validate(store.place_project_desk(_partition(mode), project_id, payload, visit=visit))


@_private_router.get("/projects/{project_id}/references", response_model=ProjectReferences)
def list_project_references(project_id: str, store: Store, mode: RequiredWriteMode) -> ProjectReferences:
    with _choice_errors():
        return store.read_references(_partition(mode), project_id)


@_private_router.get("/projects/{project_id}/attachment-context", response_model=AttachmentContext)
def get_attachment_context(
    project_id: str, store: Store, mode: RequiredWriteMode, reference_id: str | None = None,
) -> AttachmentContext:
    with _choice_errors():
        return store.attachment_context(_partition(mode), project_id, reference_id)


@_private_router.post("/projects/{project_id}/reference-candidates", response_model=ReferenceCandidates)
def list_reference_candidates(
    project_id: str, payload: ReferenceCandidateSearch, store: Store, mode: RequiredWriteMode,
) -> ReferenceCandidates:
    with _choice_errors():
        return store.reference_candidates(_partition(mode), project_id, **payload.model_dump())


@_private_router.post("/projects/{project_id}/references", response_model=ProjectReference, status_code=status.HTTP_201_CREATED)
def create_project_reference(project_id: str, payload: ReferenceWrite, store: Store, mode: RequiredWriteMode, visit: UUID | None = None) -> ProjectReference:
    with _choice_errors():
        return store.save_reference(_partition(mode), project_id, payload, visit=visit)


@_private_router.put("/projects/{project_id}/references/{reference_id}", response_model=ProjectReference)
def replace_project_reference(
    project_id: str, reference_id: str, payload: ReferenceWrite, store: Store, mode: RequiredWriteMode, visit: UUID | None = None) -> ProjectReference:
    with _choice_errors():
        return store.save_reference(_partition(mode), project_id, payload, reference_id, visit=visit)


@_private_router.delete("/projects/{project_id}/references/{reference_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project_reference(
    project_id: str, reference_id: str, expected_revision: Annotated[int, Query(ge=0, le=(1 << 53) - 1)],
    store: Store, mode: RequiredWriteMode, visit: UUID | None = None) -> Response:
    with _choice_errors():
        store.delete_reference(_partition(mode), project_id, reference_id, expected_revision, visit=visit)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@contextmanager
def _work_errors() -> Iterator[None]:
    try:
        yield
    except PortfolioProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except PortfolioWorkCursorError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@router.get("/projects/{project_id}/open-work", response_model=OpenWorkPage)
def list_open_work(
    project_id: str, kind: GitHubOpenKind, store: Store, mode: WriteMode,
    cursor: Annotated[str | None, Query(max_length=1024)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> OpenWorkPage:
    with _work_errors():
        return store.list_open_work(_partition(mode), project_id, kind, cursor=cursor, limit=limit)


@router.get("/projects/{project_id}/routine-merges", response_model=RoutineMergePage)
def list_routine_merges(
    project_id: str, store: Store, mode: WriteMode, now: Clock,
    cursor: Annotated[str | None, Query(max_length=1024)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> RoutineMergePage:
    with _work_errors():
        return store.list_routine_merges(_partition(mode), project_id, now=now, cursor=cursor, limit=limit)


@router.post("/projects", response_model=PortfolioProject)
def enroll_project(payload: PortfolioEnrollment, store: Store, mode: WriteMode) -> PortfolioProject:
    try:
        return store.enroll(_partition(mode), payload)
    except PortfolioConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This repository is already assigned to a project.",
        ) from exc


@router.patch("/projects/{project_id}", response_model=PortfolioProject)
def update_project(
    project_id: str, payload: PortfolioProjectPatch, store: Store, mode: WriteMode,
) -> PortfolioProject:
    try:
        return store.update(_partition(mode), project_id, payload)
    except PortfolioProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portfolio project not found.") from exc


@_private_router.post("/projects/{project_id}/catch-up", response_model=PortfolioCatchUpResult)
def catch_up(
    project_id: str, payload: PortfolioCatchUp, mode: RequiredWriteMode, store: Store,
) -> PortfolioCatchUpResult:
    try:
        accepted = store.acknowledge_shipping(_partition(mode), project_id, payload.item_ids)
    except PortfolioProjectNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except PortfolioAcknowledgementError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    return PortfolioCatchUpResult(acknowledged_item_ids=accepted)


@router.post("/repositories/{repository_id}/refresh", response_model=PortfolioRepository)
def refresh_repository(
    repository_id: str,
    mode: WriteMode,
    service: Annotated[PortfolioRefreshService, Depends(_refresh_service)],
) -> PortfolioRepository | JSONResponse:
    try:
        return service.refresh(mode, repository_id)
    except PortfolioRepositoryNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tracked repository not found.") from exc
    except RefreshInProgress as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Repository is already refreshing.") from exc
    except RefreshDeferred as exc:
        retry_seconds = max(1, ceil((exc.retry_at - exc.now).total_seconds()))
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content={"detail": str(exc), "scope": exc.scope},
            headers={"Retry-After": str(retry_seconds)},
        )
    except RefreshUnavailable as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Portfolio refresh is unavailable.") from exc


@contextmanager
def _pin_errors() -> Iterator[None]:
    try:
        yield
    except (PortfolioPinNotFoundError, PortfolioProjectNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except PortfolioConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except PortfolioPinCursorError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@_private_router.get("/projects/{project_id}/pins", response_model=PortfolioPinPage)
def list_pins(
    project_id: str,
    mode: WriteMode,
    store: Store,
    status: Literal["next_up"] | None = None,
    cursor: Annotated[str | None, Query(max_length=1024)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> PortfolioPinPage:
    with _pin_errors():
        return store.list_pins(_partition(mode), project_id, cursor=cursor, limit=limit, status=status)


@_private_router.get("/resume", response_model=PortfolioResume)
def get_resume(mode: WriteMode, store: Store) -> PortfolioResume:
    return store.resume(_partition(mode))


@_private_router.get("/pins/{pin_id}", response_model=PortfolioPin)
def get_pin(pin_id: str, mode: WriteMode, store: Store) -> PortfolioPin:
    with _pin_errors():
        return store.get_pin(_partition(mode), pin_id)


@_private_router.post("/projects/{project_id}/pins", response_model=PortfolioPin)
def create_pin(
    project_id: str, payload: PortfolioPinCreate, mode: WriteMode, store: Store, now: Clock,
) -> PortfolioPin:
    with _pin_errors():
        return store.create_pin(_partition(mode), project_id, payload, now=now)


@_private_router.post("/projects/{project_id}/pins/{pin_id}/lifecycle", response_model=PinLifecycleResult)
def change_pin_lifecycle(
    project_id: str, pin_id: str, payload: PinLifecycleRequest, mode: RequiredWriteMode, store: Store, now: Clock,
) -> PinLifecycleResult:
    with _pin_errors():
        return store.change_pin_lifecycle(_partition(mode), project_id, pin_id, payload, now=now)


@_private_router.patch("/pins/{pin_id}", response_model=PortfolioPin)
def update_pin(pin_id: str, payload: PortfolioPinPatch, mode: WriteMode, store: Store, now: Clock) -> PortfolioPin:
    with _pin_errors():
        return store.update_pin(_partition(mode), pin_id, payload, now=now)


@_private_router.delete("/pins/{pin_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_pin(
    pin_id: str, expected_revision: Annotated[int, Query(gt=0)], mode: WriteMode, store: Store,
) -> Response:
    with _pin_errors():
        store.delete_pin(_partition(mode), pin_id, expected_revision)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@contextmanager
def _workspace_errors() -> Iterator[None]:
    try:
        with _choice_errors():
            try:
                yield
            except RepositoryOwnedError as exc:
                raise HTTPException(status_code=409, detail={
                    "owner_id": exc.owner_id, "archived": exc.archived,
                }) from exc
    except (sqlite3.Error, PortfolioStoreError) as exc:
        raise HTTPException(status_code=503, detail="Workspace storage is unavailable.") from exc


@_private_router.get("/workspace/mode")
def workspace_mode(mode: Mode) -> dict:
    return {"mode": mode}


@_private_router.post("/workspace/upgrade")
def upgrade_workspace(store: Store, mode: RequiredWriteMode, focus: str | None = None,
                      confirm: str | None = None) -> dict:
    from core.portfolio.migration import upgrade
    if not store.workspace_host or not store.recovery or not store.recovery.is_file():
        raise HTTPException(status_code=409, detail="Verified recovery copy required.")
    with _workspace_errors():
        return upgrade(store, _partition(mode), focus=focus, confirm=confirm)


@_private_router.post("/workspace/projects/{project_id}/erasure")
def erase_archived(project_id: str, store: Store, mode: RequiredWriteMode,
                   thought: str | None = None, confirm: str | None = None) -> dict:
    from core.portfolio.retention import erase
    with _workspace_errors():
        result = erase(store, _partition(mode), project_id, thought, confirm)
    bindings = result.pop("bindings", [])
    if mode == "production" and store.document_bridge and store.document_bridge.retire:
        # Remaining removals drain in bounded batches on the host loop.
        for binding in bindings[:8]:
            store.document_bridge.retire(project_id, binding)
    return result


@_private_router.get("/workspace/memory/{page_id}")
def memory_page(page_id: str, mode: RequiredWriteMode, store: Store) -> dict:
    from core.portfolio.lynx import notion_memory
    from core.project_scope import ProjectScope, admit_project

    if mode == "production":
        try:
            access = admit_project(ProjectScope(kind="general"), store, workspace=True)
            rows = notion_memory(access, page_id=page_id).get("items", [])
            if rows:
                return rows[0]
        except PermissionError:
            pass
    raise HTTPException(status_code=404, detail="Page unavailable.")


@_private_router.get("/workspace/projects")
def workspace_projects(store: Store, mode: RequiredWriteMode, now: Clock) -> WorkspaceSnapshot:
    with _workspace_errors():
        revision, projects = store.workspace_projects(_partition(mode), now)
        return WorkspaceSnapshot(mode=mode, revision=revision, projects=projects)


@_private_router.post("/workspace/projects/{project_id}/manage")
def manage_project(project_id: str, payload: ManageProject, store: Store, mode: RequiredWriteMode, now: Clock) -> dict[str, int]:
    with _workspace_errors():
        return {"revision": store.manage_project(_partition(mode), project_id, payload, now)}


@_private_router.get("/workspace/projects/{project_id}/logo")
def project_logo(project_id: str, store: Store, mode: RequiredWriteMode) -> dict[str, str | None]:
    with _workspace_errors():
        return {"logo": store.project_logo(_partition(mode), project_id)}


@_private_router.get("/workspace/projects/{project_id}/archived")
def archived_board(project_id: str, store: Store, mode: RequiredWriteMode) -> thoughts.Board:
    with _workspace_errors():
        return thoughts.board(store, _partition(mode), project_id, archived=True)


@_private_router.post("/workspace/arrange")
def arrange_workspace(payload: Arrangement, store: Store, mode: RequiredWriteMode) -> dict[str, int]:
    with _workspace_errors():
        return {"revision": store.arrange_workspace(_partition(mode), payload)}


@_private_router.post("/workspace/projects")
def create_local_project(payload: LocalProjectCreate, store: Store, mode: RequiredWriteMode) -> WorkspaceProject:
    with _workspace_errors():
        return store.create_local_project(_partition(mode), payload)


@_private_router.get("/workspace/projects/{project_id}/repositories")
def workspace_repositories(project_id: str, store: Store, mode: RequiredWriteMode) -> list[PortfolioRepository]:
    with _workspace_errors():
        return store.workspace_repositories(_partition(mode), project_id)


@_private_router.post("/workspace/projects/{project_id}/repositories")
def attach_repository(project_id: str, payload: RepositoryAttachment, store: Store, mode: RequiredWriteMode) -> dict[str, str]:
    with _workspace_errors():
        return {"repository_id": store.attach_repository(_partition(mode), project_id, payload)}


@_private_router.get("/workspace/scheduled")
def scheduled_thoughts(store: Store, mode: RequiredWriteMode) -> list[thoughts.Thought]:
    with _workspace_errors():
        return thoughts.scheduled(store, _partition(mode))


@_private_router.get("/workspace/general")
def general_thoughts(store: Store, mode: RequiredWriteMode, include_archived: bool = False) -> list[thoughts.Thought]:
    with _workspace_errors():
        return thoughts.read(store, _partition(mode), None, include_archived=include_archived)


@_private_router.get("/workspace/projects/{project_id}/thoughts")
def project_thoughts(project_id: str, store: Store, mode: RequiredWriteMode) -> list[thoughts.Thought]:
    with _workspace_errors():
        return thoughts.read(store, _partition(mode), project_id)


@_private_router.get("/workspace/projects/{project_id}/history")
def project_history(project_id: str, store: Store, mode: RequiredWriteMode, archived: bool = False) -> history.Timeline:
    with _workspace_errors():
        return history.read(store, _partition(mode), project_id, archived=archived)


@_private_router.get("/workspace/projects/{project_id}/board")
def project_board(project_id: str, store: Store, mode: RequiredWriteMode) -> thoughts.Board:
    with _workspace_errors():
        return thoughts.board(store, _partition(mode), project_id)


@_private_router.post("/workspace/owner-message")
def owner_message(payload: thoughts.OwnerMessage, store: Store, mode: RequiredWriteMode, now: Clock,
                  visit: UUID | None = None) -> thoughts.Result:
    with _workspace_errors():
        return thoughts.apply(store, _partition(mode), payload, now, visit=visit)


@_private_router.post("/workspace/organize")
def organize_thoughts(payload: thoughts.Organize, store: Store, mode: RequiredWriteMode, now: Clock, visit: UUID | None = None) -> thoughts.Result:
    with _workspace_errors():
        return thoughts.apply(store, _partition(mode), payload, now, visit=visit)


@_private_router.post("/workspace/thoughts")
def save_thought(payload: thoughts.Save, store: Store, mode: RequiredWriteMode, now: Clock, visit: UUID | None = None) -> thoughts.Result:
    with _workspace_errors():
        return thoughts.apply(store, _partition(mode), payload, now, visit=visit)


@_private_router.post("/workspace/file")
def file_thoughts(payload: thoughts.File, store: Store, mode: RequiredWriteMode, now: Clock, visit: UUID | None = None) -> thoughts.Result:
    with _workspace_errors():
        return thoughts.apply(store, _partition(mode), payload, now, visit=visit)


@_private_router.post("/workspace/undo")
def undo_filing(payload: thoughts.Undo, store: Store, mode: RequiredWriteMode, now: Clock, visit: UUID | None = None) -> thoughts.Result:
    with _workspace_errors():
        return thoughts.apply(store, _partition(mode), payload, now, visit=visit)


@_private_router.get("/workspace/operations/{operation_id}")
def thought_operation(operation_id: UUID, store: Store, mode: RequiredWriteMode) -> thoughts.Result:
    with _workspace_errors():
        return thoughts.reconcile(store, _partition(mode), operation_id)



@_private_router.get("/workspace/drafts")
def workspace_drafts(store: Store, mode: RequiredWriteMode) -> list[thoughts.Draft]:
    with _workspace_errors():
        return thoughts.drafts(store, _partition(mode))


@_private_router.put("/workspace/drafts")
def preserve_draft(payload: thoughts.Draft, store: Store, mode: RequiredWriteMode) -> thoughts.DraftKey:
    with _workspace_errors():
        return thoughts.preserve(store, _partition(mode), payload)


@_private_router.post("/workspace/drafts/discard", status_code=204)
def discard_draft(payload: thoughts.DraftKey, store: Store, mode: RequiredWriteMode) -> Response:
    with _workspace_errors():
        thoughts.discard(store, _partition(mode), payload)
        return Response(status_code=204)



router.include_router(_private_router)
