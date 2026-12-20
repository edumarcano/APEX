"""Provider-neutral capability registry for APEX Agents and future MCP surfaces."""

from __future__ import annotations

import asyncio
import concurrent.futures
import contextvars
import inspect
import json
import logging
import re
import threading
from collections.abc import Awaitable, Callable, Mapping
from enum import Enum
from typing import Any, Literal

from jsonschema import Draft202012Validator, SchemaError, ValidationError
from pydantic import BaseModel, Field

_LOGGER = logging.getLogger(__name__)

CapabilityRisk = Literal["read", "write", "destructive"]
CapabilityOrigin = Literal["native", "mcp"]

CapabilityHandler = Callable[..., Any] | Callable[..., Awaitable[Any]]

_DEFAULT_TIMEOUT_SECONDS = 30.0
_DEFAULT_MAX_OUTPUT_CHARS = 50_000
_SYNC_HANDLER_MAX_WORKERS = 4
_PROVIDER_NAMESPACE_PATTERN = re.compile(r"^[a-z][a-z0-9]*$")
_LOCAL_NAME_PATTERN = re.compile(r"^[a-z][a-z0-9_]*$")


class CapabilityErrorCategory(str, Enum):
    UNAVAILABLE = "unavailable"
    AUTHENTICATION = "authentication"
    TIMEOUT = "timeout"
    INVALID_INPUT = "invalid-input"
    UPSTREAM_FAILURE = "upstream-failure"


class CapabilityError(Exception):
    """Normalized capability invocation failure."""

    def __init__(self, category: CapabilityErrorCategory, message: str) -> None:
        self.category = category
        self.message = message
        super().__init__(message)

    def as_output(self) -> dict[str, str]:
        return {
            "error": self.message,
            "error_category": self.category.value,
        }


class CapabilityDescriptor(BaseModel):
    name: str = Field(description="Stable capability name used by models and callers.")
    title: str = Field(description="Human-readable capability title.")
    description: str = Field(description="Model-facing capability description.")
    input_schema: dict[str, Any] = Field(
        description="JSON Schema object describing accepted arguments."
    )
    origin: CapabilityOrigin = Field(description="Whether the capability is native or MCP.")
    risk: CapabilityRisk = Field(
        description="Read, write, or destructive risk classification."
    )
    expose_to_agent: bool = Field(
        description="Whether an APEX Agent may discover and invoke this capability."
    )
    expose_to_mcp_server: bool = Field(
        description="Whether the APEX MCP server may export this capability."
    )
    expose_to_client_display: bool = Field(
        description="Whether structured output may be returned in tool_outputs."
    )
    timeout_seconds: float = Field(
        default=_DEFAULT_TIMEOUT_SECONDS,
        gt=0,
        description="Wall-clock invocation timeout in seconds.",
    )
    max_output_chars: int = Field(
        default=_DEFAULT_MAX_OUTPUT_CHARS,
        gt=0,
        description="Maximum serialized output size returned to callers.",
    )


class _CapabilityEntry(BaseModel):
    model_config = {"arbitrary_types_allowed": True}

    descriptor: CapabilityDescriptor
    handler: CapabilityHandler
    validator: Draft202012Validator


_SYNC_HANDLER_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=_SYNC_HANDLER_MAX_WORKERS,
    thread_name_prefix="apex-capability",
)


def namespaced_capability_name(provider: str, local_name: str) -> str:
    """Build a collision-safe imported capability name such as ``github_list_issues``."""
    provider_key = provider.strip().lower()
    local_key = local_name.strip().lower()
    if not _PROVIDER_NAMESPACE_PATTERN.fullmatch(provider_key):
        raise ValueError(
            f"Invalid capability provider namespace {provider!r}; "
            "expected a lowercase alphanumeric token."
        )
    if not _LOCAL_NAME_PATTERN.fullmatch(local_key):
        raise ValueError(
            f"Invalid capability local name {local_name!r}; "
            "expected a lowercase snake_case token."
        )
    return f"{provider_key}_{local_key}"


def _validate_and_coerce_arguments(
    name: str,
    input_schema: Mapping[str, Any],
    arguments: Mapping[str, Any],
) -> dict[str, Any]:
    if not isinstance(arguments, Mapping):
        raise CapabilityError(
            CapabilityErrorCategory.INVALID_INPUT,
            f"Arguments for capability '{name}' must be an object.",
        )

    properties = input_schema.get("properties") or {}
    if not isinstance(properties, Mapping):
        raise CapabilityError(
            CapabilityErrorCategory.INVALID_INPUT,
            f"Capability '{name}' has an invalid input schema.",
        )

    required = input_schema.get("required") or []
    if not isinstance(required, list):
        raise CapabilityError(
            CapabilityErrorCategory.INVALID_INPUT,
            f"Capability '{name}' has an invalid input schema.",
        )

    additional = input_schema.get("additionalProperties", True)
    validated: dict[str, Any] = {}

    for key in arguments:
        if key not in properties and additional is False:
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                f"Unexpected argument '{key}' for capability '{name}'.",
            )

    for param_name, prop_schema in properties.items():
        if not isinstance(prop_schema, Mapping):
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                f"Capability '{name}' has an invalid input schema.",
            )

        if param_name not in arguments:
            if "default" in prop_schema:
                validated[param_name] = prop_schema["default"]
                continue
            if param_name in required:
                raise CapabilityError(
                    CapabilityErrorCategory.INVALID_INPUT,
                    f"Missing required argument '{param_name}' for capability '{name}'.",
                )
            continue

        validated[param_name] = _coerce_property_value(
            name, param_name, prop_schema, arguments[param_name]
        )

    if additional is not False:
        for key, value in arguments.items():
            if key not in validated:
                validated[key] = value

    for param_name in required:
        if param_name not in validated:
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                f"Missing required argument '{param_name}' for capability '{name}'.",
            )

    return validated


def _coerce_property_value(
    capability_name: str,
    param_name: str,
    prop_schema: Mapping[str, Any],
    value: Any,
) -> Any:
    declared_type = prop_schema.get("type")

    if declared_type == "integer":
        try:
            cast_value = int(value)
        except (TypeError, ValueError) as exc:
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                (
                    f"Argument '{param_name}' for capability '{capability_name}' "
                    f"must be an integer; received {value!r}."
                ),
            ) from exc
        minimum = prop_schema.get("minimum")
        maximum = prop_schema.get("maximum")
        if isinstance(minimum, (int, float)):
            cast_value = max(int(minimum), cast_value)
        if isinstance(maximum, (int, float)):
            cast_value = min(int(maximum), cast_value)
        return cast_value

    if declared_type == "number":
        try:
            return float(value)
        except (TypeError, ValueError) as exc:
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                (
                    f"Argument '{param_name}' for capability '{capability_name}' "
                    f"must be a number; received {value!r}."
                ),
            ) from exc

    if declared_type == "string":
        return str(value)

    if declared_type == "boolean":
        if isinstance(value, bool):
            return value
        raise CapabilityError(
            CapabilityErrorCategory.INVALID_INPUT,
            (
                f"Argument '{param_name}' for capability '{capability_name}' "
                f"must be a boolean; received {value!r}."
            ),
        )

    return value


def _bound_output(output: Any, max_output_chars: int) -> Any:
    try:
        serialized = json.dumps(output, default=str)
    except (TypeError, ValueError):
        serialized = str(output)

    if len(serialized) <= max_output_chars:
        return output

    preview_budget = max(0, max_output_chars - 120)
    return {
        "error": "Capability output exceeded size limit.",
        "error_category": CapabilityErrorCategory.UPSTREAM_FAILURE.value,
        "truncated": True,
        "preview": serialized[:preview_budget],
    }


def _run_handler(
    handler: CapabilityHandler,
    arguments: dict[str, Any],
    timeout_seconds: float,
) -> Any:
    if inspect.iscoroutinefunction(handler):

        async def _async_call() -> Any:
            return await asyncio.wait_for(handler(**arguments), timeout=timeout_seconds)

        try:
            asyncio.get_running_loop()
        except RuntimeError:
            try:
                return asyncio.run(_async_call())
            except TimeoutError as exc:
                raise CapabilityError(
                    CapabilityErrorCategory.TIMEOUT,
                    "Capability invocation timed out.",
                ) from exc
            except CapabilityError:
                raise
            except Exception as exc:
                raise CapabilityError(
                    CapabilityErrorCategory.UPSTREAM_FAILURE,
                    "Tool execution failed.",
                ) from exc

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(contextvars.copy_context().run, asyncio.run, _async_call())
            try:
                return future.result(timeout=timeout_seconds + 1.0)
            except concurrent.futures.TimeoutError as exc:
                raise CapabilityError(
                    CapabilityErrorCategory.TIMEOUT,
                    "Capability invocation timed out.",
                ) from exc
            except CapabilityError:
                raise
            except Exception as exc:
                cause = exc.__cause__ or exc
                if isinstance(cause, TimeoutError):
                    raise CapabilityError(
                        CapabilityErrorCategory.TIMEOUT,
                        "Capability invocation timed out.",
                    ) from exc
                if isinstance(cause, CapabilityError):
                    raise cause from exc
                raise CapabilityError(
                    CapabilityErrorCategory.UPSTREAM_FAILURE,
                    "Tool execution failed.",
                ) from exc

    caller_context = contextvars.copy_context()
    future = _SYNC_HANDLER_EXECUTOR.submit(caller_context.run, handler, **arguments)
    try:
        return future.result(timeout=timeout_seconds)
    except concurrent.futures.TimeoutError as exc:
        future.cancel()
        raise CapabilityError(
            CapabilityErrorCategory.TIMEOUT,
            "Capability invocation timed out.",
        ) from exc
    except CapabilityError:
        raise
    except Exception as exc:
        raise CapabilityError(
            CapabilityErrorCategory.UPSTREAM_FAILURE,
            "Tool execution failed.",
        ) from exc


class CapabilityRegistry:
    """In-process registry of native and imported capabilities."""

    def __init__(self) -> None:
        self._entries: dict[str, _CapabilityEntry] = {}
        self._lock = threading.RLock()

    def register(
        self,
        descriptor: CapabilityDescriptor,
        handler: CapabilityHandler,
    ) -> None:
        with self._lock:
            if descriptor.name in self._entries:
                raise ValueError(
                    f"Capability '{descriptor.name}' is already registered."
                )
            self._entries[descriptor.name] = _CapabilityEntry(
                descriptor=descriptor,
                handler=handler,
                validator=Draft202012Validator(descriptor.input_schema),
            )

    def unregister(self, name: str) -> bool:
        """Remove a capability by name. Returns True when an entry was removed."""
        with self._lock:
            return self._entries.pop(name, None) is not None

    def unregister_by_origin(self, origin: CapabilityOrigin) -> list[str]:
        """Remove all capabilities with the given origin. Returns removed names."""
        with self._lock:
            to_remove = [
                name
                for name, entry in self._entries.items()
                if entry.descriptor.origin == origin
            ]
            for name in to_remove:
                del self._entries[name]
            return to_remove

    def get(self, name: str) -> _CapabilityEntry | None:
        with self._lock:
            return self._entries.get(name)

    def get_descriptor(self, name: str) -> CapabilityDescriptor | None:
        with self._lock:
            entry = self._entries.get(name)
            return entry.descriptor if entry is not None else None

    def list_agent_capabilities(self) -> list[CapabilityDescriptor]:
        with self._lock:
            return [
                entry.descriptor
                for entry in self._entries.values()
                if entry.descriptor.expose_to_agent
            ]

    def is_client_display_enabled(self, name: str) -> bool:
        with self._lock:
            entry = self._entries.get(name)
            if entry is None:
                return False
            return entry.descriptor.expose_to_client_display

    def invoke(
        self,
        name: str,
        arguments: Mapping[str, Any] | None = None,
        *,
        timeout_seconds: float | None = None,
    ) -> Any:
        with self._lock:
            entry = self._entries.get(name)
        if entry is None:
            raise CapabilityError(
                CapabilityErrorCategory.UNAVAILABLE,
                f"Capability '{name}' is not registered.",
            )

        validated = self.validate_arguments(name, arguments)
        timeout = entry.descriptor.timeout_seconds
        if timeout_seconds is not None:
            if timeout_seconds <= 0:
                raise CapabilityError(
                    CapabilityErrorCategory.TIMEOUT,
                    "Capability invocation timed out.",
                )
            timeout = min(timeout, timeout_seconds)
        result = _run_handler(
            entry.handler,
            validated,
            timeout,
        )
        return _bound_output(result, entry.descriptor.max_output_chars)

    def invoke_read_only(
        self,
        name: str,
        arguments: Mapping[str, Any] | None = None,
        *,
        timeout_seconds: float | None = None,
    ) -> Any:
        """Invoke one captured, currently exposed read descriptor and handler."""
        with self._lock:
            entry = self._entries.get(name)
            if entry is None:
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    f"Capability '{name}' is not registered.",
                )
            descriptor = entry.descriptor.model_copy(deep=True)
            if (
                descriptor.risk != "read"
                or not descriptor.expose_to_agent
                or not descriptor.expose_to_client_display
            ):
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    "This capability is no longer permitted as a read-only tool.",
                )

        validated = _validate_and_coerce_arguments(
            name,
            descriptor.input_schema,
            arguments or {},
        )
        try:
            entry.validator.validate(validated)
        except ValidationError as exc:
            path = ".".join(str(part) for part in exc.absolute_path)
            location = f" at '{path}'" if path else ""
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                f"Invalid arguments for capability '{name}'{location}.",
            ) from exc
        timeout = descriptor.timeout_seconds
        if timeout_seconds is not None:
            if timeout_seconds <= 0:
                raise CapabilityError(
                    CapabilityErrorCategory.TIMEOUT,
                    "Capability invocation timed out.",
                )
            timeout = min(timeout, timeout_seconds)
        result = _run_handler(entry.handler, validated, timeout)
        return _bound_output(result, descriptor.max_output_chars)

    def validate_arguments(
        self,
        name: str,
        arguments: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Normalize and schema-validate arguments without invoking a handler."""
        with self._lock:
            entry = self._entries.get(name)
        if entry is None:
            raise CapabilityError(
                CapabilityErrorCategory.UNAVAILABLE,
                f"Capability '{name}' is not registered.",
            )
        raw_arguments = arguments or {}
        validated = _validate_and_coerce_arguments(
            name,
            entry.descriptor.input_schema,
            raw_arguments,
        )
        try:
            entry.validator.validate(validated)
        except ValidationError as exc:
            path = ".".join(str(part) for part in exc.absolute_path)
            location = f" at '{path}'" if path else ""
            raise CapabilityError(
                CapabilityErrorCategory.INVALID_INPUT,
                f"Invalid arguments for capability '{name}'{location}.",
            ) from exc
        return validated

    def contains(self, name: str) -> bool:
        with self._lock:
            return name in self._entries

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_REGISTRY = CapabilityRegistry()
_NATIVE_LOAD_LOCK = threading.RLock()
_NATIVE_LOADED = False


def _ensure_native_capabilities_loaded() -> None:
    global _NATIVE_LOADED
    with _NATIVE_LOAD_LOCK:
        if _NATIVE_LOADED:
            return
        # Local import avoids an import cycle with core.agent.tools.
        from core.agent.tools import _register_native_capabilities

        _register_native_capabilities()
        _NATIVE_LOADED = True


def register_capability(
    descriptor: CapabilityDescriptor,
    handler: CapabilityHandler,
) -> None:
    try:
        if descriptor.input_schema.get("type") != "object":
            raise SchemaError("Capability input schema must have an object root.")
        Draft202012Validator.check_schema(descriptor.input_schema)
    except SchemaError as exc:
        raise ValueError(
            f"Invalid input schema for capability '{descriptor.name}'."
        ) from exc
    _REGISTRY.register(descriptor, handler)


def unregister_capability(name: str) -> bool:
    """Remove a registered capability by name. Returns True when removed."""
    return _REGISTRY.unregister(name)


def unregister_capabilities_by_origin(origin: CapabilityOrigin) -> list[str]:
    """Remove all registered capabilities with the given origin."""
    return _REGISTRY.unregister_by_origin(origin)


def get_capability_descriptor(name: str) -> CapabilityDescriptor | None:
    _ensure_native_capabilities_loaded()
    return _REGISTRY.get_descriptor(name)


def list_agent_capabilities() -> list[CapabilityDescriptor]:
    _ensure_native_capabilities_loaded()
    from core.settings import get_settings_store

    from core.agent.tools import PROJECT_TOOL_NAMES
    from core.project_scope import current_access

    access = current_access()
    allow_mcp = access is None or access.search_allowed()
    calendar = get_settings_store().get_snapshot().features.calendar
    return [
        item for item in _REGISTRY.list_agent_capabilities()
        if item.risk == "read"
        and (calendar or item.name != "get_upcoming_calendar_events")
        and (access is not None or item.name not in PROJECT_TOOL_NAMES)
        and (allow_mcp or item.origin != "mcp")
    ]


def is_client_display_enabled(name: str) -> bool:
    _ensure_native_capabilities_loaded()
    return _REGISTRY.is_client_display_enabled(name)


def invoke_capability(
    name: str,
    arguments: Mapping[str, Any] | None = None,
    *,
    timeout_seconds: float | None = None,
) -> Any:
    _ensure_native_capabilities_loaded()
    return _REGISTRY.invoke(name, arguments, timeout_seconds=timeout_seconds)


def invoke_read_only_capability(
    name: str,
    arguments: Mapping[str, Any] | None = None,
    *,
    timeout_seconds: float | None = None,
) -> Any:
    """Atomically verify the live capability remains exposed and read-only."""
    _ensure_native_capabilities_loaded()
    return _REGISTRY.invoke_read_only(
        name,
        arguments,
        timeout_seconds=timeout_seconds,
    )


def validate_capability_arguments(
    name: str,
    arguments: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate one capability call without performing its side effect."""
    _ensure_native_capabilities_loaded()
    return _REGISTRY.validate_arguments(name, arguments)


def clear_capability_registry_for_tests() -> None:
    """Remove all registered capabilities. Test helper only."""
    global _NATIVE_LOADED
    with _NATIVE_LOAD_LOCK:
        _REGISTRY.clear()
        _NATIVE_LOADED = False
