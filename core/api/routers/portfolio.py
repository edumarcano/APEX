"""Local Portfolio projection and project enrollment."""

from datetime import datetime
from math import ceil
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status

from core.config import DEMO_MODE, is_dev_mode
from core.portfolio.demo import utc_now
from core.portfolio.models import (
    PortfolioEnrollment,
    PortfolioMode,
    PortfolioProject,
    PortfolioProjectPatch,
    PortfolioRepository,
    PortfolioResponse,
    PortfolioScope,
)
from core.portfolio.service import PortfolioRefreshService, RefreshDeferred, RefreshInProgress, RefreshUnavailable
from core.portfolio.store import (
    PortfolioConflictError,
    PortfolioProjectNotFoundError,
    PortfolioRepositoryNotFoundError,
    PortfolioStore,
)
from core.settings import get_settings_store

router = APIRouter(prefix="/api/v1/portfolio", tags=["portfolio"])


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


WriteMode = Annotated[PortfolioMode, Depends(_write_mode)]


@router.get("", response_model=PortfolioResponse)
def get_portfolio(
    store: Store,
    mode: Mode,
    now: Annotated[datetime, Depends(utc_now)],
    include_inactive: bool = False,
) -> PortfolioResponse:
    return store.read(_partition(mode), mode=mode, now=now, include_inactive=include_inactive)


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


@router.post("/repositories/{repository_id}/refresh", response_model=PortfolioRepository)
def refresh_repository(
    repository_id: str,
    mode: WriteMode,
    service: Annotated[PortfolioRefreshService, Depends(_refresh_service)],
) -> PortfolioRepository:
    try:
        return service.refresh(mode, repository_id)
    except PortfolioRepositoryNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tracked repository not found.") from exc
    except RefreshInProgress as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Repository is already refreshing.") from exc
    except RefreshDeferred as exc:
        retry_seconds = max(1, ceil((exc.retry_at - exc.now).total_seconds()))
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Portfolio refresh is on cooldown.",
            headers={"Retry-After": str(retry_seconds)},
        ) from exc
    except RefreshUnavailable as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Portfolio refresh is unavailable.") from exc
