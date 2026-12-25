"""Cortex Engine status and Agent query orchestration."""

from __future__ import annotations

import logging
from contextlib import nullcontext
from typing import Any, Callable, Literal, Mapping

from fastapi import HTTPException, status

from core import config
from core.agent.loop import ExecutionControl, build_agent_failure_details, run_agent_loop
from core.agent.providers.contract import ProviderStreamObserver
from core.agent.capabilities import CapabilityDescriptor
from core.agent.report_access import (
    ReportReadExecutionContext,
    bind_report_read_context,
    make_report_read_context,
)
from core.agent.tool_selection import (
    ResolvedToolSelection,
    resolve_selected_tools,
    selection_as_response_fields,
)
from core.agent.prompting import (
    SECURITY_BOUNDARY_DIRECTIVE,
    build_tool_access_instruction,
)
from core.agent.tool_schemas import descriptor_to_openai_schema, estimate_json_tokens
from core.agent.catalog import (
    ProviderModelProfile,
    build_provider_profile,
    build_agent_used_metadata,
    compose_agent_system_instruction,
    credential_missing_error,
    credential_missing_message,
    is_sandbox_query,
    resolve_effort,
    resolve_selected_model_profile,
)
from core.agent.model_catalog import (
    ModelProfile,
    get_model_profile,
    model_has_credentials,
    visible_cloud_models,
)
from core.agent.providers.cloud_verification import (
    cloud_status,
    record_cloud_request_failure,
    record_cloud_request_success,
    verify_cloud_model,
)
from core.agent.providers.factory import create_provider
from core.agent.providers.project_access import model_tools
from core.agent.pricing import PRICING_VERSION, agent_pricing
from core.agent.types import (
    AgentMessage,
    AgentQueryRequest,
    AgentQueryResponse,
    ToolPreflightResponse,
    ToolSelectionDiagnostics,
    ToolTokenBreakdown,
)
from core.api.demo import run_demo_agent_query
from core.api.models import (
    AgentModelCatalogEntry,
    CloudModelVerificationResponse,
    AgentPricingMetadata,
    ToolPreflightRequest,
)
from core.config import DEMO_MODE, is_dev_mode
from core.project_scope import ProjectAccess, current_access
from core.settings import get_settings_store
from core.context import ContextBundle, ContextPolicy

_LOGGER = logging.getLogger(__name__)

_PROVIDER_DISPLAY_NAMES: dict[str, str] = {
    "gemini": "Google AI Studio",
    "openrouter": "OpenRouter",
}


def _model_pricing_metadata(profile: ModelProfile) -> AgentPricingMetadata:
    pricing = agent_pricing(
        "apex",
        model=profile.model_id,
        provider=profile.provider,
    )
    rates = pricing.rates
    return AgentPricingMetadata(
        pricing_version=PRICING_VERSION,
        billing_basis=pricing.billing_basis,  # type: ignore[arg-type]
        input_per_million=rates.input_per_million,
        output_per_million=rates.output_per_million,
        cached_input_per_million=rates.cached_input_per_million,
        long_context_threshold_tokens=rates.long_context_threshold_tokens,
        long_context_input_per_million=rates.long_context_input_per_million,
        long_context_output_per_million=rates.long_context_output_per_million,
        long_context_cached_input_per_million=rates.long_context_cached_input_per_million,
    )


def _profile_to_catalog_entry(profile: ModelProfile) -> AgentModelCatalogEntry:
    capability_defaults: dict[str, dict[str, object]] = {
        "openrouter": {"streaming": "native", "structured_output": "unavailable", "usage_reporting": "reported", "measurements": ["total_duration_ms", "ttft_ms"]},
        "gemini": {"streaming": "native", "structured_output": "native", "usage_reporting": "reported", "measurements": ["total_duration_ms", "ttft_ms"]},
    }
    capability = capability_defaults[profile.provider]
    reasoning_options: list[str] | None = (
        list(profile.reasoning_options) if profile.reasoning_options else None
    )
    default_reasoning = profile.default_reasoning

    return AgentModelCatalogEntry(
        model_id=profile.model_id,
        display_name=profile.display_name,
        provider=profile.provider,
        runtime=profile.runtime,
        hosted_capabilities=sorted(profile.hosted_capabilities),
        credentials_configured=model_has_credentials(profile),
        pricing=_model_pricing_metadata(profile),
        reasoning_options=reasoning_options,
        default_reasoning=default_reasoning,
        maximum_context_window=profile.maximum_context_window,
        supports_encrypted_reasoning=profile.supports_encrypted_reasoning,
        streaming=capability["streaming"],
        structured_output=capability["structured_output"],
        usage_reporting=capability["usage_reporting"],
        supported_runtime_measurements=capability["measurements"],
    )


def _is_sandbox_agent_query(
    agent_key: str,
    *,
    execution_partition: Literal["production", "sandbox"] | None = None,
) -> bool:
    if execution_partition is not None:
        return execution_partition == "sandbox"
    settings = get_settings_store().get_snapshot().ask_apex
    return is_sandbox_query(
        sandbox_mode=settings.sandbox_mode,
        dev_mode=is_dev_mode(),
    )


def _cloud_hosted_tool_settings() -> tuple[bool, bool]:
    access = current_access()
    if access is not None and not access.search_allowed():
        return False, False
    hosted = get_settings_store().get_snapshot().ask_apex.cloud.hosted_tools
    return hosted.google_search, hosted.google_maps


def build_model_catalog() -> list[AgentModelCatalogEntry]:
    """Build the unified model catalog with model-specific availability state."""
    entries: list[AgentModelCatalogEntry] = []

    for model_profile in visible_cloud_models():
        entry = _profile_to_catalog_entry(model_profile)
        if not model_has_credentials(model_profile):
            provider_label = _PROVIDER_DISPLAY_NAMES.get(
                model_profile.provider, model_profile.provider
            )
            entry = entry.model_copy(
                update={
                    "status": "disabled",
                    "reason": f"{provider_label} API key is not configured ({model_profile.credential_env or 'API_KEY'})",
                }
            )
        else:
            cloud = cloud_status(model_profile.model_id)
            entry = entry.model_copy(
                update={
                    "status": cloud.status,
                    "status_source": cloud.source,
                    "status_checked_at": cloud.checked_at,
                    "reason": cloud.reason,
                }
            )
        entries.append(entry)
    return entries


def verify_cloud_model_endpoint(model_id: str) -> CloudModelVerificationResponse:
    """Force one non-generative model-access check for a cloud model."""
    if DEMO_MODE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cloud verification is unavailable in demo mode.",
        )
    model_profile = get_model_profile(model_id)
    if model_profile is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Requested Agent is not available.",
        )
    if not model_has_credentials(model_profile):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Configure this Agent's provider credentials before verification.",
        )
    try:
        result = verify_cloud_model(model_id)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cloud verification is already in progress.",
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cloud verification cannot run for this Agent.",
        ) from exc
    return CloudModelVerificationResponse(
        model_id=model_id,
        status=result.status,
        reason=result.reason,
        checked_at=result.checked_at,
    )


def _trim_agent_history(
    history: list[AgentMessage], max_messages: int
) -> list[AgentMessage]:
    """
    Bound session history so prompt evaluation cost stays flat over a session.

    After the cut, leading non-user messages are dropped so the model never
    sees orphaned tool output or an Agent reply without its prompt at the
    start of the window.
    """
    if len(history) <= max_messages:
        return list(history)

    trimmed = list(history[-max_messages:])
    while trimmed and trimmed[0].role != "user":
        trimmed.pop(0)
    return trimmed


def _prepare_agent_payload(
    payload: AgentQueryRequest,
    *,
    agent_key: str,
    model_id: str,
    execution_partition: Literal["production", "sandbox"] | None = None,
) -> AgentQueryRequest:
    """Apply the same bounded history partition used by execution and preflight."""
    prepared = payload.model_copy(
        update={
            "model_id": model_id,
            "history": _trim_agent_history(
                payload.history, config.MAX_RECENT_CONVERSATION_MESSAGES
            )
        }
    )
    if _is_sandbox_agent_query(agent_key, execution_partition=execution_partition):
        if prepared.history_partition != "sandbox":
            prepared = prepared.model_copy(update={"history": []})
    elif prepared.history_partition != "production":
        prepared = prepared.model_copy(update={"history": []})
    return prepared


def _create_provider(profile: ProviderModelProfile, api_key: str):
    return create_provider(profile, api_key)


def _execute_agent_turn(
    payload: AgentQueryRequest,
    profile: ProviderModelProfile,
    *,
    agent_key: str,
    api_key: str | None,
    resolved_effort: NativeEffort | None,
    selected_tools: list[CapabilityDescriptor] | None = None,
    tool_selection: ToolSelectionDiagnostics | None = None,
    user_designation: str = "",
    agent_display_name: str = "",
    action_provenance: Mapping[str, object] | None = None,
    context_bundle: ContextBundle | None = None,
    execution_control: ExecutionControl | None = None,
    stream_observer: ProviderStreamObserver | None = None,
    activity_observer: Callable[[str, dict[str, Any]], None] | None = None,
    report_read_context: ReportReadExecutionContext | None = None,
) -> AgentQueryResponse:
    """Select the provider and run the bounded agent loop."""
    selected_tools, hosted = model_tools(
        "cloud",
        selected_tools or [],
        getattr(profile, "hosted_tools", frozenset()),
    )
    try:
        provider = _create_provider(profile, api_key or "")
        base_prompt = config.AGENT_SYSTEM_PROMPT

        system_instruction = (
            compose_agent_system_instruction(
                agent_key,
                base_prompt,
                user_designation=user_designation,
                agent_display_name=agent_display_name,
            )
            + build_tool_access_instruction(
                [descriptor.name for descriptor in selected_tools or []],
                hosted_tool_names=tuple(sorted(hosted)),
            )
        )

        if context_bundle is not None and context_bundle.rendered:
            execution_prompt = f"{context_bundle.rendered.strip()}\n\n{payload.prompt}"
            execution_payload = payload.model_copy(update={"prompt": execution_prompt})
        else:
            execution_payload = payload

        report_context_scope = (
            bind_report_read_context(report_read_context)
            if report_read_context is not None
            else nullcontext()
        )
        with report_context_scope:
            response = run_agent_loop(
                execution_payload,
                provider,
                profile,
                system_instruction_override=system_instruction,
                selected_tools=selected_tools,
                tool_selection=tool_selection,
                agent_key=agent_key,
                action_provenance=action_provenance,
                execution_control=execution_control,
                stream_observer=stream_observer,
                activity_observer=activity_observer,
            )
        if not response.error:
            record_cloud_request_success(
                provider=profile.provider,
                model=profile.api_model,
            )
        response.agent_used = build_agent_used_metadata(
            agent_key,
            provider=profile.provider,
            configured_model=profile.api_model,
            resolved_model=response.resolved_model,
            requested_effort=payload.effort,
            resolved_effort=resolved_effort,
            runtime="cloud",
            hosted_tools=hosted if hasattr(profile, "hosted_tools") else None,
        )
        if context_bundle is not None:
            response.context_usage = {
                "estimated_tokens": context_bundle.estimated_tokens,
                "truncated": context_bundle.truncated,
            }
            response.context_references = [reference.as_dict() for reference in context_bundle.references]
        return response
    except Exception as exc:
        from core.agent.loop import ExecutionStopped

        if isinstance(exc, ExecutionStopped):
            raise
        record_cloud_request_failure(
            exc,
            provider=profile.provider,
            model=profile.api_model,
        )
        _LOGGER.exception(
            "Agent turn failed for model configuration %s",
            agent_key,
        )
        answer, error_detail = build_agent_failure_details(profile, exc)
        response = AgentQueryResponse(
            answer=answer,
            agent_used=build_agent_used_metadata(
                agent_key,
                provider=profile.provider,
                configured_model=profile.api_model,
                resolved_model=None,
                requested_effort=payload.effort,
                resolved_effort=resolved_effort,
                runtime="cloud",
                hosted_tools=hosted if hasattr(profile, "hosted_tools") else None,
            ),
            error=error_detail,
        )
        if tool_selection is not None:
            response.resolved_tool_selection = tool_selection
        return response


def _explicit_selection_names(
    payload: AgentQueryRequest,
) -> list[str] | None:
    """Return explicit names while preserving omitted-vs-empty semantics."""
    if "selected_tool_names" in payload.model_fields_set:
        return list(payload.selected_tool_names)
    return None


def _selection_failure_detail(selection: ResolvedToolSelection) -> dict[str, Any]:
    """Build a structured HTTP detail without exposing provider internals."""
    return {
        "message": "One or more selected tools are invalid or unavailable.",
        "rejected_tools": [
            failure.model_dump() for failure in selection.diagnostics.rejected_tools
        ],
        "requested_tool_names": selection.diagnostics.requested_tool_names,
    }


def _estimate_agent_request(
    payload: AgentQueryRequest,
    profile: ProviderModelProfile,
    selection: ResolvedToolSelection,
    *,
    agent_key: str,
) -> ToolPreflightResponse:
    """Estimate the model-facing request from the canonical execution inputs."""
    policy = ContextPolicy.from_settings(
        agent=agent_key,
        partition=payload.history_partition,
        settings=get_settings_store().get_snapshot(),
        model_id=payload.model_id,
    )
    retrieved_tokens = policy.max_retrieved_tokens if current_access() is None and policy.permits_retrieval else 0
    base_prompt = config.AGENT_SYSTEM_PROMPT
    system_instruction = compose_agent_system_instruction(
        agent_key,
        base_prompt,
        user_designation=get_settings_store().get_snapshot().user_designation,
        agent_display_name=get_settings_store().get_snapshot().agent_display_name,
    ) + build_tool_access_instruction(
        [descriptor.name for descriptor in selection.descriptors],
        hosted_tool_names=tuple(sorted(getattr(profile, "hosted_tools", ()))),
    )
    history_payload = [
        message.model_dump(exclude_none=True, exclude={"provider_output_items"})
        for message in payload.history
    ]
    system_tokens = estimate_json_tokens(
        system_instruction + SECURITY_BOUNDARY_DIRECTIVE
    )
    history_tokens = estimate_json_tokens(history_payload)
    schema_tokens = (
        estimate_json_tokens(
            [
                descriptor_to_openai_schema(descriptor)
                for descriptor in selection.descriptors
            ]
        )
        if selection.descriptors
        else 0
    )
    prompt_tokens = estimate_json_tokens(payload.prompt)
    total = system_tokens + history_tokens + retrieved_tokens + schema_tokens + prompt_tokens
    can_proceed = not selection.failures
    warning: str | None = None
    if selection.failures:
        warning = (
            "One or more selected tools are unavailable or unauthorized. "
            "Remove them before submitting."
        )
    return ToolPreflightResponse(
        agent=agent_key,  # type: ignore[arg-type]
        selection=selection.diagnostics,
        breakdown=ToolTokenBreakdown(
            system_instructions=system_tokens,
            conversation_history=history_tokens,
            telemetry_context=0,
            retrieved_context=retrieved_tokens,
            selected_tool_schemas=schema_tokens,
            current_prompt=prompt_tokens,
            total=total,
        ),
        warning=warning,
        can_proceed=can_proceed,
    )


def authorize_project_turn(access: ProjectAccess, runtime: str) -> None:
    """Demo turns use a local fixture even when the saved model is hosted."""
    if DEMO_MODE and access.mode == "demo":
        access.validate()
    else:
        access.require_model(runtime)


def require_turn_credentials(profile: ModelProfile) -> None:
    if not DEMO_MODE and not model_has_credentials(profile):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=credential_missing_message(profile.model_id, profile),
        )


def resolve_query_model(
    agent_key: str,
    model_id: str | None,
) -> ModelProfile:
    if agent_key != "apex":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown Agent: {agent_key!r}",
        )
    if model_id is not None:
        model_profile = get_model_profile(model_id)
        if model_profile is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Choose a supported cloud model before asking Lynx.",
            )
    else:
        try:
            model_profile = resolve_selected_model_profile(demo=DEMO_MODE)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    access = current_access()
    if access is not None:
        authorize_project_turn(access, model_profile.runtime)
    return model_profile


def build_tool_preflight(payload: ToolPreflightRequest) -> ToolPreflightResponse:
    """Build an Agent-specific estimate without making a provider call."""
    agent_key = payload.agent
    model_profile = resolve_query_model(agent_key, payload.model_id)
    access = current_access()
    if payload.project_scope and (not access or access.scope != payload.project_scope):
        raise HTTPException(status_code=403, detail="Project scope was not admitted.")

    google_search, google_maps = _cloud_hosted_tool_settings()
    resolved_effort = resolve_effort(model_profile, payload.effort)
    profile = build_provider_profile(
        native_effort=resolved_effort,
        google_search_enabled=google_search,
        google_maps_enabled=google_maps,
        model_id=model_profile.model_id,
        agent_display_name=get_settings_store().get_snapshot().agent_display_name,
    )
    history: list[AgentMessage] = []
    history_partition = access.partition if access else "production"
    if payload.conversation_id:
        from uuid import UUID
        from core.conversations import get_conversation_service

        try:
            conversation_id = UUID(payload.conversation_id)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="conversation_id must be a UUID.") from exc
        service = get_conversation_service()
        if access is None:
            history = service.active_history(conversation_id)
            history_partition = service.partition()
        else:
            history = service.active_history(conversation_id, project_access=access)
            history_partition = access.partition
    query_payload_kwargs: dict[str, Any] = {
        "prompt": payload.prompt,
        "agent": agent_key,
        "model_id": model_profile.model_id,
        "effort": payload.effort,
        "tool_profile_id": payload.tool_profile_id,
        "history": history,
        "history_partition": history_partition,
        "snapshot_id": payload.snapshot_id,
    }
    if (
        "selected_tool_names" in payload.model_fields_set
        and payload.selected_tool_names is not None
    ):
        query_payload_kwargs["selected_tool_names"] = list(payload.selected_tool_names)
    query_payload = _prepare_agent_payload(
        AgentQueryRequest(**query_payload_kwargs),
        agent_key=agent_key,
        model_id=model_profile.model_id,
        execution_partition=access.partition if access else None,
    )
    selection = resolve_selected_tools(
        agent_key,
        _explicit_selection_names(query_payload),
        tool_profile_id=payload.tool_profile_id,
        model_id=query_payload.model_id,
        execution_partition=access.partition if access else None,
    )
    return _estimate_agent_request(
        query_payload,
        profile,
        selection,
        agent_key=agent_key,
    )


def query_agent(
    payload: AgentQueryRequest,
    *,
    action_provenance: Mapping[str, object] | None = None,
    context_bundle: ContextBundle | None = None,
    execution_control: ExecutionControl | None = None,
    stream_observer: ProviderStreamObserver | None = None,
    activity_observer: Callable[[str, dict[str, Any]], None] | None = None,
    execution_partition: Literal["production", "sandbox"] | None = None,
) -> AgentQueryResponse:
    """
    Execute one Cortex Engine Agent turn with optional tool calling.

    Runs synchronously so uvicorn can offload blocking provider I/O to a
    worker thread.
    """
    settings = get_settings_store().get_snapshot()
    if not settings.ask_apex.enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Agent queries are currently disabled in Settings.",
        )

    agent_key = payload.agent
    model_profile = resolve_query_model(agent_key, payload.model_id)
    payload = payload.model_copy(update={"model_id": model_profile.model_id})

    access = current_access()
    if access is not None:
        if execution_partition is not None and execution_partition != access.partition:
            raise PermissionError("Project partition changed.")
        execution_partition = access.partition

    report_partition = execution_partition
    if report_partition is None:
        try:
            from core.conversations import get_conversation_service

            report_partition = get_conversation_service().partition()
        except RuntimeError:
            # Some direct/internal callers do not have conversation services.
            # Keep their existing query behavior and fail report reads closed.
            report_partition = "unavailable"
        else:
            execution_partition = report_partition

    report_read_context = make_report_read_context(
        model_id=model_profile.model_id,
        partition=report_partition,
    )

    resolved_effort = resolve_effort(model_profile, payload.effort)
    google_search, google_maps = _cloud_hosted_tool_settings()
    profile = build_provider_profile(
        native_effort=resolved_effort,
        google_search_enabled=google_search,
        google_maps_enabled=google_maps,
        model_id=model_profile.model_id,
        agent_display_name=settings.agent_display_name,
    )
    selection = resolve_selected_tools(
        agent_key,
        _explicit_selection_names(payload),
        tool_profile_id=payload.tool_profile_id,
        model_id=model_profile.model_id,
        execution_partition=execution_partition,
    )
    if selection.failures:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_selection_failure_detail(selection),
        )

    if DEMO_MODE:
        return run_demo_agent_query(
            payload,
            model_profile=model_profile,
            resolved_effort=resolved_effort,
            tool_selection=selection.diagnostics,
        )

    if model_profile.credential_env and not model_has_credentials(model_profile):
        return AgentQueryResponse(
            answer=credential_missing_message(model_profile.model_id, model_profile),
            agent_used=build_agent_used_metadata(
                agent_key,
                provider=profile.provider,
                configured_model=profile.api_model,
                resolved_model=None,
                requested_effort=payload.effort,
                resolved_effort=resolved_effort,
                runtime=model_profile.runtime,
                hosted_tools=getattr(profile, "hosted_tools", None),
            ),
            error=credential_missing_error(model_profile.model_id, model_profile),
            **selection_as_response_fields(selection),
        )

    if access is not None:
        access.require_model(model_profile.runtime)
    payload = _prepare_agent_payload(
        payload,
        agent_key=agent_key,
        model_id=model_profile.model_id,
        execution_partition=execution_partition,
    )

    api_key = None
    if model_profile.credential_env:
        import os

        api_key = os.getenv(model_profile.credential_env)

    return _execute_agent_turn(
        payload,
        profile,
        agent_key=agent_key,
        api_key=api_key,
        resolved_effort=resolved_effort,
        selected_tools=list(selection.descriptors),
        tool_selection=selection.diagnostics,
        user_designation=settings.user_designation,
        agent_display_name=settings.agent_display_name,
        action_provenance=action_provenance,
        context_bundle=context_bundle,
        execution_control=execution_control,
        stream_observer=stream_observer,
        activity_observer=activity_observer,
        report_read_context=report_read_context,
    )
