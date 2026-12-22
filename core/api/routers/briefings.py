"""Briefing trigger, generate, and history routes."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from starlette.concurrency import run_in_threadpool

from core.project_scope import ProjectAccess, ProjectScope, admit_project, bind_project, current_mode
from core.config import DEMO_MODE
from core.briefings import models as briefing_models
from core.briefings.models import (
    BriefingEvidence,
    BriefingGenerationRequest,
    BriefingProfileSummary,
    BriefingSessionDetail,
    BriefingSessionSummary,
)
from core.briefings.runtime import BriefingModelConfigurationError
from core.briefings.service import get_briefing_service, get_briefing_session_queries
from core.briefings.store import (
    BriefingSessionConflictError,
    BriefingSessionNotFoundError,
)
from core.runs.coordinator import (
    ActiveConversationRunError,
    RunCapacityError,
    RunCoordinatorClosingError,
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
    project_scope: Literal["all", "project"] | None = None,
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
    "/api/v1/briefing-profiles",
    response_model=list[BriefingProfileSummary],
    summary="List built-in briefing profiles and their availability",
)
def list_briefing_profiles() -> list[BriefingProfileSummary]:
    """Return the static built-in profile catalog; model eligibility is separate."""
    return briefing_models.briefing_profile_catalog(demo_mode=DEMO_MODE)


@router.post(
    "/api/v1/briefing-sessions",
    response_model=BriefingSessionSummary,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Generate a saved briefing session for an available profile",
)
def generate_briefing_session(
    request: Request,
    body: BriefingGenerationRequest,
    response: Response,
) -> BriefingSessionSummary:
    """Admit a run for an available built-in profile and return its durable session and conversation IDs."""
    if body.profile_id not in briefing_models.AVAILABLE_BRIEFING_PROFILES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=briefing_models.UNAVAILABLE_BRIEFING_PROFILE_REASON,
        )
    try:
        access = _admit_scope(request, body.project_scope)
        result = get_briefing_service().start(body, project_access=access)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Project briefing access denied.") from None
    except BriefingModelConfigurationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except RunCapacityError:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="APEX is already running at its current capacity. Try again shortly.",
        ) from None
    except ActiveConversationRunError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This conversation already has an active run.",
        ) from None
    except RunCoordinatorClosingError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Briefing generation is shutting down.",
        ) from None
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except BriefingSessionConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except RuntimeError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Briefing generation is unavailable.",
        ) from None

    record = result.session
    response.status_code = status.HTTP_200_OK if result.replayed else status.HTTP_202_ACCEPTED
    return BriefingSessionSummary(
        id=record.id,
        profile_id=record.request.profile_id,
        model_id=record.configuration.model.model_id,
        conversation_id=record.conversation_id,
        run_id=record.run_id,
        run_status=record.run_status,
        created_at=record.created_at,
        presented_at=record.presented_at,
    )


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


@router.post(
    "/api/v1/briefing-sessions/{session_id}/presented",
    dependencies=[Depends(_session_scope)],
    response_model=BriefingSessionDetail,
    summary="Acknowledge a presented briefing",
)
def mark_briefing_presented(session_id: UUID) -> BriefingSessionDetail:
    """Record the first presentation time; repeated acknowledgments are idempotent."""
    try:
        return get_briefing_session_queries().mark_presented(session_id)
    except BriefingSessionNotFoundError:
        raise HTTPException(status_code=404, detail="Briefing session was not found.") from None
    except BriefingSessionConflictError:
        raise HTTPException(
            status_code=409,
            detail="Only a completed briefing session can be marked as presented.",
        ) from None
