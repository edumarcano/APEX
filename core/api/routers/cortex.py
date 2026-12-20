"""Cortex Engine routes for Agent catalog, queries, and local runtime control."""

from __future__ import annotations

import asyncio
import json
import re
from concurrent.futures import Future
from dataclasses import replace
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse

from core.agent.catalog import AGENT_SPECS, resolve_effort
from core.agent.model_catalog import get_model_profile, visible_cloud_models, visible_local_models
from core.agent.types import (
    AgentKey,
    AgentQueryRequest,
    ToolCatalogResponse,
    ToolProfileMetadata,
    ToolPreflightResponse,
)
from core.agent.tool_profiles import get_tool_profile, list_tool_profiles
from core.settings import (
    SettingsPatch,
    ToolProfile,
    ToolProfilesPatch,
    get_settings_store,
)
from core.config import (
    APEX_CONTEXT_VAULT_PATH,
    CORTEX_RUNS_MAX_ELAPSED_SECONDS,
    CORTEX_RUNS_MAX_MODEL_TURNS,
    CORTEX_RUNS_MAX_RETRIES,
    CORTEX_RUNS_MAX_TOOL_CALLS,
    DEMO_MODE,
    is_dev_mode,
)
from core.api.cortex import (
    authorize_project_turn,
    build_tool_catalog,
    build_tool_preflight,
    load_local_model_endpoint,
    query_agent,
    unload_active_local_model_endpoint,
    verify_cloud_model_endpoint,
)
from core.conversations import get_conversation_service
from core.runs import (
    ActiveConversationRunError,
    RunCapacityError,
    RunCoordinatorClosingError,
    RunCompletionEvidence,
    RunError,
    RunHttpError,
    RunLimitSnapshot,
    RunNotFoundError,
    RunRecord,
    get_run_coordinator,
    get_run_service,
)
from core.runs.events import RunEvent, RunEventRegistry
from core.conversations.models import (
    ConversationCreateRequest,
    ConversationDetail,
    ConversationPatchRequest,
    ConversationSummary,
    ConversationTurnRequest,
    ConversationTurnResult,
)
from core.conversations.store import (
    ConversationBusyError,
    ConversationConflictError,
    ConversationNotFoundError,
)
from core.retrieval import RetrievalBusyError, get_retrieval_service
from core.actions.runtime import get_action_service
from core.knowledge.capture import CAPABILITY_NAME, ContextCaptureError, reject_secret_text
from core.knowledge.reconciliation import CAPABILITY_NAME as RECONCILIATION_CAPABILITY_NAME
from core.knowledge.store import KnowledgeConflictError, KnowledgeNotFoundError, KnowledgeStoreError
from core.context import ContextAssembler, ContextPolicy
from core.project_scope import ProjectAccess, ProjectScope, admit_project, bind_project, current_mode
from core.briefings.context import combine_context_bundles, saved_briefing_followup_context
from core.briefings.service import get_briefing_session_queries_optional
from core.knowledge import get_knowledge_service
from core.context_vault.selection import ContextVaultPreview, ContextVaultSelectionService
from core.context_vault.runtime import (
    ContextVaultRuntimeError,
    get_context_vault_runtime,
)
from core.context_vault.service import ContextVaultProjectionComparison
from core.api.models import (
    CortexAgentResponse,
    ModelVerificationRequest,
    ActionResponse,
    CloudModelVerificationResponse,
    LocalLoadRequest,
    LocalLoadResponse,
    LocalUnloadResponse,
    ToolProfileCreateRequest,
    ToolProfileDefaultRequest,
    ToolProfileUpdateRequest,
    ToolPreflightRequest,
    ToolProfilesResponse,
    RetrievalPrepareResponse,
    RetrievalStatusResponse,
    ContextCaptureRequest,
    ContextSaveRequest,
    ContextSaveResponse,
    ContextActionRequest,
    ContextEntityResponse,
    ContextRecordDetailResponse,
    ContextRecordResponse,
    ContextHistoryResponse,
    ContextSourceResponse,
    ContextReviewResponse,
    ContextReviewDecisionRequest,
    ContextSensitivityUpdateRequest,
    ContextVaultPreviewRequest,
    ContextVaultPreviewResponse,
    ContextVaultPreviewRecordResponse,
    ContextVaultProjectionChangeResponse,
    ContextVaultSelectionIssueResponse,
    ContextVaultStatusResponse,
    ContextVaultScopeStatusResponse,
)

router = APIRouter(tags=["cortex"])
_PROFILE_ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,79}$")


def _resolved_turn_metadata(payload: ConversationTurnRequest) -> dict[str, object]:
    """Capture model routing inputs before persisting a replayable turn."""
    settings = get_settings_store().get_snapshot().ask_apex
    model_id = payload.model_id or settings.selected_model
    profile = get_model_profile(model_id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unknown model: {model_id!r}")
    if profile.runtime == "cloud":
        return {
            "resolved_model": profile.model_id,
            "runtime": profile.runtime,
            "provider": profile.provider,
            "effective_effort": resolve_effort(profile, payload.effort),
            "effective_context_window": profile.maximum_context_window,
            "effective_local_reasoning_mode": None,
        }
    if payload.effort is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Effort cannot be set for local models.")
    return {
        "resolved_model": profile.model_id,
        "runtime": profile.runtime,
        "provider": profile.provider,
        "effective_effort": None,
        "effective_context_window": payload.context_window or settings.local.context_window,
        "effective_local_reasoning_mode": payload.local_reasoning_mode or settings.local.reasoning_mode,
    }


def _context_entity(entity_id, *, partition: str) -> ContextEntityResponse | None:
    if entity_id is None:
        return None
    service = get_knowledge_service()
    try:
        entity = service.get_entity(entity_id, include_merged=True)
    except KnowledgeNotFoundError:
        return None
    if not service.entity_in_partition(entity.id, partition=partition):
        return None
    return ContextEntityResponse(
        id=str(entity.id), name=entity.name,
        aliases=service.aliases_for_entity(entity.id) if partition == "production" else [entity.name],
        merged_into_entity_id=str(entity.merged_into_entity_id) if entity.merged_into_entity_id else None,
    )


def _context_record(record) -> ContextRecordResponse:
    return ContextRecordResponse(
        id=str(record.id), partition=record.partition, kind=record.kind, text=record.text,
        status=record.status, subject=_context_entity(record.subject_entity_id, partition=record.partition),
        predicate=record.predicate, object_entity=_context_entity(record.object_entity_id, partition=record.partition),
        object_value=record.object_value, effective_at=record.effective_at,
        supersedes_record_id=str(record.supersedes_record_id) if record.supersedes_record_id else None,
        created_at=record.created_at, updated_at=record.updated_at, sensitive=record.sensitive,
    )


def _context_vault_selection_service() -> ContextVaultSelectionService:
    restricted = _context_vault_restriction_code() is not None
    return ContextVaultSelectionService(
        get_knowledge_service(), get_settings_store().get_snapshot().context_vault,
        destination_configured=APEX_CONTEXT_VAULT_PATH is not None and not restricted,
    )


def _context_vault_projection_comparison(state: ContextVaultPreview) -> ContextVaultProjectionComparison:
    restriction = _context_vault_restriction_code()
    if restriction is not None:
        return ContextVaultProjectionComparison(state="export_restricted")
    if not state.destination_configured:
        return ContextVaultProjectionComparison(state="destination_unconfigured")
    runtime = get_context_vault_runtime()
    if runtime is None:
        return ContextVaultProjectionComparison(state="unavailable")
    return runtime.preview_scope_projection(
        scope_id=state.scope_id,
        projections=state.comparison_projections,
    )


def _context_vault_restriction_code() -> str | None:
    if DEMO_MODE:
        return "demo_mode"
    try:
        if get_conversation_service().partition() == "sandbox":
            return "sandbox_mode"
    except RuntimeError:
        settings = get_settings_store().get_snapshot()
        if is_dev_mode() and settings.ask_apex.sandbox_mode:
            return "sandbox_mode"
    return None


def _context_vault_status_response() -> ContextVaultStatusResponse:
    selection = _context_vault_selection_service().status()
    runtime = get_context_vault_runtime()
    operational = runtime.status() if runtime is not None else None
    restricted = _context_vault_restriction_code() is not None
    return ContextVaultStatusResponse(
        enabled=selection.enabled,
        destination_configured=selection.destination_configured,
        export_restricted=restricted,
        restriction_code=_context_vault_restriction_code(),
        dirty=operational.dirty if operational is not None else False,
        refreshing=operational.refreshing if operational is not None else False,
        knowledge_revision=operational.knowledge_revision if operational is not None else None,
        exported_revision=operational.exported_revision if operational is not None else None,
        last_attempt_at=operational.last_attempt_at if operational is not None else None,
        attempt_count=operational.attempt_count if operational is not None else 0,
        last_success_at=operational.last_success_at if operational is not None else None,
        owned_file_count=operational.owned_file_count if operational is not None else 0,
        changed_file_count=operational.changed_file_count if operational is not None else 0,
        removed_file_count=operational.removed_file_count if operational is not None else 0,
        last_error_code=operational.last_error_code if operational is not None else None,
        destination_path=(
            None if restricted else operational.destination_path if operational is not None
            else str(APEX_CONTEXT_VAULT_PATH) if APEX_CONTEXT_VAULT_PATH is not None else None
        ),
        retained_destinations=(
            list(operational.retained_destinations)
            if operational is not None and not restricted else []
        ),
        scopes=[ContextVaultScopeStatusResponse(
            id=scope.id, name=scope.name, enabled=scope.enabled,
            selected_entity_count=scope.selected_entity_count,
            record_count=scope.record_count,
            excluded_record_count=scope.excluded_record_count,
            include_sensitive=scope.include_sensitive,
        ) for scope in selection.scopes],
    )


def _ensure_context_vault_write_allowed() -> None:
    restriction = _context_vault_restriction_code()
    if restriction == "demo_mode":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Production Context vault writes are unavailable in demo mode.",
        )
    if restriction == "sandbox_mode":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Production Context vault writes are unavailable in sandbox mode.",
        )


def _context_review(review) -> ContextReviewResponse:
    return ContextReviewResponse(
        id=str(review.id), partition=review.partition, operation=review.operation,
        proposal=review.proposal, evidence=review.evidence,
        expected_revisions=review.expected_revisions, reason_codes=list(review.reason_codes),
        decision=review.decision, action_id=review.action_id, decision_at=review.decision_at,
        created_at=review.created_at,
    )


def _affected_revisions(knowledge, detail, *, partition: str) -> dict[str, str]:
    """Freeze the target and every current structured peer that a decision can change."""
    return knowledge.affected_revisions(detail.record.id, partition=partition)


def _context_error(exc: Exception) -> HTTPException:
    if isinstance(exc, KnowledgeNotFoundError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Context record was not found.")
    if isinstance(exc, KnowledgeConflictError):
        messages = {
            "review_refresh_required": "Context changed; refresh the review and decide again.",
            "review_verification_required": "The previous review attempt must be verified before retrying.",
            "idempotency_key_reused": "This idempotency key was used with different context input.",
        }
        return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=messages.get(str(exc), "Context changed or cannot be reconciled."))
    if isinstance(exc, (KnowledgeStoreError, ValueError)):
        return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Context request is invalid.")
    raise exc


@router.post("/api/v1/cortex/context/captures", response_model=ActionResponse)
def propose_context_capture(payload: ContextCaptureRequest) -> ActionResponse:
    """Create an approval-gated manual personal-context capture."""
    from core.api.routers.actions import _record_response
    from core.config import DEMO_MODE

    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Actions are unavailable in demo mode.")
    try:
        reject_secret_text(payload.text)
    except ContextCaptureError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    service = get_action_service()
    if service is None or not service.supports(CAPABILITY_NAME):
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Personal context capture is unavailable.")
    partition = get_conversation_service().partition()
    knowledge = get_knowledge_service()
    decision = knowledge.store.capture_decision(partition=partition, **payload.model_dump())
    action_id = str(uuid4())
    review = knowledge.create_action_review(
        partition=partition, operation="capture", proposal=payload.model_dump(),
        evidence={"source_kind": "manual", "locator": f"manual/action/{action_id}", "original_text": payload.text, "source_origin": "operator_input", "derivation": "direct", "occurred_at": None},
        expected_revisions=decision["expected_revisions"], reason_codes=("approval_requested", *decision["reason_codes"]), action_id=action_id,
    )
    arguments = {**payload.model_dump(), "_apex_provenance": {
        "source_kind": "manual", "partition": partition,
        "original_text": payload.text,
    }, "review_id": str(review.id)}
    action = service.propose(
        agent_key="operator", capability_name=CAPABILITY_NAME,
        arguments=arguments, target="Personal Context", risk="write", summary="Approve personal context capture", actor="operator", action_id=action_id,
    )
    return _record_response(action)


@router.post("/api/v1/cortex/context/saves", response_model=ContextSaveResponse)
def save_context(payload: ContextSaveRequest) -> ContextSaveResponse:
    """Save clear operator input immediately, retaining uncertain changes for review."""
    from core.config import DEMO_MODE
    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Context writes are unavailable in demo mode.")
    try:
        values = payload.model_dump(exclude={"sensitive", "idempotency_key", "correction_record_id", "expected_updated_at"})
        knowledge, partition = get_knowledge_service(), get_conversation_service().partition()
        if payload.correction_record_id:
            record, review = knowledge.correct_operator_context(
                partition=partition, record_id=payload.correction_record_id,
                expected_updated_at=payload.expected_updated_at or "", values=values,
                sensitive=payload.sensitive, idempotency_key=payload.idempotency_key,
            )
        else:
            record, review = knowledge.save_operator_context(
                partition=partition, values=values, sensitive=payload.sensitive,
                idempotency_key=payload.idempotency_key,
            )
        return ContextSaveResponse(
            outcome="saved" if record else "review_required",
            record_id=str(record.id) if record else None, review_id=str(review.id) if review else None,
        )
    except ContextCaptureError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    except Exception as exc:
        raise _context_error(exc) from exc


@router.get("/api/v1/cortex/context", response_model=list[ContextRecordResponse])
def list_context_records(
    status_filter: list[str] | None = Query(default=None, alias="status"),
    kind: str | None = Query(default=None),
    q: str = Query(default="", max_length=240),
    limit: int = Query(default=100, ge=1, le=100),
) -> list[ContextRecordResponse]:
    """List local context in the server-owned current partition."""
    try:
        records = get_knowledge_service().list_records(
            partition=get_conversation_service().partition(),
            statuses=tuple(status_filter or ("active", "conflicting")), kind=kind, query=q, limit=limit,
        )
        return [_context_record(record) for record in records]
    except Exception as exc:
        raise _context_error(exc) from exc


@router.get("/api/v1/cortex/vault", response_model=ContextVaultStatusResponse)
def get_context_vault_status() -> ContextVaultStatusResponse:
    """Report vault selection settings and local export state."""
    try:
        return _context_vault_status_response()
    except Exception as exc:
        raise _context_error(exc) from exc


@router.post("/api/v1/cortex/vault/preview", response_model=ContextVaultPreviewResponse)
def preview_context_vault(payload: ContextVaultPreviewRequest) -> ContextVaultPreviewResponse:
    """Preview a scope against all canonical production records without writing files."""
    try:
        selection = _context_vault_selection_service()
        if payload.candidate_scope is not None:
            state = selection.preview_candidate(payload.candidate_scope)
        else:
            assert payload.scope_id is not None
            state = selection.preview(payload.scope_id)
        comparison = _context_vault_projection_comparison(state)
        records = [
            ContextVaultPreviewRecordResponse(
                record_id=record.record_id, kind=record.kind, text=record.text, status=record.status,
                sensitive=record.sensitive, subject_entity_id=record.subject_entity_id,
                predicate=record.predicate, object_entity_id=record.object_entity_id,
                object_value=record.object_value, eligible=record.eligible,
                exclusion_reasons=list(record.exclusion_reasons), projected_path=record.projected_path,
            )
            for record in state.records
        ]
        return ContextVaultPreviewResponse(
            scope_id=state.scope_id, scope_name=state.scope_name,
            vault_enabled=state.vault_enabled, scope_enabled=state.scope_enabled,
            hypothetical_enabled=state.hypothetical_enabled,
            destination_configured=state.destination_configured,
            export_restricted=_context_vault_restriction_code() is not None,
            restriction_code=_context_vault_restriction_code(),
            candidate_count=len(records), eligible_count=state.eligible_count,
            records=records,
            selection_issues=[ContextVaultSelectionIssueResponse(
                entity_id=issue.entity_id, reason_code=issue.reason_code,
                replacement_entity_id=issue.replacement_entity_id,
            ) for issue in state.selection_issues],
            projection_comparison_state=comparison.state,
            projection_changes=[ContextVaultProjectionChangeResponse(
                path=change.path, action=change.action,
            ) for change in comparison.changes],
        )
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Context vault scope was not found.") from exc
    except Exception as exc:
        raise _context_error(exc) from exc


@router.post("/api/v1/cortex/vault/refresh", response_model=ContextVaultStatusResponse)
async def refresh_context_vault() -> ContextVaultStatusResponse:
    """Serialize a manual publication with the lifespan-owned refresh worker."""
    _ensure_context_vault_write_allowed()
    runtime = get_context_vault_runtime()
    if runtime is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Context vault runtime is unavailable.")
    try:
        await runtime.refresh_now()
        return await asyncio.to_thread(_context_vault_status_response)
    except ContextVaultRuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=exc.code) from None
    except Exception as exc:
        raise _context_error(exc) from exc


@router.delete("/api/v1/cortex/vault/copies", response_model=ContextVaultStatusResponse)
async def remove_context_vault_copies() -> ContextVaultStatusResponse:
    """Remove tracked APEX-owned notes while retaining other vault files."""
    _ensure_context_vault_write_allowed()
    runtime = get_context_vault_runtime()
    if runtime is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Context vault runtime is unavailable.")
    try:
        await runtime.remove_managed()
        return await asyncio.to_thread(_context_vault_status_response)
    except ContextVaultRuntimeError as exc:
        if exc.code == "disable_export_before_removal":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Disable Context vault export before removing generated copies.",
            ) from None
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=exc.code) from None
    except Exception as exc:
        raise _context_error(exc) from exc


@router.patch("/api/v1/cortex/context/{record_id}/sensitivity", response_model=ContextRecordResponse)
def update_context_sensitivity(record_id: UUID, payload: ContextSensitivityUpdateRequest) -> ContextRecordResponse:
    """Change a record's sensitivity classification at its observed revision."""
    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Context writes are unavailable in demo mode.")
    try:
        record = get_knowledge_service().set_sensitive(
            record_id, partition=get_conversation_service().partition(),
            sensitive=payload.sensitive, expected_updated_at=payload.expected_updated_at,
        )
        return _context_record(record)
    except Exception as exc:
        raise _context_error(exc) from exc


@router.get("/api/v1/cortex/context/entities", response_model=list[ContextEntityResponse])
def list_context_entities(
    q: str = Query(default="", max_length=240), limit: int = Query(default=50, ge=1, le=100),
) -> list[ContextEntityResponse]:
    try:
        service = get_knowledge_service()
        return [
            ContextEntityResponse(
                id=str(entity.id), name=entity.name,
                aliases=service.aliases_for_entity(entity.id) if get_conversation_service().partition() == "production" else [entity.name],
            )
            for entity in service.list_entities_in_partition(
                partition=get_conversation_service().partition(), query=q, limit=limit,
            )
        ]
    except Exception as exc:
        raise _context_error(exc) from exc


@router.get("/api/v1/cortex/context/reviews", response_model=list[ContextReviewResponse])
def list_context_reviews(
    decision: list[str] | None = Query(default=None), limit: int = Query(default=50, ge=1, le=100),
) -> list[ContextReviewResponse]:
    try:
        reviews = get_knowledge_service().list_reviews(
            partition=get_conversation_service().partition(), decisions=tuple(decision or ("pending",)), limit=limit,
        )
        return [_context_review(review) for review in reviews]
    except Exception as exc:
        raise _context_error(exc) from exc


@router.get("/api/v1/cortex/context/reviews/{review_id}", response_model=ContextReviewResponse)
def get_context_review(review_id: UUID) -> ContextReviewResponse:
    try:
        return _context_review(get_knowledge_service().get_review(review_id, partition=get_conversation_service().partition()))
    except Exception as exc:
        raise _context_error(exc) from exc


@router.post("/api/v1/cortex/context/reviews/{review_id}/accept", response_model=ContextReviewResponse)
def accept_context_review(review_id: UUID, payload: ContextReviewDecisionRequest) -> ContextReviewResponse:
    from core.config import DEMO_MODE
    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Context writes are unavailable in demo mode.")
    try:
        service = get_knowledge_service()
        partition = get_conversation_service().partition()
        actions = get_action_service()
        if actions is None:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Personal context review is unavailable.")
        return _context_review(service.decide_review_accept(
            actions, review_id, partition=partition, expected_revisions=payload.expected_revisions,
        ))
    except Exception as exc:
        raise _context_error(exc) from exc


@router.post("/api/v1/cortex/context/reviews/{review_id}/refresh", response_model=ContextReviewResponse)
def refresh_context_review(review_id: UUID, payload: ContextReviewDecisionRequest) -> ContextReviewResponse:
    """Create a new frozen review after the operator deliberately revalidates it."""
    from core.config import DEMO_MODE
    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Context writes are unavailable in demo mode.")
    try:
        service = get_knowledge_service()
        partition = get_conversation_service().partition()
        return _context_review(service.decide_review_refresh(
            review_id, partition=partition, expected_revisions=payload.expected_revisions,
        ))
    except Exception as exc:
        raise _context_error(exc) from exc


@router.post("/api/v1/cortex/context/reviews/{review_id}/reject", response_model=ContextReviewResponse)
def reject_context_review(review_id: UUID, payload: ContextReviewDecisionRequest) -> ContextReviewResponse:
    from core.config import DEMO_MODE
    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Context writes are unavailable in demo mode.")
    try:
        service = get_knowledge_service()
        partition = get_conversation_service().partition()
        actions = get_action_service()
        if actions is None:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Personal context review is unavailable.")
        return _context_review(service.decide_review_reject(
            actions, review_id, partition=partition, expected_revisions=payload.expected_revisions,
        ))
    except Exception as exc:
        raise _context_error(exc) from exc


@router.get("/api/v1/cortex/context/{record_id}", response_model=ContextRecordDetailResponse)
def get_context_record(record_id: str) -> ContextRecordDetailResponse:
    from uuid import UUID

    try:
        service = get_knowledge_service()
        detail = service.get_record(UUID(record_id), partition=get_conversation_service().partition())
        related = []
        for entity_id in (detail.record.subject_entity_id, detail.record.object_entity_id):
            if entity_id is not None:
                related.extend(service.one_hop_relationships(entity_id, partition=detail.record.partition))
        related_by_id = {str(record.id): record for record in related if record.id != detail.record.id}
        base = _context_record(detail.record)
        return ContextRecordDetailResponse(
            **base.model_dump(),
            sources=[
                ContextSourceResponse(
                    id=str(link.source.id), kind=link.source.kind, origin=link.source.origin,
                    locator=link.source.locator, original_text=link.source.original_text,
                    occurred_at=link.source.occurred_at, captured_at=link.source.created_at,
                    created_at=link.source.created_at, derivation=link.derivation, linked_at=link.linked_at,
                )
                for link in detail.source_links
            ],
            superseded_by=[str(identifier) for identifier in detail.superseded_by],
            predecessors=[str(identifier) for identifier in detail.predecessors],
            history=[
                ContextHistoryResponse(
                    id=str(event.id), record_id=str(event.record_id), operation=event.operation,
                    actor=event.actor, reason_code=event.reason_code,
                    related_record_id=str(event.related_record_id) if event.related_record_id else None,
                    source_id=str(event.source_id) if event.source_id else None,
                    action_id=event.action_id, review_id=event.review_id, created_at=event.created_at,
                )
                for event in detail.history
            ],
            related_records=[_context_record(record) for record in list(related_by_id.values())[:20]],
            pending_review_ids=[str(identifier) for identifier in service.pending_reviews_for_record(detail.record.id, partition=detail.record.partition)],
        )
    except Exception as exc:
        raise _context_error(exc) from exc


@router.post("/api/v1/cortex/context/actions", response_model=ActionResponse)
def propose_context_action(payload: ContextActionRequest) -> ActionResponse:
    """Propose a frozen, approval-gated reconciliation operation."""
    from uuid import UUID
    from core.api.routers.actions import _record_response
    from core.config import DEMO_MODE

    if DEMO_MODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Actions are unavailable in demo mode.")
    service = get_action_service()
    if service is None or not service.supports(RECONCILIATION_CAPABILITY_NAME):
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Personal context reconciliation is unavailable.")
    try:
        knowledge = get_knowledge_service()
        partition = get_conversation_service().partition()
        arguments = payload.model_dump(mode="json")
        operation = str(arguments["operation"])
        action_id = str(uuid4())
        target = "Personal Context"
        review_evidence: dict[str, object] = {}
        if operation in {"retract", "restore", "set_current", "correct"}:
            detail = knowledge.get_record(UUID(str(arguments["record_id"])), partition=partition)
            arguments["expected_updated_at"] = detail.record.updated_at
            if operation == "correct":
                reject_secret_text(str(arguments["capture"]["text"]))
                review_evidence = {
                    "source_kind": "manual", "locator": f"manual/action/{action_id}",
                    "original_text": str(arguments["capture"]["text"]), "source_origin": "operator_input",
                    "derivation": "direct", "occurred_at": None,
                    "predecessor_source_ids": [str(link.source.id) for link in detail.source_links],
                }
            target = detail.record.text[:120]
        elif operation == "add_alias":
            entity = knowledge.get_entity(UUID(str(arguments["entity_id"])))
            if not knowledge.entity_in_partition(entity.id, partition=partition):
                raise KnowledgeNotFoundError("entity_not_found")
            target = entity.name
        elif operation == "merge_entities":
            source = knowledge.get_entity(UUID(str(arguments["source_entity_id"])))
            target_entity = knowledge.get_entity(UUID(str(arguments["target_entity_id"])))
            if not knowledge.entity_in_partition(source.id, partition=partition) or not knowledge.entity_in_partition(target_entity.id, partition=partition):
                raise KnowledgeNotFoundError("entity_not_found")
            if source.id == target_entity.id:
                raise KnowledgeConflictError("entity_merge_invalid")
            target = f"{source.name} → {target_entity.name}"
        arguments["partition"] = partition
        expected_revisions = knowledge.store.review_snapshot(
            partition=partition, operation=operation, proposal=arguments,
        )
        reason = {
            "correct": "correction", "retract": "status_change", "restore": "restore",
            "set_current": "conflict_resolution", "add_alias": "ambiguous_entity", "merge_entities": "entity_merge",
        }[operation]
        review = knowledge.create_action_review(
            partition=partition, operation=operation, proposal=arguments, evidence=review_evidence,
            expected_revisions=expected_revisions, reason_codes=(reason,), action_id=action_id,
        )
        arguments["review_id"] = str(review.id)
        action = service.propose(
            agent_key="operator", capability_name=RECONCILIATION_CAPABILITY_NAME,
            arguments=arguments, target=target,
            risk="destructive" if operation == "retract" else "write",
            summary=f"Approve personal context {operation.replace('_', ' ')}", actor="operator", action_id=action_id,
        )
        return _record_response(action)
    except Exception as exc:
        raise _context_error(exc) from exc


def _ensure_agent_api_access(agent_key: str) -> None:
    """Reject unknown Agent keys at public API boundaries."""
    if agent_key not in AGENT_SPECS:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Requested Agent is not available.",
        )


def _normalize_profile_id(value: str) -> str:
    candidate = value.strip().lower()
    if not _PROFILE_ID_PATTERN.fullmatch(candidate):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "Profile IDs must start with a letter and contain only lowercase "
                "letters, numbers, and underscores."
            ),
        )
    return candidate


def _normalized_tool_names(names: list[str]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(name.strip() for name in names if name.strip()))


def _normalize_profile_name(value: str) -> str:
    candidate = " ".join(value.split())
    if not candidate:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Profile names must contain at least one non-whitespace character.",
        )
    if len(candidate) > 80:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Profile names may contain at most 80 characters after normalization.",
        )
    return candidate


@router.get(
    "/api/v1/cortex/tool-catalog",
    response_model=ToolCatalogResponse,
)
def tool_catalog(model_id: str | None = None) -> ToolCatalogResponse:
    """Return the resolved tool catalog for the selected or requested model."""
    return build_tool_catalog("apex", model_id=model_id)


def _admit_scope(request: Request, scope: ProjectScope | None) -> ProjectAccess | None:
    displayed_mode = request.headers.get("X-APEX-Portfolio-Mode")
    if scope and displayed_mode is not None and displayed_mode != current_mode():
        raise HTTPException(status_code=412, detail="Project mode changed.")
    try:
        access = admit_project(scope, getattr(request.app.state, "portfolio_store", None))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Project access denied.") from exc
    if access and displayed_mode is not None and displayed_mode != access.mode:
        raise HTTPException(status_code=412, detail="Project mode changed.")
    return access


def _query_access(
    request: Request, project_scope: str | None = None, project_id: str | None = None
) -> ProjectAccess | None:
    if project_scope is None and project_id is None:
        return None
    try:
        if any(len(request.query_params.getlist(key)) > 1 for key in ("project_scope", "project_id")):
            raise ValueError
        scope = ProjectScope.model_validate({"kind": project_scope, "project_id": project_id})
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid project scope.") from exc
    return _admit_scope(request, scope)


@router.post(
    "/api/v1/cortex/tool-preflight",
    response_model=ToolPreflightResponse,
)
def tool_preflight(request: Request, payload: ToolPreflightRequest) -> ToolPreflightResponse:
    """Estimate the next request using model-facing selected tool schemas."""
    _ensure_agent_api_access(payload.agent)
    try:
        with bind_project(_admit_scope(request, payload.project_scope)):
            return build_tool_preflight(payload)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Project model access denied.") from exc
    except ConversationNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation was not found.",
        ) from exc


def _conversation_error(error: Exception) -> HTTPException:
    if isinstance(error, ConversationNotFoundError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error))
    if isinstance(error, ConversationBusyError):
        return HTTPException(status_code=status.HTTP_409_CONFLICT, detail="turn_in_progress")
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(error))


@router.get(
    "/api/v1/cortex/retrieval/status",
    response_model=RetrievalStatusResponse,
)
def retrieval_status() -> RetrievalStatusResponse:
    return RetrievalStatusResponse(**get_retrieval_service().status().as_dict())


@router.post(
    "/api/v1/cortex/retrieval/prepare",
    response_model=RetrievalPrepareResponse,
)
def retrieval_prepare() -> RetrievalPrepareResponse:
    try:
        return RetrievalPrepareResponse(**get_retrieval_service().prepare().as_dict())
    except RetrievalBusyError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="retrieval_prepare_in_progress") from exc


@router.get("/api/v1/cortex/conversations", response_model=list[ConversationSummary])
def list_conversations(archived: bool = False, project_access: ProjectAccess | None = Depends(_query_access)) -> list[ConversationSummary]:
    return get_conversation_service().list(archived, project_access=project_access)


@router.post(
    "/api/v1/cortex/conversations",
    response_model=ConversationSummary,
    status_code=status.HTTP_201_CREATED,
)
def create_conversation(request: Request, payload: ConversationCreateRequest) -> ConversationSummary:
    return get_conversation_service().create(payload, project_access=_admit_scope(request, payload.project_scope))


@router.get(
    "/api/v1/cortex/conversations/{conversation_id}",
    response_model=ConversationDetail,
)
def get_conversation(conversation_id: str, project_access: ProjectAccess | None = Depends(_query_access)) -> ConversationDetail:
    from uuid import UUID

    try:
        return get_conversation_service().detail(UUID(conversation_id), project_access=project_access)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation was not found.") from exc
    except (ConversationNotFoundError, ConversationConflictError) as exc:
        raise _conversation_error(exc) from exc


@router.patch(
    "/api/v1/cortex/conversations/{conversation_id}",
    response_model=ConversationSummary,
)
def patch_conversation(request: Request, conversation_id: str, payload: ConversationPatchRequest) -> ConversationSummary:
    from uuid import UUID

    try:
        return get_conversation_service().patch(UUID(conversation_id), payload, project_access=_admit_scope(request, payload.project_scope))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation was not found.") from exc
    except (ConversationNotFoundError, ConversationConflictError) as exc:
        raise _conversation_error(exc) from exc


@router.delete(
    "/api/v1/cortex/conversations/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_conversation(conversation_id: str, project_access: ProjectAccess | None = Depends(_query_access)) -> None:
    from uuid import UUID

    try:
        get_conversation_service().delete(UUID(conversation_id), project_access=project_access)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation was not found.") from exc
    except (ConversationNotFoundError, ConversationConflictError) as exc:
        raise _conversation_error(exc) from exc


def _turn_result(conversation_id, user, agent) -> ConversationTurnResult:
    metadata = agent.response_metadata or {}
    projected = {
        name: metadata[name]
        for name in (
            "agent_used",
            "tool_trace",
            "tool_outputs",
            "error",
            "resolved_tool_selection",
            "local_context_usage",
            "resolved_model",
            "usage",
            "timing",
            "cost_estimate",
            "context_usage",
            "context_references",
        )
        if name in metadata
    }
    return ConversationTurnResult(
        conversation_id=conversation_id,
        user_message_id=user.id,
        agent_message_id=agent.id,
        active_leaf_message_id=agent.id,
        message_status=agent.status,
        answer=agent.content,
        **projected,
    )


@router.post(
    "/api/v1/cortex/conversations/{conversation_id}/turns",
    response_model=ConversationTurnResult,
)
def conversation_turn(request: Request, conversation_id: str, payload: ConversationTurnRequest) -> ConversationTurnResult:
    try:
        parsed_id = UUID(conversation_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation was not found.") from exc
    project_access = _admit_scope(request, payload.project_scope)
    _record, future = _submit_run(parsed_id, payload, project_access=project_access)
    if future is not None:
        try:
            future.result()
        except RunHttpError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    if project_access is not None:
        try:
            project_access.validate()
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail="Project access denied.") from exc
    return _turn_result_for_message(parsed_id, payload.agent_message_id, project_access=project_access)


@router.post(
    "/api/v1/cortex/conversations/{conversation_id}/runs",
    response_model=RunRecord,
    status_code=status.HTTP_202_ACCEPTED,
)
def create_conversation_run(request: Request, conversation_id: str, payload: ConversationTurnRequest) -> RunRecord:
    try:
        parsed_id = UUID(conversation_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation was not found.") from exc
    record, _ = _submit_run(parsed_id, payload, project_access=_admit_scope(request, payload.project_scope))
    return record


@router.get("/api/v1/cortex/runs", response_model=list[RunRecord])
def list_cortex_runs(
    project_access: ProjectAccess | None = Depends(_query_access),
    status_filter: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=25, ge=1, le=100),
) -> list[RunRecord]:
    valid_statuses = {"queued", "running", "cancelling", "completed", "failed", "cancelled", "interrupted"}
    if status_filter is not None and status_filter not in valid_statuses:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Invalid run status.")
    return get_run_service().list_runs(status=status_filter, limit=limit, project_access=project_access)  # type: ignore[arg-type]


@router.get("/api/v1/cortex/runs/{run_id}", response_model=RunRecord)
def get_cortex_run(run_id: UUID, project_access: ProjectAccess | None = Depends(_query_access)) -> RunRecord:
    try:
        return get_run_service().get_run(run_id, project_access=project_access)
    except RunNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Run was not found.") from exc


@router.post("/api/v1/cortex/runs/{run_id}/cancel", response_model=RunRecord)
def cancel_cortex_run(run_id: UUID, project_access: ProjectAccess | None = Depends(_query_access)) -> RunRecord:
    try:
        return get_run_coordinator().cancel(run_id, project_access=project_access)
    except RunNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Run was not found.") from exc


@router.get("/api/v1/cortex/runs/{run_id}/events")
async def stream_cortex_run_events(run_id: UUID, request: Request, project_access: ProjectAccess | None = Depends(_query_access)) -> StreamingResponse:
    """Stream replayable, process-local activity for one partition-bound run."""
    last_event_id = _parse_last_event_id(request.headers.get("last-event-id"))
    try:
        record = await asyncio.to_thread(get_run_service().get_run, run_id, project_access=project_access)
    except RunNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Run was not found.") from exc
    buffer = get_run_coordinator().events.get(run_id)

    async def generate():
        if project_access is not None:
            try:
                await asyncio.to_thread(project_access.validate)
            except PermissionError:
                return
        if buffer is None:
            yield _format_sse(RunEventRegistry.durable_snapshot(record))
            return

        cursor = last_event_id
        events, gap, terminal = buffer.replay(cursor)
        if gap:
            snapshot = buffer.snapshot()
            yield _format_sse(snapshot)
            cursor = snapshot.sequence
        else:
            for event in events:
                yield _format_sse(event)
                cursor = event.sequence
        if terminal:
            return

        while not await request.is_disconnected():
            events, gap, terminal = await asyncio.to_thread(buffer.wait_for, cursor, 15.0)
            if project_access is not None:
                try:
                    await asyncio.to_thread(project_access.validate)
                except PermissionError:
                    return
            if gap:
                snapshot = buffer.snapshot()
                yield _format_sse(snapshot)
                cursor = snapshot.sequence
            elif events:
                for event in events:
                    yield _format_sse(event)
                    cursor = event.sequence
            else:
                yield ": heartbeat\n\n"
            if terminal:
                return

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _parse_last_event_id(value: str | None) -> int:
    if value is None:
        return 0
    try:
        parsed = int(value)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Last-Event-ID must be a non-negative integer.") from exc
    if parsed < 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Last-Event-ID must be a non-negative integer.")
    return parsed


def _format_sse(event: RunEvent) -> str:
    data = json.dumps(event.model_dump(mode="json"), separators=(",", ":"))
    return f"id: {event.sequence}\nevent: {event.type}\ndata: {data}\n\n"


def _submit_run(conversation_id: UUID, payload: ConversationTurnRequest, *, project_access: ProjectAccess | None = None) -> tuple[RunRecord, Future[object] | None]:
    """Prepare durable messages and submit one run through the shared coordinator."""
    service = get_conversation_service()
    coordinator = get_run_coordinator()
    if payload.project_scope and (not project_access or project_access.scope != payload.project_scope):
        raise HTTPException(status_code=403, detail="Project scope was not admitted.")
    admitted = False
    try:
        resolved = _resolved_turn_metadata(payload)
        if project_access is not None:
            try:
                authorize_project_turn(project_access, str(resolved["runtime"]))
            except PermissionError as exc:
                raise HTTPException(status_code=403, detail="Project model access denied.") from exc
        detail = service.detail(conversation_id, project_access=project_access)
        partition = detail.partition
        agent_key = payload.agent or detail.agent
        selected_tools = (
            payload.selected_tool_names
            if "selected_tool_names" in payload.model_fields_set
            else detail.selected_tool_names
        )
        tool_profile_id = (
            payload.tool_profile_id
            if "tool_profile_id" in payload.model_fields_set
            else detail.tool_profile_id
        )
        request_metadata = {
            "partition": partition,
            "effort": payload.effort,
            "selected_tool_names": selected_tools,
            "tool_profile_id": tool_profile_id,
            "snapshot_id": payload.snapshot_id,
            **resolved,
        }
        existing = coordinator.admit(
            conversation_id=conversation_id, agent_message_id=payload.agent_message_id, project_access=project_access
        )
        if existing is not None:
            _validate_replayed_turn(
                detail,
                payload=payload,
                agent_key=agent_key,
                request_metadata=request_metadata,
                run=existing,
            )
            return existing, coordinator.future_for(existing.id)
        admitted = True
        user, agent_message, history, replayed = service.begin_turn(
            conversation_id,
            project_access=project_access,
            user_id=payload.user_message_id,
            agent_id=payload.agent_message_id,
            parent_id=payload.parent_message_id,
            prompt=payload.prompt,
            agent=agent_key,
            request_metadata=request_metadata,
            selected_tool_names=selected_tools,
            tool_profile_id=tool_profile_id,
            partition=partition,
        )
        if replayed:
            coordinator.abandon_admission(payload.agent_message_id)
            existing = get_run_service().get_run_by_agent_message_id(payload.agent_message_id, project_access=project_access)
            if existing is not None:
                return existing, coordinator.future_for(existing.id)
            raise ConversationConflictError("Turn was completed before a run could be created.")
    except (ConversationNotFoundError, ConversationConflictError) as exc:
        if admitted:
            coordinator.abandon_admission(payload.agent_message_id)
        raise _conversation_error(exc) from exc
    except RunCapacityError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Cortex run capacity is full.") from exc
    except RunCoordinatorClosingError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="APEX is shutting down; Cortex runs are temporarily unavailable.",
        ) from exc
    except ActiveConversationRunError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A Cortex run is already active for this conversation.") from exc

    execution_kwargs = {
        "prompt": payload.prompt,
        "agent": agent_key,
        "effort": payload.effort,
        "model_id": request_metadata["resolved_model"],
        "context_window": request_metadata["effective_context_window"],
        "local_reasoning_mode": request_metadata["effective_local_reasoning_mode"],
        "history": history,
        "history_partition": partition,
        "tool_profile_id": tool_profile_id,
        "snapshot_id": payload.snapshot_id,
    }
    if selected_tools is not None:
        execution_kwargs["selected_tool_names"] = selected_tools
    execution_payload = AgentQueryRequest(
        **execution_kwargs,
    )
    try:
        with bind_project(project_access):
            if project_access is not None:
                authorize_project_turn(project_access, str(request_metadata["runtime"]))
            context_policy = ContextPolicy.from_settings(
                agent=agent_key,
                partition=partition,
                settings=get_settings_store().get_snapshot(),
                model_id=str(request_metadata["resolved_model"]),
            )
            briefing_queries = get_briefing_session_queries_optional()
            briefing_record = (
                briefing_queries.store.find_by_conversation(conversation_id, partition)
                if briefing_queries is not None else None
            )
            saved_evidence = saved_briefing_followup_context(
                briefing_record, prompt=payload.prompt, policy=context_policy
            )
        if project_access is not None:
            context_bundle = saved_evidence
        else:
            remaining_policy = replace(
                context_policy,
                max_retrieved_tokens=max(
                    0, context_policy.max_retrieved_tokens - saved_evidence.estimated_tokens
                ),
            )
            retrieved_context = ContextAssembler(
                get_retrieval_service(), get_knowledge_service()
            ).assemble(
                prompt=payload.prompt,
                conversation_id=conversation_id,
                policy=remaining_policy,
            )
            context_bundle = (
                combine_context_bundles(retrieved_context, saved_evidence)
                if saved_evidence.enabled else retrieved_context
            )
    except Exception as exc:
        _compensate_submission_failure(
            service=service,
            coordinator=coordinator,
            project_access=project_access,
            conversation_id=conversation_id,
            agent_message_id=agent_message.id,
        )
        if isinstance(exc, PermissionError):
            raise HTTPException(status_code=403, detail="Project access denied.") from exc
        raise
    limit_snapshot = RunLimitSnapshot(
        max_elapsed_seconds=CORTEX_RUNS_MAX_ELAPSED_SECONDS,
        max_retries=CORTEX_RUNS_MAX_RETRIES,
        max_model_turns=CORTEX_RUNS_MAX_MODEL_TURNS,
        max_tool_calls=CORTEX_RUNS_MAX_TOOL_CALLS,
    )
    metadata = request_metadata
    try:
        record, handle, _ = get_run_service().create_run(
            run_id=uuid4(), conversation_id=conversation_id, user_message_id=user.id,
            agent_message_id=agent_message.id, requested_model=str(metadata["resolved_model"]),
            limit_snapshot=limit_snapshot,
            project_access=project_access,
            partition=partition,
        )
    except Exception:
        _compensate_submission_failure(
            service=service,
            coordinator=coordinator,
            project_access=project_access,
            conversation_id=conversation_id,
            agent_message_id=agent_message.id,
        )
        raise

    def execute(control):
        with bind_project(project_access):
            if project_access is not None:
                authorize_project_turn(project_access, str(metadata["runtime"]))
            return execute_query(control)

    def execute_query(control):
        try:
            return query_agent(
                execution_payload,
                action_provenance={
                    "source_kind": "conversation_message",
                    "conversation_id": str(conversation_id),
                    "message_id": str(user.id),
                    "partition": partition,
                    "original_text": user.content,
                    "occurred_at": str(user.created_at),
                },
                context_bundle=context_bundle,
                execution_control=control,
                stream_observer=control.observe_provider_stream,
                activity_observer=control.publish_activity,
                execution_partition=partition,
            )
        except HTTPException as exc:
            raise RunHttpError(status_code=exc.status_code, detail=exc.detail) from exc

    def finalize(response, message_status: str, error_code: str | None):
        response_data = (
            {"error": error_code}
            if response is None
            else response.model_dump(mode="json", exclude={"answer"})
        )
        terminal_status = "completed" if message_status == "completed" else "cancelled" if message_status == "interrupted" else "failed"
        response_data["activity_steps"] = coordinator.events.activity_steps_for_completion(record.id, terminal_status)
        completed = service.finalize(
            conversation_id,
            agent_message.id,
            project_access=project_access,
            answer="" if response is None else response.answer,
            status=message_status,
            response_metadata=response_data,
        )
        if project_access is None and completed.status == "completed":
            try:
                get_retrieval_service().index_turn(user, completed, partition=partition)
            except Exception:
                pass
        return completed

    try:
        future = coordinator.submit(
            handle=handle, resolved_model=str(metadata["resolved_model"]), provider=str(metadata["provider"]), runtime=str(metadata["runtime"]), execute=execute, finalize_conversation=finalize,
        )
    except RunCoordinatorClosingError as exc:
        _compensate_submission_failure(
            service=service,
            coordinator=coordinator,
            project_access=project_access,
            conversation_id=conversation_id,
            agent_message_id=agent_message.id,
            handle=handle,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="APEX is shutting down; Cortex runs are temporarily unavailable.",
        ) from exc
    except Exception:
        _compensate_submission_failure(
            service=service,
            coordinator=coordinator,
            project_access=project_access,
            conversation_id=conversation_id,
            agent_message_id=agent_message.id,
            handle=handle,
        )
        raise
    return record, future


def _validate_replayed_turn(
    detail: ConversationDetail,
    *,
    payload: ConversationTurnRequest,
    agent_key: AgentKey,
    request_metadata: dict[str, object],
    run: RunRecord,
) -> None:
    """Apply the conversation store's replay identity checks before returning a run."""
    agent = next((message for message in detail.messages if message.id == payload.agent_message_id), None)
    user = next((message for message in detail.messages if message.id == payload.user_message_id), None)
    if (
        run.conversation_id != detail.id
        or agent is None
        or user is None
        or agent.conversation_id != detail.id
        or agent.parent_message_id != payload.user_message_id
        or agent.role != "agent"
        or agent.agent != agent_key
        or agent.request_metadata != request_metadata
        or user.conversation_id != detail.id
        or user.role != "user"
        or user.parent_message_id != payload.parent_message_id
        or user.content != payload.prompt
    ):
        raise ConversationConflictError("Message IDs cannot be reused with different turn content.")


def _compensate_submission_failure(
    *,
    service,
    coordinator,
    conversation_id: UUID,
    agent_message_id: UUID,
    handle=None,
    project_access: ProjectAccess | None = None,
) -> None:
    """Terminalize durable work and always return the pre-admitted worker slot."""
    try:
        service.finalize(
            conversation_id,
            agent_message_id,
            project_access=project_access,
            answer="",
            status="failed",
            response_metadata={"error": "internal_error"},
        )
    finally:
        try:
            if handle is not None:
                handle.finalize(
                    status="failed",
                    stop_reason="internal_error",
                    evidence=RunCompletionEvidence(final_message_status="failed"),
                    error=RunError(code="internal_error"),
                )
        finally:
            coordinator.abandon_admission(agent_message_id)


def _turn_result_for_message(conversation_id: UUID, agent_message_id: UUID, *, project_access: ProjectAccess | None = None) -> ConversationTurnResult:
    detail = get_conversation_service().detail(conversation_id, project_access=project_access)
    agent = next(message for message in detail.messages if message.id == agent_message_id)
    user = next(message for message in detail.messages if message.id == agent.parent_message_id)
    return _turn_result(conversation_id, user, agent)


def _profile_response(
    *, affected_profile_id: str | None = None
) -> ToolProfilesResponse:
    snapshot = get_settings_store().get_snapshot()
    return ToolProfilesResponse(
        profiles=[
            ToolProfileMetadata(
                id=profile.id,
                name=profile.name,
                description=profile.description,
                tool_names=list(profile.tool_names),
                built_in=profile.built_in,
                dynamic=profile.dynamic,
            )
            for profile in list_tool_profiles()
        ],
        default_profile_by_runtime=dict(
            snapshot.tool_profiles.default_profile_by_runtime
        ),
        affected_profile_id=affected_profile_id,
    )


def _custom_profile_map() -> dict[str, ToolProfile]:
    snapshot = get_settings_store().get_snapshot()
    return {
        profile.id: profile for profile in snapshot.tool_profiles.custom_profiles
    }


def _persist_custom_profiles(
    profiles: list[ToolProfile],
    defaults: dict[str, str] | None = None,
    *,
    affected_profile_id: str | None = None,
) -> ToolProfilesResponse:
    snapshot = get_settings_store().get_snapshot()
    get_settings_store().apply_patch(
        SettingsPatch(
            tool_profiles=ToolProfilesPatch(
                custom_profiles=profiles,
                default_profile_by_runtime=(
                    defaults
                    if defaults is not None
                    else dict(snapshot.tool_profiles.default_profile_by_runtime)
                ),
            )
        )
    )
    return _profile_response(affected_profile_id=affected_profile_id)


@router.get(
    "/api/v1/cortex/tool-profiles",
    response_model=ToolProfilesResponse,
)
def tool_profiles() -> ToolProfilesResponse:
    """Return built-in and settings-backed tool profiles."""
    return _profile_response()


@router.post(
    "/api/v1/cortex/tool-profiles",
    response_model=ToolProfilesResponse,
)
def create_tool_profile(payload: ToolProfileCreateRequest) -> ToolProfilesResponse:
    """Persist a custom profile without changing MCP authorization settings."""
    normalized_name = _normalize_profile_name(payload.name)
    profile_id = payload.id
    if profile_id is None:
        profile_id = re.sub(r"[^a-z0-9]+", "_", normalized_name.lower()).strip("_")
    if not profile_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A profile ID could not be derived from the profile name.",
        )
    profile_id = _normalize_profile_id(profile_id)
    if get_tool_profile(profile_id) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A built-in or saved profile already uses that ID.",
        )
    profiles = _custom_profile_map()
    profiles[profile_id] = ToolProfile(
        id=profile_id,
        name=normalized_name,
        description=payload.description.strip(),
        tool_names=_normalized_tool_names(payload.tool_names),
    )
    return _persist_custom_profiles(
        list(profiles.values()),
        affected_profile_id=profile_id,
    )


@router.patch(
    "/api/v1/cortex/tool-profiles/{profile_id}",
    response_model=ToolProfilesResponse,
)
def update_tool_profile(
    profile_id: str,
    payload: ToolProfileUpdateRequest,
) -> ToolProfilesResponse:
    """Edit an existing custom profile while preserving stale tool references."""
    normalized_id = _normalize_profile_id(profile_id)
    profiles = _custom_profile_map()
    current = profiles.get(normalized_id)
    if current is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Only saved custom profiles can be edited.",
        )
    normalized_name = (
        _normalize_profile_name(payload.name) if payload.name is not None else current.name
    )
    profiles[normalized_id] = current.model_copy(
        update={
            "name": normalized_name,
            "description": (
                payload.description.strip()
                if payload.description is not None
                else current.description
            ),
            "tool_names": (
                _normalized_tool_names(payload.tool_names)
                if payload.tool_names is not None
                else current.tool_names
            ),
        }
    )
    return _persist_custom_profiles(
        list(profiles.values()),
        affected_profile_id=normalized_id,
    )


@router.delete(
    "/api/v1/cortex/tool-profiles/{profile_id}",
    response_model=ToolProfilesResponse,
)
def delete_tool_profile(profile_id: str) -> ToolProfilesResponse:
    """Delete a saved custom profile and clear defaults pointing to it."""
    normalized_id = _normalize_profile_id(profile_id)
    profiles = _custom_profile_map()
    if normalized_id not in profiles:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Only saved custom profiles can be deleted.",
        )
    profiles.pop(normalized_id)
    snapshot = get_settings_store().get_snapshot()
    defaults = {
        agent: selected
        for agent, selected in snapshot.tool_profiles.default_profile_by_runtime.items()
        if selected != normalized_id
    }
    return _persist_custom_profiles(
        list(profiles.values()),
        defaults,
        affected_profile_id=normalized_id,
    )


@router.post(
    "/api/v1/cortex/tool-profiles/default",
    response_model=ToolProfilesResponse,
)
def set_tool_profile_default(
    payload: ToolProfileDefaultRequest,
) -> ToolProfilesResponse:
    """Assign a built-in or saved profile as one Agent's default."""
    profile_id = _normalize_profile_id(payload.profile_id)
    if get_tool_profile(profile_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="The requested tool profile does not exist.",
        )
    snapshot = get_settings_store().get_snapshot()
    defaults = dict(snapshot.tool_profiles.default_profile_by_runtime)
    defaults[payload.runtime] = profile_id
    return _persist_custom_profiles(
        list(snapshot.tool_profiles.custom_profiles),
        defaults,
        affected_profile_id=profile_id,
    )


@router.get("/api/v1/cortex/agent", response_model=CortexAgentResponse)
def cortex_agent() -> CortexAgentResponse:
    """Return the native Agent and its unified model catalog."""
    from core.api.cortex import build_model_catalog
    from core.agent.catalog import resolve_agent_display_name

    settings = get_settings_store().get_snapshot()
    catalog = build_model_catalog()
    return CortexAgentResponse(
        canonical_name=AGENT_SPECS["apex"].canonical_name,
        display_name=resolve_agent_display_name(settings.agent_display_name),
        description=AGENT_SPECS["apex"].description,
        selected_model=settings.ask_apex.selected_model,
        model_catalog=catalog,
    )


@router.post(
    "/api/v1/cortex/models/verify",
    response_model=CloudModelVerificationResponse,
)
def verify_model(payload: ModelVerificationRequest) -> CloudModelVerificationResponse:
    """Verify a cloud model without generating a turn."""
    profile = get_model_profile(payload.model_id)
    if profile is None or profile.runtime != "cloud":
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Only cloud models can be verified.")
    return verify_cloud_model_endpoint(payload.model_id)


@router.post(
    "/api/v1/cortex/local-model/unload",
    response_model=LocalUnloadResponse,
    operation_id="unload_active_local_model_endpoint_api_v1_cortex_local_model_unload_post",
    summary="Unload Active Local Model Endpoint",
)
def unload_local_model() -> LocalUnloadResponse:
    """
    Manually unload the currently active local model from memory.

    Returns success when no model is active or the unload completes cleanly.
    """
    return unload_active_local_model_endpoint()


@router.post(
    "/api/v1/cortex/local-model/load",
    response_model=LocalLoadResponse,
    operation_id="load_local_model_endpoint_api_v1_cortex_local_model_load_post",
    summary="Load Local Model Endpoint",
)
def load_local_model(payload: LocalLoadRequest) -> LocalLoadResponse:
    """Pre-warm a selected local model and confirm it is resident."""
    return load_local_model_endpoint(payload.model_id)
