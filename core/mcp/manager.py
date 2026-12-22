"""Lifecycle manager for external MCP client connections."""

from __future__ import annotations

import asyncio
import concurrent.futures
import copy
import logging
import os
import re
import threading
from dataclasses import dataclass, field
from typing import Any

from fastmcp import Client
from fastmcp.client.auth import OAuth
from fastmcp.client.transports import StdioTransport, StreamableHttpTransport
from key_value.aio.stores.keyring import KeyringStore

from core.agent.capabilities import (
    CapabilityDescriptor,
    CapabilityError,
    CapabilityErrorCategory,
    namespaced_capability_name,
    register_capability,
    unregister_capability,
)
from core.mcp.models import (
    McpRuntimeConfig,
    McpServerConfig,
    McpServerStatus,
    McpServerStatusValue,
    McpStatusResponse,
    empty_mcp_status,
)
from core.project_scope import current_access

_LOGGER = logging.getLogger(__name__)

_LOCAL_NAME_SANITIZE = re.compile(r"[^a-z0-9_]+")
_OAUTH_KEYRING_SERVICE = "APEX MCP OAuth"
_RETRY_DELAYS_SECONDS: tuple[float, ...] = (2.0, 5.0, 15.0, 30.0, 60.0)
_STDIO_RUNTIME_ENVIRONMENT: tuple[str, ...] = (
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "TMP",
    "TEMP",
    "TMPDIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
)
_SENSITIVE_EXCEPTION_VALUE = re.compile(
    r"(?i)(\b(?:authorization|token|access_token|api[_-]?key|password|secret)\b\s*(?:=|:)\s*)([^\s,;&]+)"
)
_SENSITIVE_QUERY_VALUE = re.compile(
    r"(?i)([?&](?:token|access_token|api[_-]?key|key|password|secret)=)([^&#\s]+)"
)
_BEARER_VALUE = re.compile(r"(?i)(\bbearer\s+)([^\s,;&]+)")
_STATUS_PRIORITY: tuple[McpServerStatusValue, ...] = (
    "authentication-required",
    "degraded",
    "configured",
    "connected",
    "disabled",
)


@dataclass
class _ServerRuntime:
    config: McpServerConfig
    generation: int = 0
    status: McpServerStatusValue = "disabled"
    reason: str = "MCP server is disabled."
    client: Client[Any] | None = None
    registered_names: list[str] = field(default_factory=list)
    remote_tool_names: dict[str, str] = field(default_factory=dict)
    retry_attempt: int = 0


class MCPClientManager:
    """Own FastMCP client sessions, discovery, and sync invoke bridging."""

    def __init__(self, config: McpRuntimeConfig) -> None:
        self._config = config
        self._loop: asyncio.AbstractEventLoop | None = None
        self._servers: dict[str, _ServerRuntime] = {}
        self._discovery_tasks: dict[str, asyncio.Task[None]] = {}
        self._recovery_tasks: dict[str, asyncio.Task[None]] = {}
        self._lock = threading.RLock()
        self._reconfigure_lock = asyncio.Lock()
        self._started = False
        self._shutting_down = False

        for server_id, server_config in config.servers.items():
            initial_status: McpServerStatusValue = (
                "disabled" if not server_config.enabled else "configured"
            )
            reason = (
                "MCP server is disabled."
                if not server_config.enabled
                else "MCP server is configured and awaiting connection."
            )
            self._servers[server_id] = _ServerRuntime(
                config=server_config,
                status=initial_status,
                reason=reason,
            )

    @property
    def enabled(self) -> bool:
        return self._config.enabled

    async def start(self) -> None:
        """Schedule non-blocking discovery tasks on the application event loop."""
        if self._started:
            return
        self._started = True
        self._loop = asyncio.get_running_loop()

        if self._config.enabled:
            for server_id, runtime in self._servers.items():
                if runtime.config.enabled:
                    self._schedule_discovery(server_id)

    async def reconfigure(self, config: McpRuntimeConfig) -> None:
        """Apply a persisted MCP configuration without restarting APEX."""
        async with self._reconfigure_lock:
            if self._shutting_down:
                return
            if not self._started:
                self._config = config
                return

            previous = self._config
            previous_effective = {
                server_id: previous.enabled and runtime.config.enabled
                for server_id, runtime in self._servers.items()
            }
            next_effective = {
                server_id: config.enabled and server_config.enabled
                for server_id, server_config in config.servers.items()
            }
            changed = {
                server_id
                for server_id in set(self._servers) | set(config.servers)
                if (
                    server_id not in self._servers
                    or server_id not in config.servers
                    or self._servers[server_id].config
                    != config.servers[server_id]
                    or previous_effective.get(server_id, False)
                    != next_effective.get(server_id, False)
                )
            }

            for server_id in changed:
                await self._cancel_discovery(server_id)
                await self._cancel_recovery(server_id)
                await self._teardown_server(server_id)

            with self._lock:
                self._config = config
                for server_id in set(self._servers) - set(config.servers):
                    del self._servers[server_id]
                for server_id, server_config in config.servers.items():
                    if server_id in changed:
                        prior_generation = (
                            self._servers[server_id].generation
                            if server_id in self._servers
                            else 0
                        )
                        self._servers[server_id] = _ServerRuntime(
                            config=server_config,
                            generation=prior_generation + 1,
                            status=(
                                "configured"
                                if config.enabled and server_config.enabled
                                else "disabled"
                            ),
                            reason=(
                                "MCP server is configured and awaiting connection."
                                if config.enabled and server_config.enabled
                                else "MCP server is disabled."
                            ),
                        )

            if config.enabled:
                for server_id in changed:
                    runtime = self._servers.get(server_id)
                    if runtime is not None and runtime.config.enabled:
                        self._schedule_discovery(server_id)

    async def shutdown(self) -> None:
        """Cancel discovery, close transports, and unregister MCP capabilities."""
        self._shutting_down = True
        tasks = list(self._discovery_tasks.values()) + list(
            self._recovery_tasks.values()
        )
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._discovery_tasks.clear()
        self._recovery_tasks.clear()

        with self._lock:
            server_ids = list(self._servers.keys())

        for server_id in server_ids:
            await self._teardown_server(server_id)

        self._started = False
        self._loop = None

    def status_snapshot(self) -> McpStatusResponse:
        """Return a sanitized status payload with no secrets or exception text."""
        if not self._config.enabled:
            return empty_mcp_status()

        with self._lock:
            servers = [
                McpServerStatus(
                    id=server_id,
                    enabled=runtime.config.enabled,
                    transport=runtime.config.transport,
                    status=runtime.status,
                    reason=runtime.reason,
                    registered_tools=list(runtime.registered_names),
                )
                for server_id, runtime in self._servers.items()
            ]

        if not servers:
            return McpStatusResponse(
                enabled=True,
                status="configured",
                reason="MCP client runtime is enabled with no configured servers.",
                servers=[],
            )

        enabled_servers = [server for server in servers if server.enabled]
        if not enabled_servers:
            return McpStatusResponse(
                enabled=True,
                status="disabled",
                reason="All configured MCP servers are disabled.",
                servers=servers,
            )

        aggregate = _aggregate_status([server.status for server in enabled_servers])
        reason = _aggregate_reason(aggregate, enabled_servers)
        return McpStatusResponse(
            enabled=True,
            status=aggregate,
            reason=reason,
            servers=servers,
        )

    def invoke_tool_sync(
        self,
        server_id: str,
        capability_name: str,
        arguments: dict[str, Any],
        timeout_seconds: float,
    ) -> Any:
        """Bridge a synchronous capability call onto the application event loop."""
        loop = self._loop
        if loop is None or not self._started or self._shutting_down:
            raise CapabilityError(
                CapabilityErrorCategory.UNAVAILABLE,
                f"MCP capability '{capability_name}' is unavailable.",
            )

        with self._lock:
            runtime = self._servers.get(server_id)
            if runtime is None or runtime.client is None or runtime.status != "connected":
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    f"MCP capability '{capability_name}' is unavailable.",
                )
            remote_name = runtime.remote_tool_names.get(capability_name)
            if remote_name is None:
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    f"MCP capability '{capability_name}' is unavailable.",
                )
            client = runtime.client
            if runtime.config.tool_risks.get(remote_name) != "read":
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    "Agent tools must be read-only.",
                )

        coro = self._call_tool(
            server_id, client, remote_name, arguments, timeout_seconds
        )
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        try:
            result = future.result(timeout=timeout_seconds + 1.0)
            if not self._is_active_client(server_id, client):
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    "MCP capability is unavailable.",
                )
            return result
        except concurrent.futures.TimeoutError as exc:
            future.cancel()
            raise CapabilityError(
                CapabilityErrorCategory.TIMEOUT,
                "Capability invocation timed out.",
            ) from exc
        except CapabilityError as exc:
            if not self._is_active_client(server_id, client):
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    "MCP capability is unavailable.",
                ) from exc
            raise
        except Exception as exc:
            if not self._is_active_client(server_id, client):
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    "MCP capability is unavailable.",
                ) from exc
            mapped = _map_exception(exc)
            raise mapped from exc

    def _is_active_client(self, server_id: str, client: Client[Any]) -> bool:
        with self._lock:
            runtime = self._servers.get(server_id)
            return (
                self._config.enabled
                and runtime is not None
                and runtime.config.enabled
                and runtime.status == "connected"
                and runtime.client is client
            )

    def _schedule_discovery(self, server_id: str) -> None:
        with self._lock:
            runtime = self._servers.get(server_id)
            if runtime is None or not self._is_effectively_enabled(runtime):
                return
            existing = self._discovery_tasks.get(server_id)
            if existing is not None and not existing.done():
                return
            generation = runtime.generation
            runtime.status = "configured"
            runtime.reason = "MCP server is configured and awaiting connection."
        task = asyncio.create_task(
            self._connect_and_discover(server_id, generation),
            name=f"mcp-discover-{server_id}",
        )
        self._discovery_tasks[server_id] = task
        task.add_done_callback(
            lambda completed, sid=server_id: self._discard_discovery_task(
                sid, completed
            )
        )

    async def _cancel_discovery(self, server_id: str) -> None:
        task = self._discovery_tasks.pop(server_id, None)
        if task is None:
            return
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    def _schedule_recovery(self, server_id: str, generation: int) -> None:
        with self._lock:
            runtime = self._servers.get(server_id)
            if (
                runtime is None
                or not self._is_effectively_enabled(runtime)
                or runtime.generation != generation
            ):
                return
            existing = self._recovery_tasks.get(server_id)
            if existing is not None and not existing.done():
                return
            delay = _RETRY_DELAYS_SECONDS[
                min(runtime.retry_attempt, len(_RETRY_DELAYS_SECONDS) - 1)
            ]
            runtime.retry_attempt += 1

        task = asyncio.create_task(
            self._recover_after_delay(server_id, generation, delay),
            name=f"mcp-recover-{server_id}",
        )
        self._recovery_tasks[server_id] = task
        task.add_done_callback(
            lambda completed, sid=server_id: self._discard_recovery_task(sid, completed)
        )

    async def _recover_after_delay(
        self, server_id: str, generation: int, delay: float
    ) -> None:
        await asyncio.sleep(delay)
        if self._is_current(server_id, generation):
            self._schedule_discovery(server_id)

    async def _cancel_recovery(self, server_id: str) -> None:
        task = self._recovery_tasks.pop(server_id, None)
        if task is None:
            return
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    def _discard_discovery_task(
        self, server_id: str, task: asyncio.Task[None]
    ) -> None:
        if self._discovery_tasks.get(server_id) is task:
            self._discovery_tasks.pop(server_id, None)

    def _discard_recovery_task(
        self, server_id: str, task: asyncio.Task[None]
    ) -> None:
        if self._recovery_tasks.get(server_id) is task:
            self._recovery_tasks.pop(server_id, None)

    async def _wait_for_discovery(self) -> None:
        """Wait for the currently scheduled discovery tasks (test helper)."""
        tasks = list(self._discovery_tasks.values())
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _wait_for_recovery(self) -> None:
        """Wait for one recovery cycle and its replacement discovery (test helper)."""
        tasks = list(self._recovery_tasks.values())
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await self._wait_for_discovery()

    def _is_current(self, server_id: str, generation: int) -> bool:
        with self._lock:
            runtime = self._servers.get(server_id)
            return (
                not self._shutting_down
                and runtime is not None
                and self._is_effectively_enabled(runtime)
                and runtime.generation == generation
            )

    def _is_effectively_enabled(self, runtime: _ServerRuntime) -> bool:
        return self._config.enabled and runtime.config.enabled

    async def _connect_and_discover(
        self, server_id: str, generation: int | None = None
    ) -> None:
        if self._shutting_down:
            return

        with self._lock:
            runtime = self._servers.get(server_id)
            if runtime is None:
                return
            if generation is None:
                generation = runtime.generation
            config = runtime.config

        auth_token, headers, auth_error = _resolve_auth(config)
        if auth_error is not None:
            self._set_status(
                server_id,
                "authentication-required",
                auth_error,
            )
            return

        try:
            client = _build_client(config, auth_token=auth_token, headers=headers)
        except Exception as exc:
            _LOGGER.warning(
                "Failed to configure MCP server %s; marking degraded: %s",
                server_id,
                _safe_exception_detail(exc),
            )
            self._set_status(
                server_id,
                "degraded",
                "MCP server configuration is invalid.",
            )
            return

        try:
            await asyncio.wait_for(
                client.__aenter__(),
                timeout=config.connect_timeout_seconds,
            )
        except asyncio.TimeoutError:
            _LOGGER.warning("Timed out connecting to MCP server %s.", server_id)
            self._set_status(
                server_id,
                "degraded",
                "MCP server connection timed out.",
            )
            await _safe_close(client)
            self._schedule_recovery(server_id, generation)
            return
        except asyncio.CancelledError:
            await _safe_close(client)
            raise
        except Exception as exc:
            category = _classify_connect_error(exc)
            if category == CapabilityErrorCategory.AUTHENTICATION:
                self._set_status(
                    server_id,
                    "authentication-required",
                    "MCP server authentication failed.",
                )
            else:
                _LOGGER.warning(
                    "MCP server %s is offline or unreachable: %s",
                    server_id,
                    _safe_exception_detail(exc),
                )
                self._set_status(
                    server_id,
                    "degraded",
                    "MCP server is offline or unreachable.",
                )
            await _safe_close(client)
            if category != CapabilityErrorCategory.AUTHENTICATION:
                self._schedule_recovery(server_id, generation)
            return

        if not self._is_current(server_id, generation):
            await _safe_close(client)
            return

        try:
            tools = await asyncio.wait_for(
                client.list_tools(),
                timeout=config.timeout_seconds,
            )
        except asyncio.TimeoutError:
            self._set_status(
                server_id,
                "degraded",
                "MCP tool discovery timed out.",
            )
            await _safe_close(client)
            self._schedule_recovery(server_id, generation)
            return
        except asyncio.CancelledError:
            await _safe_close(client)
            raise
        except Exception as exc:
            category = _classify_connect_error(exc)
            if category == CapabilityErrorCategory.AUTHENTICATION:
                self._set_status(
                    server_id,
                    "authentication-required",
                    "MCP server authentication failed.",
                )
            else:
                _LOGGER.warning(
                    "MCP tool discovery failed for server %s: %s",
                    server_id,
                    _safe_exception_detail(exc),
                )
                self._set_status(
                    server_id,
                    "degraded",
                    "MCP tool discovery failed.",
                )
            await _safe_close(client)
            if category != CapabilityErrorCategory.AUTHENTICATION:
                self._schedule_recovery(server_id, generation)
            return

        if not self._is_current(server_id, generation):
            await _safe_close(client)
            return

        allowlist = set(config.tool_allowlist)
        registered: list[str] = []
        remote_map: dict[str, str] = {}

        for tool in tools:
            remote_name = getattr(tool, "name", None)
            if not isinstance(remote_name, str) or not remote_name:
                continue
            if remote_name not in allowlist:
                continue
            risk = config.tool_risks.get(remote_name)
            if risk is None:
                _LOGGER.warning(
                    "Skipping allowlisted MCP tool %r on server %s; "
                    "an explicit tool_risks classification is required.",
                    remote_name,
                    server_id,
                )
                continue

            local_name = _normalize_local_tool_name(remote_name)
            try:
                capability_name = namespaced_capability_name(server_id, local_name)
            except ValueError:
                _LOGGER.warning(
                    "Skipping MCP tool %r on server %s; invalid capability name.",
                    remote_name,
                    server_id,
                )
                continue

            input_schema = copy.deepcopy(getattr(tool, "inputSchema", None))
            if not isinstance(input_schema, dict):
                input_schema = {"type": "object", "properties": {}}
            elif input_schema.get("type") != "object":
                input_schema = {
                    "type": "object",
                    "properties": input_schema.get("properties") or {},
                }
            input_schema = _apply_argument_maximums(
                input_schema,
                config.tool_argument_maximums.get(remote_name, {}),
            )

            description = getattr(tool, "description", None)
            if not isinstance(description, str) or not description.strip():
                description = f"MCP tool {remote_name} from server {server_id}."

            title = remote_name.replace("_", " ").strip().title() or capability_name

            handler = _make_sync_handler(self, server_id, capability_name)
            descriptor = CapabilityDescriptor(
                name=capability_name,
                title=title,
                description=description.strip(),
                input_schema=input_schema,
                origin="mcp",
                risk=risk,
                expose_to_agent=True,
                expose_to_mcp_server=False,
                expose_to_client_display=config.expose_to_client_display,
                timeout_seconds=config.timeout_seconds,
                max_output_chars=config.max_output_chars,
            )
            try:
                register_capability(descriptor, handler)
            except ValueError:
                _LOGGER.warning(
                    "Skipping duplicate or invalid MCP capability %s.",
                    capability_name,
                )
                continue

            registered.append(capability_name)
            remote_map[capability_name] = remote_name

        with self._lock:
            runtime = self._servers.get(server_id)
            if (
                runtime is None
                or runtime.generation != generation
                or not self._config.enabled
                or not runtime.config.enabled
            ):
                runtime = None
            if runtime is None:
                stale = True
            else:
                stale = False
                runtime.client = client
                runtime.registered_names = registered
                runtime.remote_tool_names = remote_map
                runtime.retry_attempt = 0
                runtime.status = "connected"
                if not allowlist:
                    runtime.reason = (
                        "MCP server connected; tool allowlist is empty so no tools "
                        "were registered."
                    )
                elif not registered:
                    runtime.reason = (
                        "MCP server connected; no allowlisted tools with explicit risk "
                        "classifications were registered."
                    )
                else:
                    runtime.reason = (
                        f"MCP server connected with {len(registered)} registered tool(s)."
                    )
        if stale:
            for name in registered:
                unregister_capability(name)
            await _safe_close(client)

    async def _teardown_server(self, server_id: str) -> None:
        with self._lock:
            runtime = self._servers.get(server_id)
            if runtime is None:
                return
            client = runtime.client
            registered = list(runtime.registered_names)
            runtime.client = None
            runtime.registered_names = []
            runtime.remote_tool_names = {}
            if runtime.config.enabled:
                runtime.status = "configured"
                runtime.reason = "MCP server connection is closed."
            else:
                runtime.status = "disabled"
                runtime.reason = "MCP server is disabled."

        for name in registered:
            unregister_capability(name)

        if client is not None:
            await _safe_close(client)

    async def _call_tool(
        self,
        server_id: str,
        client: Client[Any],
        remote_name: str,
        arguments: dict[str, Any],
        timeout_seconds: float,
    ) -> Any:
        access = current_access()
        if access is not None:
            try:
                allowed = await asyncio.to_thread(access.search_allowed)
            except PermissionError:
                allowed = False
            if not allowed or not self._is_active_client(server_id, client):
                raise CapabilityError(
                    CapabilityErrorCategory.UNAVAILABLE,
                    "Project search is unavailable.",
                )
        try:
            result = await asyncio.wait_for(
                client.call_tool(remote_name, arguments or {}, raise_on_error=False),
                timeout=timeout_seconds,
            )
        except asyncio.TimeoutError as exc:
            await self._degrade_active_client(
                server_id,
                client,
                "MCP capability invocation timed out.",
            )
            raise CapabilityError(
                CapabilityErrorCategory.TIMEOUT,
                "Capability invocation timed out.",
            ) from exc
        except Exception as exc:
            mapped = _map_exception(exc)
            if mapped.category in (
                CapabilityErrorCategory.TIMEOUT,
                CapabilityErrorCategory.UNAVAILABLE,
            ):
                await self._degrade_active_client(
                    server_id,
                    client,
                    "MCP capability transport is unavailable.",
                )
            raise mapped from exc

        if getattr(result, "is_error", False):
            raise CapabilityError(
                CapabilityErrorCategory.UPSTREAM_FAILURE,
                "Tool execution failed.",
            )

        return _serialize_tool_result(result)

    async def _degrade_active_client(
        self,
        server_id: str,
        client: Client[Any],
        reason: str,
    ) -> None:
        """Retire one failed active client before scheduling its replacement."""
        with self._lock:
            runtime = self._servers.get(server_id)
            if (
                runtime is None
                or runtime.client is not client
                or runtime.status != "connected"
                or not self._is_effectively_enabled(runtime)
            ):
                return
            registered = list(runtime.registered_names)
            runtime.generation += 1
            generation = runtime.generation
            runtime.client = None
            runtime.registered_names = []
            runtime.remote_tool_names = {}
            runtime.status = "degraded"
            runtime.reason = reason

        for name in registered:
            unregister_capability(name)
        await _safe_close(client)
        self._schedule_recovery(server_id, generation)

    def _set_status(
        self,
        server_id: str,
        status: McpServerStatusValue,
        reason: str,
    ) -> None:
        with self._lock:
            runtime = self._servers.get(server_id)
            if runtime is None:
                return
            runtime.status = status
            runtime.reason = reason


def _make_sync_handler(
    manager: MCPClientManager,
    server_id: str,
    capability_name: str,
):
    def _handler(**kwargs: Any) -> Any:
        with manager._lock:
            runtime = manager._servers.get(server_id)
            timeout = (
                runtime.config.timeout_seconds
                if runtime is not None
                else 30.0
            )
        return manager.invoke_tool_sync(
            server_id,
            capability_name,
            dict(kwargs),
            timeout,
        )

    return _handler


def _build_client(
    config: McpServerConfig,
    *,
    auth_token: str | None,
    headers: dict[str, str],
) -> Client[Any]:
    if config.transport == "http":
        if not config.url:
            raise ValueError("HTTP MCP servers require a url.")
        if config.oauth and auth_token is not None:
            raise ValueError("OAuth and bearer authentication cannot both be enabled.")
        auth: OAuth | str | None = auth_token
        if config.oauth:
            auth = OAuth(
                mcp_url=config.url,
                client_name="APEX",
                token_storage=KeyringStore(service_name=_OAUTH_KEYRING_SERVICE),
                callback_timeout=config.connect_timeout_seconds,
            )
        transport = StreamableHttpTransport(
            url=config.url,
            headers=headers or None,
            auth=auth,
        )
        return Client(transport, timeout=config.timeout_seconds)

    if config.oauth:
        raise ValueError("OAuth is supported only for HTTP MCP servers.")
    if not config.command:
        raise ValueError("stdio MCP servers require a command.")
    env = _build_stdio_environment(config, auth_token)
    transport = StdioTransport(
        command=config.command,
        args=list(config.args),
        env=env,
        cwd=config.cwd,
    )
    return Client(transport, timeout=config.timeout_seconds)


def _build_stdio_environment(
    config: McpServerConfig, auth_token: str | None
) -> dict[str, str] | None:
    """Pass only execution and network settings required by a stdio child process."""
    if not config.auth_env or auth_token is None:
        return None
    env: dict[str, str] = {}
    seen: set[str] = set()
    for name in _STDIO_RUNTIME_ENVIRONMENT:
        canonical_name = name.casefold()
        if canonical_name in seen:
            continue
        value = os.environ.get(name)
        if value:
            env[name] = value
            seen.add(canonical_name)
    env[config.auth_env] = auth_token
    return env


def _apply_argument_maximums(
    input_schema: dict[str, Any],
    maximums: dict[str, int],
) -> dict[str, Any]:
    """Narrow numeric MCP arguments without widening the remote schema."""
    properties = input_schema.get("properties")
    if not isinstance(properties, dict):
        return input_schema

    for argument_name, configured_maximum in maximums.items():
        property_schema = properties.get(argument_name)
        if not isinstance(property_schema, dict):
            continue
        if property_schema.get("type") not in ("integer", "number"):
            continue
        remote_maximum = property_schema.get("maximum")
        if isinstance(remote_maximum, (int, float)) and not isinstance(
            remote_maximum, bool
        ):
            property_schema["maximum"] = min(remote_maximum, configured_maximum)
        else:
            property_schema["maximum"] = configured_maximum

    return input_schema


def _resolve_auth(
    config: McpServerConfig,
) -> tuple[str | None, dict[str, str], str | None]:
    auth_token: str | None = None
    if config.auth_env:
        value = os.environ.get(config.auth_env, "").strip()
        if not value:
            return (
                None,
                {},
                f"Environment variable '{config.auth_env}' is required for authentication.",
            )
        auth_token = value

    headers: dict[str, str] = {}
    for header_name, env_name in config.header_env.items():
        value = os.environ.get(env_name, "").strip()
        if not value:
            return (
                None,
                {},
                f"Environment variable '{env_name}' is required for authentication.",
            )
        headers[header_name] = value

    return auth_token, headers, None


def _normalize_local_tool_name(remote_name: str) -> str:
    lowered = remote_name.strip().lower().replace("-", "_").replace(".", "_")
    cleaned = _LOCAL_NAME_SANITIZE.sub("_", lowered)
    cleaned = re.sub(r"_+", "_", cleaned).strip("_")
    if not cleaned:
        return "tool"
    if not cleaned[0].isalpha():
        cleaned = f"tool_{cleaned}"
    return cleaned


def _serialize_tool_result(result: Any) -> Any:
    structured = getattr(result, "structured_content", None)
    if structured is not None:
        return structured
    data = getattr(result, "data", None)
    if data is not None:
        return data
    content = getattr(result, "content", None)
    if isinstance(content, list):
        texts: list[str] = []
        for item in content:
            text = getattr(item, "text", None)
            if isinstance(text, str):
                texts.append(text)
        if texts:
            return {"text": "\n".join(texts)} if len(texts) > 1 else {"text": texts[0]}
    return {"result": str(result)}


def _map_exception(exc: Exception) -> CapabilityError:
    message = str(exc).lower()
    if isinstance(exc, CapabilityError):
        return exc
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return CapabilityError(
            CapabilityErrorCategory.TIMEOUT,
            "Capability invocation timed out.",
        )
    if any(token in message for token in ("401", "403", "unauthorized", "auth")):
        return CapabilityError(
            CapabilityErrorCategory.AUTHENTICATION,
            "MCP authentication failed.",
        )
    if any(token in message for token in ("connect", "unreachable", "refused", "offline")):
        return CapabilityError(
            CapabilityErrorCategory.UNAVAILABLE,
            "MCP capability is unavailable.",
        )
    return CapabilityError(
        CapabilityErrorCategory.UPSTREAM_FAILURE,
        "Tool execution failed.",
    )


def _classify_connect_error(exc: Exception) -> CapabilityErrorCategory:
    return _map_exception(exc).category


def _safe_exception_detail(exc: Exception) -> str:
    """Retain useful private diagnostics without emitting credential values."""
    message = str(exc).strip()
    if not message:
        return type(exc).__name__
    message = _BEARER_VALUE.sub(r"\1<redacted>", message)
    message = _SENSITIVE_EXCEPTION_VALUE.sub(r"\1<redacted>", message)
    message = _SENSITIVE_QUERY_VALUE.sub(r"\1<redacted>", message)
    return f"{type(exc).__name__}: {message[:300]}"


def _aggregate_status(
    statuses: list[McpServerStatusValue],
) -> McpServerStatusValue:
    for candidate in _STATUS_PRIORITY:
        if candidate in statuses:
            return candidate
    return "disabled"


def _aggregate_reason(
    status: McpServerStatusValue,
    servers: list[McpServerStatus],
) -> str:
    matching = [server for server in servers if server.status == status]
    if matching:
        return matching[0].reason
    return "MCP client runtime status is unknown."


async def _safe_close(client: Client[Any]) -> None:
    try:
        await asyncio.wait_for(client.__aexit__(None, None, None), timeout=5.0)
    except Exception:
        _LOGGER.debug("MCP client transport close did not complete cleanly.")
    try:
        await asyncio.wait_for(client.close(), timeout=5.0)
    except Exception:
        _LOGGER.debug("MCP client disposal did not complete cleanly.")
