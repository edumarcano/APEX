"""Local Portfolio reads, enrollment, refresh, catch-up, and private pins."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager, suppress
from datetime import datetime
from math import ceil
from threading import Event
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from clients.github_client import GitHubError, GitHubOpenKind
from core.briefings.project import ProjectBriefingError, describe_model
from core.config import DEMO_MODE, is_dev_mode
from core.portfolio import project_evidence
from core.portfolio.demo import utc_now
from core.portfolio.models import (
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
from core.portfolio.notion import NotionDecision, NotionMapping, NotionService, NotionSnapshot
from core.portfolio.notion_client import NotionError
from core.portfolio.project_briefing import (
    BriefingBusy, Preview, PreviewConflict, PreviewHandle, ProjectBriefings, Recap, Selection, SourceList,
)
from core.portfolio.project_choices import (
    AttachmentContext,
    ProjectChoiceAction,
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
    PortfolioWorkCursorError,
)
from core.settings import get_settings_store

router = APIRouter(prefix="/api/v1/portfolio", tags=["portfolio"])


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
        return store.reference_candidates(_partition(mode), project_id, payload.kind, payload.query, payload.offset)


@_private_router.post("/projects/{project_id}/references", response_model=ProjectReference, status_code=status.HTTP_201_CREATED)
def create_project_reference(project_id: str, payload: ReferenceWrite, store: Store, mode: RequiredWriteMode) -> ProjectReference:
    with _choice_errors():
        return store.save_reference(_partition(mode), project_id, payload)


@_private_router.put("/projects/{project_id}/references/{reference_id}", response_model=ProjectReference)
def replace_project_reference(
    project_id: str, reference_id: str, payload: ReferenceWrite, store: Store, mode: RequiredWriteMode,
) -> ProjectReference:
    with _choice_errors():
        return store.save_reference(_partition(mode), project_id, payload, reference_id)


@_private_router.delete("/projects/{project_id}/references/{reference_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project_reference(
    project_id: str, reference_id: str, expected_revision: Annotated[int, Query(ge=0, le=(1 << 53) - 1)],
    store: Store, mode: RequiredWriteMode,
) -> Response:
    with _choice_errors():
        store.delete_reference(_partition(mode), project_id, reference_id, expected_revision)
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


_BRIEFING = "/projects/{project_id}/briefing"


def _project_briefings(request: Request) -> ProjectBriefings:
    service = getattr(request.app.state, "project_briefings", None)
    if service is None:
        raise HTTPException(503, "Project briefings unavailable.")
    return service


Briefings = Annotated[ProjectBriefings, Depends(_project_briefings)]


@_private_router.get(_BRIEFING + "/sources")
def briefing_sources(project_id: str, store: Store, mode: RequiredWriteMode) -> SourceList:
    with _choice_errors():
        return SourceList(sources=project_evidence.candidates(store, mode, project_id))


@asynccontextmanager
async def _watch_disconnect(request: Request, cancel: Callable[[], None]) -> AsyncIterator[None]:
    async def watch() -> None:
        while (await request.receive())["type"] != "http.disconnect":
            pass
        cancel()

    watcher = asyncio.create_task(watch())
    try:
        yield
    except asyncio.CancelledError:
        cancel()
        raise
    finally:
        watcher.cancel()
        with suppress(asyncio.CancelledError):
            await watcher


@_private_router.post(_BRIEFING + "/preview")
async def preview_briefing(
    request: Request, project_id: str, payload: Selection, store: Store, mode: RequiredWriteMode, service: Briefings,
    refresh: Annotated[PortfolioRefreshService, Depends(_refresh_service)], notion: Notion,
) -> Preview:
    with _choice_errors():
        try:
            cancelled = Event()
            async with _watch_disconnect(request, cancelled.set):
                sources = await asyncio.to_thread(
                    project_evidence.resolve, store, mode, project_id, payload.keys, refresh, notion, cancelled,
                )
                model = await asyncio.to_thread(describe_model, mode)
            if cancelled.is_set():
                raise HTTPException(409, "Preview cancelled.")
            return service.preview((mode, project_id), payload.keys, sources, model)
        except (ValueError, PortfolioRepositoryNotFoundError) as exc:
            raise HTTPException(409, "Reload the project and choose sources again.") from exc
        except RefreshDeferred as exc:
            seconds = max(1, ceil((exc.retry_at - exc.now).total_seconds()))
            raise HTTPException(429, "Try again later.", headers={"Retry-After": str(seconds)}) from exc
        except (GitHubError, NotionError, RefreshUnavailable, RefreshInProgress, BriefingBusy) as exc:
            raise HTTPException(503, "A source is unavailable. Change the selection or retry later.") from exc


@_private_router.post(_BRIEFING + "/generate")
async def generate_briefing(
    request: Request, project_id: str, payload: PreviewHandle, store: Store, mode: RequiredWriteMode, service: Briefings,
) -> Recap:
    scope = (mode, project_id)

    with _choice_errors():
        try:
            async with _watch_disconnect(request, lambda: service.cancel(scope, payload.token)):
                return await asyncio.to_thread(service.generate, store, scope, payload.token)
        except PreviewConflict as exc:
            raise HTTPException(409, "Preview the current sources and model again.") from exc
        except BriefingBusy as exc:
            raise HTTPException(423, "A project briefing is already running.") from exc
        except ProjectBriefingError as exc:
            raise HTTPException(503, str(exc)) from exc


@_private_router.post(_BRIEFING + "/cancel", status_code=status.HTTP_204_NO_CONTENT)
def cancel_briefing(project_id: str, payload: PreviewHandle, mode: RequiredWriteMode, service: Briefings) -> Response:
    service.cancel((mode, project_id), payload.token)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


router.include_router(_private_router)
