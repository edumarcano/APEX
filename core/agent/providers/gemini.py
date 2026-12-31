import base64
import logging
import time
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlparse

from google import genai
from google.genai import types
from google.genai.errors import APIError

from core.agent.capabilities import CapabilityDescriptor
from core.agent.providers.contract import (
    wrap_untrusted_tool_output,
    ProviderToolEvent,
    ProviderTurnResult,
    ProviderStreamEvent,
    ProviderStreamObserver,
    merge_token_usage,
)
from core.agent.providers.gemini_models import GeminiModelProfile
from core.agent.providers.project_access import bind_model_attempt, model_tools, require_model_attempt
from core.agent.providers.retries import (
    call_with_bounded_retries,
    exponential_backoff_seconds,
    fixed_backoff_seconds,
)
from core.agent.types import (
    AgentMessage,
    Citation,
    GroundingPresentation,
    TokenUsage,
    ToolCall,
)

GEMINI_REQUEST_TIMEOUT_SECONDS = 120.0
_LOGGER = logging.getLogger(__name__)
_GEMINI_FINISH_REASONS = frozenset(
    {
        "FINISH_REASON_UNSPECIFIED",
        "STOP",
        "MAX_TOKENS",
        "SAFETY",
        "RECITATION",
        "LANGUAGE",
        "OTHER",
        "BLOCKLIST",
        "PROHIBITED_CONTENT",
        "SPII",
        "MALFORMED_FUNCTION_CALL",
        "IMAGE_SAFETY",
        "UNEXPECTED_TOOL_CALL",
        "NO_IMAGE",
        "IMAGE_PROHIBITED_CONTENT",
        "IMAGE_RECITATION",
        "IMAGE_OTHER",
    }
)


def _gemini_finish_reason(response: Any) -> str:
    """Return a bounded enum-like finish reason without provider payload text."""
    candidates = getattr(response, "candidates", None) or []
    if not candidates:
        return "unknown"
    reason = getattr(candidates[0], "finish_reason", None)
    if reason is None:
        return "unknown"
    reason_name = getattr(reason, "name", None)
    normalized = reason_name if isinstance(reason_name, str) else str(reason)
    if "." in normalized:
        normalized = normalized.rsplit(".", 1)[-1]
    normalized = normalized.upper()
    if normalized in _GEMINI_FINISH_REASONS:
        return normalized
    return "unknown"


def _merge_fragmented_json(existing: dict[str, Any], fragment: str) -> dict[str, Any]:
    """Merge a Gemini argument fragment without exposing the raw fragment."""
    import json

    try:
        parsed = json.loads(fragment)
    except (TypeError, ValueError):
        return existing
    if isinstance(parsed, dict):
        existing.update(parsed)
    return existing


def _messages_to_contents(messages: list[AgentMessage]) -> list[types.Content]:
    contents: list[types.Content] = []

    for message in messages:
        parts: list[types.Part] = []

        if message.role == "user":
            if message.content:
                parts.append(types.Part.from_text(text=message.content))
            if parts:
                contents.append(types.Content(role="user", parts=parts))

        elif message.role == "agent":
            if message.content:
                parts.append(types.Part.from_text(text=message.content))
            if message.tool_calls:
                for call in message.tool_calls:
                    part = types.Part.from_function_call(
                        name=call.name, args=call.arguments
                    )
                    part.function_call.id = call.id
                    if call.thought_signature:
                        try:
                            part.thought_signature = base64.b64decode(
                                call.thought_signature
                            )
                        except Exception:
                            pass
                    parts.append(part)
            if parts:
                contents.append(types.Content(role="model", parts=parts))

        elif message.role == "tool":
            if message.tool_results:
                for result in message.tool_results:
                    wrapped_output = wrap_untrusted_tool_output(result)
                    part = types.Part.from_function_response(
                        name=result.name, response={"result": wrapped_output},
                    )
                    part.function_response.id = result.id
                    parts.append(part)
                contents.append(types.Content(role="user", parts=parts))

    return contents


def _signature(part: types.Part) -> str | None:
    signature = getattr(part, "thought_signature", None)
    if isinstance(signature, bytes):
        return base64.b64encode(signature).decode("ascii")
    return signature if isinstance(signature, str) else None


def _fallback_ids(reserved: set[str]):
    index = 0
    while True:
        candidate = f"call_{index}"
        if candidate not in reserved:
            yield candidate
        index += 1


def _content_to_agent_message(content: types.Content) -> AgentMessage:
    text_segments: list[str] = []
    tool_calls: list[ToolCall] = []

    fallback = _fallback_ids({
        part.function_call.id for part in content.parts or []
        if part.function_call and part.function_call.id
    })
    for part in content.parts or []:
        if part.text and getattr(part, "thought", False) is not True:
            text_segments.append(part.text)
        if part.function_call is not None:
            function_call = part.function_call
            call_id = function_call.id or next(fallback)
            tool_calls.append(
                ToolCall(
                    id=call_id,
                    name=function_call.name,
                    arguments=function_call.args or {},
                    thought_signature=_signature(part),
                )
            )

    combined_content = "".join(text_segments) if text_segments else None
    return AgentMessage(
        role="agent",
        content=combined_content,
        tool_calls=tool_calls or None,
    )


def _descriptors_to_gemini_tools(
    descriptors: list[CapabilityDescriptor],
) -> list[types.Tool]:
    """Convert capability descriptors into Gemini function declarations."""
    declarations = [
        types.FunctionDeclaration(
            name=descriptor.name,
            description=descriptor.description,
            parameters_json_schema=descriptor.input_schema,
        )
        for descriptor in descriptors
    ]
    return [types.Tool(function_declarations=declarations)]


def _parse_gemini_usage(response: Any) -> TokenUsage | None:
    metadata = getattr(response, "usage_metadata", None)
    if metadata is None:
        return None

    input_tokens = getattr(metadata, "prompt_token_count", None)
    output_tokens = getattr(metadata, "candidates_token_count", None)
    total_tokens = getattr(metadata, "total_token_count", None)
    cached_tokens = getattr(metadata, "cached_content_token_count", None)
    reasoning_tokens = getattr(metadata, "thoughts_token_count", None)

    if all(
        value is None
        for value in (
            input_tokens,
            output_tokens,
            total_tokens,
            cached_tokens,
            reasoning_tokens,
        )
    ):
        return None

    def _as_int(value: Any) -> int | None:
        return value if isinstance(value, int) else None

    return TokenUsage(
        input_tokens=_as_int(input_tokens),
        cached_input_tokens=_as_int(cached_tokens),
        reasoning_tokens=_as_int(reasoning_tokens),
        output_tokens=_as_int(output_tokens),
        total_tokens=_as_int(total_tokens),
    )


def _safe_grounding_uri(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    parsed = urlparse(value)
    return value if parsed.scheme in {"http", "https"} and parsed.netloc else None


def _markdown_link(label: str, uri: str) -> str:
    escaped_label = label.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]")
    escaped_uri = uri.replace("\\", "%5C").replace(")", "%29")
    return f"[{escaped_label}]({escaped_uri})"


def _inline_grounding_citations(
    text: str | None,
    metadata: Any,
    links_by_chunk: dict[int, str],
) -> str | None:
    """Place provider citations beside the response text they support."""
    if not text or not links_by_chunk:
        return text

    insertions: list[tuple[int, str]] = []
    for support in getattr(metadata, "grounding_supports", None) or []:
        segment = getattr(support, "segment", None)
        end_index = getattr(segment, "end_index", None)
        chunk_indices = getattr(support, "grounding_chunk_indices", None)
        if not isinstance(end_index, int) or not isinstance(chunk_indices, list):
            continue
        if end_index < 0 or end_index > len(text):
            continue
        links = [
            links_by_chunk[index]
            for index in chunk_indices
            if isinstance(index, int) and index in links_by_chunk
        ]
        if links:
            insertions.append((end_index, " " + " ".join(links)))

    rendered = text
    for end_index, citation_text in sorted(insertions, reverse=True):
        rendered = rendered[:end_index] + citation_text + rendered[end_index:]
    return rendered


def _parse_grounding(
    response: Any,
    text: str | None = None,
) -> tuple[list[Citation], list[ProviderToolEvent], GroundingPresentation | None, str | None]:
    """Normalize Gemini grounding while retaining required presentation material."""
    candidates = getattr(response, "candidates", None) or []
    if not candidates:
        return [], [], None, text
    metadata = getattr(candidates[0], "grounding_metadata", None)
    if metadata is None:
        return [], [], None, text

    citations: list[Citation] = []
    links_by_chunk: dict[int, str] = {}
    saw_web = False
    saw_maps = False
    for index, chunk in enumerate(getattr(metadata, "grounding_chunks", None) or []):
        web = getattr(chunk, "web", None)
        maps = getattr(chunk, "maps", None)
        source = web or maps
        if source is None:
            continue
        saw_web = saw_web or web is not None
        saw_maps = saw_maps or maps is not None
        uri = _safe_grounding_uri(getattr(source, "uri", None))
        title = getattr(source, "title", None)
        citations.append(
            Citation(
                title=title if isinstance(title, str) else None,
                uri=uri,
                source="google_search" if web is not None else "google_maps",
            )
        )
        if uri is not None:
            if web is not None:
                links_by_chunk[index] = _markdown_link(str(index + 1), uri)
            else:
                source_name = title if isinstance(title, str) and title else "Source"
                links_by_chunk[index] = _markdown_link(
                    f"Google Maps: {source_name}", uri
                )

    if getattr(metadata, "google_maps_widget_context_token", None):
        saw_maps = True

    events: list[ProviderToolEvent] = []
    if saw_web:
        events.append(
            ProviderToolEvent(name="google_search", status="ok", billable_units=1)
        )
    if saw_maps:
        events.append(
            ProviderToolEvent(name="google_maps", status="ok", billable_units=1)
        )
    search_entry_point = getattr(metadata, "search_entry_point", None)
    rendered_content = getattr(search_entry_point, "rendered_content", None)
    grounding = (
        GroundingPresentation(search_suggestions_html=rendered_content)
        if isinstance(rendered_content, str) and rendered_content.strip()
        else None
    )
    return citations, events, grounding, _inline_grounding_citations(
        text, metadata, links_by_chunk
    )


def _is_retryable_gemini_error(exc: BaseException) -> bool:
    return isinstance(exc, APIError) and exc.code in {429, 500, 502, 503, 504}


def _gemini_wait_seconds(attempt: int, exc: BaseException) -> float:
    if isinstance(exc, APIError) and exc.code == 429:
        return exponential_backoff_seconds(attempt)
    return fixed_backoff_seconds(attempt)


class GeminiProvider:
    def __init__(self, api_key: str) -> None:
        self.client = genai.Client(
            api_key=api_key,
            # Keep retries in our loop so every request rechecks project authority.
            http_options=types.HttpOptions(
                timeout=int(GEMINI_REQUEST_TIMEOUT_SECONDS * 1000),
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )

    def generate_turn(
        self,
        messages: list[AgentMessage],
        tools: list[CapabilityDescriptor],
        profile: GeminiModelProfile,
        system_instruction_override: str | None = None,
        *,
        execution_control: Any | None = None,
        stream_observer: ProviderStreamObserver | None = None,
        output_schema: dict[str, Any] | None = None,
        output_token_limit: int | None = None,
    ) -> ProviderTurnResult:
        tools, _ = model_tools("cloud", tools, profile.hosted_tools)
        check_access = bind_model_attempt("cloud", tools)
        contents = _messages_to_contents(messages)

        config_kwargs: dict[str, Any] = {
            "system_instruction": (
                system_instruction_override or profile.system_instruction
            ),
            "automatic_function_calling": types.AutomaticFunctionCallingConfig(disable=True),
            "thinking_config": types.ThinkingConfig(
                thinking_level=profile.thinking_level,
            ),
        }
        if tools:
            config_kwargs["tools"] = _descriptors_to_gemini_tools(tools)
        # Gemini rejected both the provider-native schema and JSON Schema
        # projection for briefing output. Keep JSON mode, then enforce the
        # complete contract through APEX's parser and canonical validation.
        schema_applied = False
        if output_schema and not tools:
            config_kwargs["response_mime_type"] = "application/json"
        if output_token_limit is not None:
            config_kwargs["max_output_tokens"] = output_token_limit

        config = types.GenerateContentConfig(**config_kwargs)

        def _request_config() -> types.GenerateContentConfig:
            check_access()
            request_config = config
            if execution_control is not None:
                execution_control.before_provider_attempt()
                request_config = config.model_copy(update={
                    "http_options": types.HttpOptions(
                        timeout=max(
                            1,
                            int(
                                min(
                                    GEMINI_REQUEST_TIMEOUT_SECONDS,
                                    execution_control.remaining_seconds(),
                                )
                                * 1000
                            ),
                        )
                    )
                })
            return request_config

        def _generate() -> Any:
            if execution_control is not None:
                execution_control.before_provider_attempt()
            return self.client.models.generate_content_stream(
                model=profile.api_model,
                contents=contents,
                config=_request_config(),
            )

        def check_attempt() -> None:
            if execution_control is not None:
                execution_control.before_provider_attempt()
            require_model_attempt("cloud", tools)

        def _consume() -> Any:
            stream = _generate()
            text_parts: list[str] = []
            tool_parts: dict[str, dict[str, Any]] = {}
            chunks: list[Any] = []
            last_candidates: Any = None
            stream_started = time.perf_counter()
            ttft_ms: float | None = None
            try:
                for chunk in stream:
                    if execution_control is not None:
                        execution_control.before_provider_attempt()
                    chunks.append(chunk)
                    chunk_candidates = getattr(chunk, "candidates", None) or []
                    if chunk_candidates:
                        last_candidates = chunk_candidates
                    for candidate in chunk_candidates:
                        content = getattr(candidate, "content", None)
                        for part in getattr(content, "parts", None) or []:
                            if (
                                getattr(part, "text", None)
                                and getattr(part, "thought", False) is not True
                            ):
                                text = str(part.text)
                                text_parts.append(text)
                                if ttft_ms is None:
                                    ttft_ms = round((time.perf_counter() - stream_started) * 1000, 2)
                                if stream_observer is not None:
                                    stream_observer(ProviderStreamEvent(kind="text", text=text))
                            function_call = getattr(part, "function_call", None)
                            if function_call is not None:
                                provider_id = getattr(function_call, "id", None)
                                provider_index = getattr(part, "index", None)
                                index = len(tool_parts)
                                if provider_id:
                                    key = f"id:{provider_id}"
                                elif provider_index is not None:
                                    key = f"index:{provider_index}"
                                else:
                                    key = f"anonymous:{index}"
                                raw_name = getattr(function_call, "name", None)
                                raw_args = getattr(function_call, "args", None) or {}
                                state = tool_parts.setdefault(key, {
                                    "id": provider_id,
                                    "name": "",
                                    "arguments": {},
                                    "arguments_buffer": "",
                                    "reset_sent": False,
                                })
                                if signature := _signature(part):
                                    state["signature"] = signature
                                if isinstance(raw_name, str) and raw_name.strip():
                                    state["name"] = raw_name
                                if isinstance(raw_args, dict):
                                    state["arguments"].update(raw_args)
                                elif isinstance(raw_args, str):
                                    state["arguments_buffer"] += raw_args
                                    _merge_fragmented_json(state["arguments"], state["arguments_buffer"])
                                if state["name"] == "":
                                    continue
                                if text_parts and stream_observer is not None and not state["reset_sent"]:
                                    stream_observer(ProviderStreamEvent(kind="reset"))
                                    state["reset_sent"] = True
                fallback = _fallback_ids({state["id"] for state in tool_parts.values() if state["id"]})
                normalized_tool_calls = [
                    ToolCall(
                        id=state["id"] or next(fallback), name=state["name"],
                        arguments=state["arguments"], thought_signature=state.get("signature"),
                    )
                    for state in tool_parts.values() if state.get("name")
                ]
                if chunks:
                    result = chunks[-1]
                    return SimpleNamespace(
                        candidates=last_candidates,
                        usage_metadata=getattr(result, "usage_metadata", None),
                        model_version=getattr(result, "model_version", None),
                        model=getattr(result, "model", None),
                        _stream_text="".join(text_parts) or None,
                        _stream_tool_calls=normalized_tool_calls,
                        _stream_measurements={"ttft_ms": ttft_ms} if ttft_ms is not None else {},
                    )
                raise ValueError("Gemini native stream returned no chunks.")
            finally:
                close = getattr(stream, "close", None)
                if callable(close):
                    close()

        started = time.perf_counter()
        response, retry_count = call_with_bounded_retries(
            _consume,
            is_retryable=_is_retryable_gemini_error,
            wait_seconds=_gemini_wait_seconds,
            log_label="gemini",
            check=check_attempt,
            before_retry=execution_control.before_retry if execution_control is not None else None,
            remaining_seconds=execution_control.remaining_seconds if execution_control is not None else None,
            execution_control=execution_control,
        )
        stream_measurements = getattr(response, "_stream_measurements", None)
        if not isinstance(stream_measurements, dict):
            stream_measurements = {}

        streamed_text = getattr(response, "_stream_text", None)
        if isinstance(streamed_text, str) or getattr(response, "_stream_tool_calls", None):
            message = AgentMessage(
                role="agent",
                content=streamed_text,
                tool_calls=(
                    getattr(response, "_stream_tool_calls", None)
                    if isinstance(getattr(response, "_stream_tool_calls", None), list)
                    else None
                ),
            )
        else:
            if not response.candidates:
                raise ValueError("Gemini returned no response candidates.")
            candidate_content = response.candidates[0].content
            if candidate_content is None:
                raise ValueError("Gemini returned empty candidate content.")
            message = _content_to_agent_message(candidate_content)
        prior_usage: TokenUsage | None = None
        prior_provider_tool_events: list[ProviderToolEvent] = []
        if (
            output_schema is None
            and isinstance(getattr(response, "_stream_tool_calls", None), list)
            and not (message.content or "").strip()
            and not message.tool_calls
            and _gemini_finish_reason(response) == "STOP"
        ):
            if execution_control is not None:
                execution_control.before_retry(retry_count + 1)
                execution_control.before_provider_attempt()
            _LOGGER.warning(
                "Gemini stream ended without visible text or tool calls; "
                "retrying once without streaming: finish_reason=STOP"
            )
            prior_usage = _parse_gemini_usage(response)
            prior_provider_tool_events = _parse_grounding(response)[1]
            response = self.client.models.generate_content(
                model=profile.api_model,
                contents=contents,
                config=_request_config(),
            )
            retry_count += 1
            if not response.candidates:
                raise ValueError("Gemini returned no response candidates.")
            candidate_content = response.candidates[0].content
            if candidate_content is None:
                raise ValueError("Gemini returned empty candidate content.")
            message = _content_to_agent_message(candidate_content)
            if stream_observer is not None and message.content:
                stream_observer(ProviderStreamEvent(kind="text", text=message.content))
        provider_ms = round((time.perf_counter() - started) * 1000, 2)
        resolved_model = (
            getattr(response, "model_version", None)
            or getattr(response, "model", None)
            or profile.api_model
        )
        if not isinstance(resolved_model, str):
            resolved_model = profile.api_model

        citations, provider_tool_events, grounding, grounded_content = _parse_grounding(
            response, message.content
        )
        provider_tool_events = prior_provider_tool_events + provider_tool_events
        if grounded_content != message.content:
            message = message.model_copy(update={"content": grounded_content})
        if not (message.content or "").strip() and not message.tool_calls:
            _LOGGER.warning(
                "Gemini returned no visible text or tool calls: finish_reason=%s",
                _gemini_finish_reason(response),
            )
        if provider_tool_events:
            share = round(provider_ms / len(provider_tool_events), 2)
            for event in provider_tool_events:
                event.duration_ms = share
        if stream_observer is not None:
            stream_observer(ProviderStreamEvent(kind="completed"))

        return ProviderTurnResult(
            message=message,
            resolved_model=resolved_model,
            usage=merge_token_usage(prior_usage, _parse_gemini_usage(response)),
            provider_ms=provider_ms,
            citations=citations,
            grounding=grounding,
            provider_tool_events=provider_tool_events,
            retry_count=retry_count,
            output_schema_applied=schema_applied,
            runtime_measurements={"total_duration_ms": provider_ms, **stream_measurements},
        )
