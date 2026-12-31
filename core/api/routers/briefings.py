"""Read-only routes for saved briefing sessions."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from core.project_scope import ProjectAccess, ProjectScope, admit_project, bind_project, current_mode
from core.briefings.models import (
    BriefingEvidence,
    BriefingSessionDetail,
    BriefingSessionSummary,
)
from core.briefings.service import get_briefing_session_queries
from core.briefings.store import (
    BriefingSessionConflictError,
    BriefingSessionNotFoundError,
)

router = APIRouter(tags=["briefings"])


def _admit_scope(request: Request, scope: ProjectScope | None) -> ProjectAccess | None:
    if scope is None:
        return None
    displayed = request.headers.getlist("X-APEX-Portfolio-Mode")
    # Check before looking up a project that may only exist in the previous mode.
    if displayed and displayed != [current_mode()]:
        raise HTTPException(status_code=412, detail="Portfolio mode changed. Reload projects.")
    access = admit_project(scope, getattr(request.app.state, "portfolio_store", None))
    if displayed and access and displayed != [access.mode]:
        raise HTTPException(status_code=412, detail="Portfolio mode changed. Reload projects.")
    return access


async def _session_scope(
    request: Request,
    project_scope: Literal["all", "project", "general"] | None = None,
    project_id: str | None = None,
) -> AsyncIterator[None]:
    # Bind in the request task so the sync handler inherits the admitted scope.
    try:
        scope = None
        if any(len(request.query_params.getlist(key)) > 1 for key in ("project_scope", "project_id")):
            raise ValueError
        if project_scope is None and project_id is not None:
            raise ValueError
        if project_scope is not None:
            scope = ProjectScope(kind=project_scope, project_id=project_id)
        access = await run_in_threadpool(_admit_scope, request, scope)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid project scope.") from None
    except PermissionError:
        raise HTTPException(status_code=403, detail="Project unavailable.") from None
    with bind_project(access):
        try:
            yield
        except PermissionError:
            raise HTTPException(status_code=403, detail="Project unavailable.") from None


@router.get(
    "/api/v1/briefing-sessions",
    dependencies=[Depends(_session_scope)],
    response_model=list[BriefingSessionSummary],
    summary="List saved briefing sessions",
)
def list_briefing_sessions(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> list[BriefingSessionSummary]:
    """Read saved session metadata from the active account partition."""
    return get_briefing_session_queries().list(limit=limit, offset=offset)


@router.get(
    "/api/v1/briefing-sessions/{session_id}",
    dependencies=[Depends(_session_scope)],
    response_model=BriefingSessionDetail,
    summary="Get a saved briefing session",
)
def get_briefing_session(session_id: UUID) -> BriefingSessionDetail:
    """Read a session without marking it presented."""
    try:
        return get_briefing_session_queries().get(session_id)
    except BriefingSessionNotFoundError:
        raise HTTPException(status_code=404, detail="Briefing session was not found.") from None


@router.get(
    "/api/v1/briefing-sessions/{session_id}/evidence/{evidence_id}",
    dependencies=[Depends(_session_scope)],
    response_model=BriefingEvidence,
    summary="Get saved briefing evidence",
)
def get_briefing_evidence(session_id: UUID, evidence_id: UUID) -> BriefingEvidence:
    """Read the evidence snapshot captured with a completed session."""
    try:
        return get_briefing_session_queries().evidence(session_id, evidence_id)
    except BriefingSessionNotFoundError:
        raise HTTPException(status_code=404, detail="Briefing evidence was not found.") from None
    except BriefingSessionConflictError:
        raise HTTPException(
            status_code=409,
            detail="Evidence is available only after a session completes.",
        ) from None
