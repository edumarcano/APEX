"""Regression tests for the MCP client runtime lifecycle."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from fastmcp import Client, FastMCP
from fastmcp.client.auth import OAuth
from key_value.aio.stores.keyring import KeyringStore

from core.agent.capabilities import (
    CapabilityError,
    CapabilityErrorCategory,
    clear_capability_registry_for_tests,
    get_capability_descriptor,
    invoke_capability,
    list_agent_capabilities,
    unregister_capability,
    unregister_capabilities_by_origin,
)
from core.agent.tools import PROJECT_TOOL_NAMES, register_native_capabilities
from core.config import CONFIG_PATH
from core.mcp import empty_mcp_status, set_mcp_manager
from core.mcp.config import load_mcp_config
from core.mcp.manager import (
    MCPClientManager,
    _build_client,
    _build_stdio_environment,
    _safe_exception_detail,
)
from core.mcp.models import McpRuntimeConfig, McpServerConfig
from core.project_scope import ProjectScope, admit_project, bind_project
from tests.support import LOOPBACK_API_BASE_URL

_SLOW_TOOL_STARTED = threading.Event()


class _UnavailableClient:
    def __init__(self) -> None:
        self.closed = False

    async def call_tool(self, *args, **kwargs):
        raise ConnectionError("connection refused")

    async def __aexit__(self, *args) -> None:
        self.closed = True

    async def close(self) -> None:
        self.closed = True


class _ConnectFailingClient:
    async def __aenter__(self) -> None:
        raise OSError("connection refused")

    async def __aexit__(self, *args) -> None:
        return None

    async def close(self) -> None:
        return None


def _build_demo_server() -> FastMCP:
    server = FastMCP("demo")

    @server.tool
    def echo(msg: str = "hi") -> str:
        """Echo a message back."""
        return msg

    @server.tool
    def secret_tool() -> str:
        """Should remain filtered by allowlist."""
        return "secret"

    @server.tool
    def bounded_search(count: int = 10) -> dict[str, int]:
        """Return the admitted result count."""
        return {"count": count}

    @server.tool
    async def slow_tool() -> str:
        """Wait long enough for live disable coverage."""
        _SLOW_TOOL_STARTED.set()
        await asyncio.sleep(0.25)
        return "late result"

    return server


class CapabilityUnregisterTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_capability_registry_for_tests()
        register_native_capabilities()

    def tearDown(self) -> None:
        clear_capability_registry_for_tests()

    def test_unregister_capability_removes_entry(self) -> None:
        from core.agent.capabilities import CapabilityDescriptor, register_capability

        register_capability(
            CapabilityDescriptor(
                name="temp_native_probe",
                title="Temp",
                description="Temp",
                input_schema={"type": "object", "properties": {}},
                origin="native",
                risk="read",
                expose_to_agent=False,
                expose_to_mcp_server=False,
                expose_to_client_display=False,
            ),
            lambda: {"ok": True},
        )
        self.assertIsNotNone(get_capability_descriptor("temp_native_probe"))
        self.assertTrue(unregister_capability("temp_native_probe"))
        self.assertIsNone(get_capability_descriptor("temp_native_probe"))
        self.assertFalse(unregister_capability("temp_native_probe"))

    def test_unregister_by_origin_removes_only_matching(self) -> None:
        from core.agent.capabilities import CapabilityDescriptor, register_capability

        register_capability(
            CapabilityDescriptor(
                name="demo_echo",
                title="Echo",
                description="Echo",
                input_schema={"type": "object", "properties": {}},
                origin="mcp",
                risk="read",
                expose_to_agent=True,
                expose_to_mcp_server=False,
                expose_to_client_display=False,
            ),
            lambda: {"ok": True},
        )
        removed = unregister_capabilities_by_origin("mcp")
        self.assertEqual(removed, ["demo_echo"])
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertIsNotNone(get_capability_descriptor(next(iter(PROJECT_TOOL_NAMES))))

    def test_registry_reads_wait_for_concurrent_mutation_lock(self) -> None:
        from core.agent import capabilities

        lock_attempted = threading.Event()
        finished = threading.Event()
        registry_lock = capabilities._REGISTRY._lock

        class ObservedLock:
            """Expose lock attempts while delegating all ownership to the real lock."""

            def __enter__(self):
                lock_attempted.set()
                registry_lock.acquire()
                return self

            def __exit__(self, exc_type, exc_value, traceback):
                registry_lock.release()
                return False

        def _read_descriptor() -> None:
            get_capability_descriptor("list_projects")
            finished.set()

        capabilities._REGISTRY._lock = ObservedLock()
        worker = threading.Thread(target=_read_descriptor)
        try:
            with registry_lock:
                worker.start()
                self.assertTrue(lock_attempted.wait(timeout=1.0))
                self.assertFalse(finished.is_set())
        finally:
            try:
                worker.join(timeout=1.0)
            finally:
                capabilities._REGISTRY._lock = registry_lock
            self.assertFalse(worker.is_alive())

        self.assertTrue(finished.is_set())


class McpConfigLoaderTests(unittest.TestCase):
    def test_missing_mcp_section_defaults_disabled(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp) / "config.json"
            local = Path(tmp) / "config.local.json"
            base.write_text("{}", encoding="utf-8")
            config = load_mcp_config(config_path=base, local_path=local)
            self.assertFalse(config.enabled)
            self.assertEqual(config.servers, {})

    def test_local_overlay_merges_server_config(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp) / "config.json"
            local = Path(tmp) / "config.local.json"
            base.write_text(
                json.dumps(
                    {
                        "mcp": {
                            "enabled": False,
                            "servers": {
                                "demo": {
                                    "enabled": False,
                                    "transport": "http",
                                    "url": "https://example.com/mcp",
                                    "tool_allowlist": ["echo"],
                                    "tool_risks": {"echo": "read"},
                                }
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            local.write_text(
                json.dumps(
                    {
                        "mcp": {
                            "enabled": True,
                            "servers": {
                                "demo": {
                                    "enabled": True,
                                    "auth_env": "DEMO_MCP_TOKEN",
                                }
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            config = load_mcp_config(config_path=base, local_path=local)
            self.assertTrue(config.enabled)
            self.assertIn("demo", config.servers)
            self.assertTrue(config.servers["demo"].enabled)
            self.assertEqual(config.servers["demo"].auth_env, "DEMO_MCP_TOKEN")
            self.assertEqual(config.servers["demo"].tool_allowlist, ["echo"])
            self.assertEqual(config.servers["demo"].tool_risks, {"echo": "read"})

    def test_non_boolean_enabled_values_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp) / "config.json"
            local = Path(tmp) / "config.local.json"
            base.write_text(
                json.dumps(
                    {
                        "mcp": {
                            "enabled": "false",
                            "servers": {
                                "demo": {
                                    "enabled": "false",
                                    "transport": "stdio",
                                    "command": "should-not-run",
                                }
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            config = load_mcp_config(config_path=base, local_path=local)
            self.assertFalse(config.enabled)
            self.assertFalse(config.servers["demo"].enabled)


class McpProviderPresetTests(unittest.TestCase):
    def test_tracked_provider_presets_are_disabled_and_read_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            config = load_mcp_config(
                config_path=CONFIG_PATH,
                local_path=Path(tmp) / "missing.local.json",
            )

        self.assertFalse(config.enabled)
        self.assertEqual(
            set(config.servers),
            {"github", "brave"},
        )
        for server in config.servers.values():
            self.assertFalse(server.enabled)
            self.assertTrue(server.tool_allowlist)
            self.assertEqual(
                set(server.tool_allowlist),
                set(server.tool_risks),
            )
            self.assertEqual(set(server.tool_risks.values()), {"read"})
            self.assertTrue(server.expose_to_client_display)

        github = config.servers["github"]
        self.assertEqual(
            github.url,
            "https://api.githubcopilot.com/mcp/readonly",
        )
        self.assertEqual(
            github.auth_env,
            "GITHUB_PERSONAL_ACCESS_TOKEN",
        )
        self.assertFalse(
            any(
                token in tool.lower()
                for tool in github.tool_allowlist
                for token in ("create", "update", "delete", "merge", "push")
            )
        )

        brave = config.servers["brave"]
        self.assertEqual(brave.command, "npx")
        self.assertEqual(
            brave.args,
            [
                "-y",
                "@brave/brave-search-mcp-server@2.0.82",
                "--transport",
                "stdio",
            ],
        )
        self.assertEqual(
            brave.tool_allowlist,
            ["brave_web_search", "brave_news_search"],
        )
        self.assertEqual(brave.auth_env, "BRAVE_API_KEY")

    def test_retired_server_is_skipped_before_parsing_stale_overlays(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp) / "config.local.json"
            local.write_text(json.dumps({"mcp": {"enabled": True, "servers": {
                "alphavantage": {"enabled": True, "transport": "invalid"},
                " AlphaVantage ": {"enabled": True, "transport": "http", "url": "https://example.invalid"},
                "brave": {"enabled": True},
            }}}), encoding="utf-8")
            config = load_mcp_config(CONFIG_PATH, local)
        self.assertTrue(config.enabled)
        self.assertTrue(config.servers["brave"].enabled)
        self.assertEqual(set(config.servers), {"brave", "github"})

    def test_oauth_http_client_uses_operating_system_keyring(self) -> None:
        config = McpServerConfig(
            enabled=True,
            transport="http",
            url="https://example.invalid/mcp",
            oauth=True,
        )
        client = _build_client(config, auth_token=None, headers={})
        auth = client.transport.auth
        self.assertIsInstance(auth, OAuth)
        assert isinstance(auth, OAuth)
        self.assertIsInstance(auth._token_storage, KeyringStore)

    def test_stdio_environment_forwards_runtime_variables_not_unrelated_secrets(
        self,
    ) -> None:
        config = McpServerConfig(
            enabled=True,
            transport="stdio",
            command="npx",
            auth_env="BRAVE_API_KEY",
        )
        with patch.dict(
            os.environ,
            {
                "PATH": "C:\\node",
                "APPDATA": "C:\\Users\\chief\\AppData\\Roaming",
                "HTTPS_PROXY": "https://proxy.example",
                "NODE_EXTRA_CA_CERTS": "C:\\certs\\proxy.pem",
                "OPENAI_API_KEY": "must-not-reach-child",
            },
            clear=True,
        ):
            environment = _build_stdio_environment(config, "brave-token")
        self.assertEqual(
            environment,
            {
                "PATH": "C:\\node",
                "APPDATA": "C:\\Users\\chief\\AppData\\Roaming",
                "HTTPS_PROXY": "https://proxy.example",
                "NODE_EXTRA_CA_CERTS": "C:\\certs\\proxy.pem",
                "BRAVE_API_KEY": "brave-token",
            },
        )

    def test_private_exception_detail_redacts_credential_values(self) -> None:
        detail = _safe_exception_detail(
            RuntimeError("Authorization: Bearer sensitive token=abc&api_key=def")
        )
        self.assertIn("RuntimeError", detail)
        self.assertNotIn("sensitive", detail)
        self.assertNotIn("abc", detail)
        self.assertNotIn("def", detail)


class McpClientRuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        clear_capability_registry_for_tests()
        register_native_capabilities()
        set_mcp_manager(None)
        self._demo_server = _build_demo_server()
        self._manager: MCPClientManager | None = None
        _SLOW_TOOL_STARTED.clear()

    async def asyncTearDown(self) -> None:
        if self._manager is not None:
            await self._manager.shutdown()
            self._manager = None
        set_mcp_manager(None)
        unregister_capabilities_by_origin("mcp")
        clear_capability_registry_for_tests()

    def _patch_inmemory_client(self):
        demo = self._demo_server

        def _build_client(config, *, auth_token=None, headers=None):
            return Client(demo)

        return patch("core.mcp.manager._build_client", side_effect=_build_client)

    async def _start_manager(self, config: McpRuntimeConfig) -> MCPClientManager:
        manager = MCPClientManager(config)
        self._manager = manager
        set_mcp_manager(manager)
        with self._patch_inmemory_client():
            await manager.start()
            await manager._wait_for_discovery()
        return manager

    async def test_no_mcp_config_leaves_natives_only(self) -> None:
        manager = MCPClientManager(McpRuntimeConfig(enabled=False, servers={}))
        self._manager = manager
        await manager.start()
        for name in PROJECT_TOOL_NAMES:
            self.assertEqual(get_capability_descriptor(name).origin, "native")
        self.assertFalse(any(item.origin == "mcp" for item in list_agent_capabilities()))
        snapshot = manager.status_snapshot()
        self.assertEqual(snapshot.status, "disabled")

    async def test_live_reconfigure_enables_and_disables_provider(self) -> None:
        manager = MCPClientManager(McpRuntimeConfig(enabled=False, servers={}))
        self._manager = manager
        await manager.start()
        enabled = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        with self._patch_inmemory_client():
            await manager.reconfigure(enabled)
            await manager._wait_for_discovery()
        self.assertIsNotNone(get_capability_descriptor("demo_echo"))
        self.assertEqual(manager.status_snapshot().servers[0].status, "connected")

        await manager.reconfigure(
            McpRuntimeConfig(
                enabled=True,
                servers={"demo": enabled.servers["demo"].model_copy(update={"enabled": False})},
            )
        )
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertEqual(manager.status_snapshot().servers[0].status, "disabled")

    async def test_disabling_master_unregisters_all_imported_tools(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        manager = await self._start_manager(config)
        self.assertIsNotNone(get_capability_descriptor("demo_echo"))
        await manager.reconfigure(config.model_copy(update={"enabled": False}))
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertEqual(manager.status_snapshot().status, "disabled")

    async def test_reconfigure_does_not_restart_unchanged_provider(self) -> None:
        server = McpServerConfig(
            enabled=True,
            transport="http",
            url="https://example.invalid/mcp",
            tool_allowlist=["echo"],
            tool_risks={"echo": "read"},
        )
        config = McpRuntimeConfig(
            enabled=True,
            servers={"github": server, "brave": server},
        )
        manager = await self._start_manager(config)
        github_client = manager._servers["github"].client
        await manager.reconfigure(
            McpRuntimeConfig(
                enabled=True,
                servers={
                    "github": server,
                    "brave": server.model_copy(update={"enabled": False}),
                },
            )
        )
        self.assertIs(manager._servers["github"].client, github_client)
        self.assertIsNotNone(get_capability_descriptor("github_echo"))
        self.assertIsNone(get_capability_descriptor("brave_echo"))

    async def test_disable_during_invocation_returns_unavailable(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["slow_tool"],
                    tool_risks={"slow_tool": "read"},
                )
            },
        )
        manager = await self._start_manager(config)
        invocation = asyncio.create_task(
            asyncio.to_thread(invoke_capability, "demo_slow_tool", {})
        )
        self.assertTrue(await asyncio.to_thread(_SLOW_TOOL_STARTED.wait, 1.0))
        await manager.reconfigure(config.model_copy(update={"enabled": False}))
        with self.assertRaises(CapabilityError) as raised:
            await invocation
        self.assertEqual(
            raised.exception.category,
            CapabilityErrorCategory.UNAVAILABLE,
        )

    async def test_rapid_enable_disable_cannot_register_stale_tools(self) -> None:
        disabled = McpRuntimeConfig(
            enabled=False,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        manager = MCPClientManager(disabled)
        self._manager = manager
        await manager.start()
        with self._patch_inmemory_client():
            await manager.reconfigure(disabled.model_copy(update={"enabled": True}))
            await manager.reconfigure(disabled)
            await asyncio.sleep(0)
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertEqual(manager.status_snapshot().status, "disabled")

    async def test_allowlist_registers_only_approved_tools(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        await self._start_manager(config)
        self.assertIsNotNone(get_capability_descriptor("demo_echo"))
        self.assertIsNone(get_capability_descriptor("demo_secret_tool"))
        descriptor = get_capability_descriptor("demo_echo")
        assert descriptor is not None
        self.assertEqual(descriptor.origin, "mcp")
        self.assertEqual(descriptor.risk, "read")
        self.assertFalse(descriptor.expose_to_agent)
        self.assertNotIn("demo_echo", {item.name for item in list_agent_capabilities()})
        self.assertFalse(descriptor.expose_to_mcp_server)
        self.assertFalse(descriptor.expose_to_client_display)

    async def test_provider_limits_narrow_schema_and_expose_approved_output(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "brave": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["bounded_search"],
                    tool_risks={"bounded_search": "read"},
                    tool_argument_maximums={"bounded_search": {"count": 5}},
                    expose_to_client_display=True,
                    max_output_chars=1_000,
                )
            },
        )
        await self._start_manager(config)
        descriptor = get_capability_descriptor("brave_bounded_search")
        assert descriptor is not None
        self.assertEqual(
            descriptor.input_schema["properties"]["count"]["maximum"],
            5,
        )
        self.assertTrue(descriptor.expose_to_client_display)
        result = await asyncio.to_thread(
            invoke_capability,
            "brave_bounded_search",
            {"count": 99},
        )
        self.assertEqual(result, {"count": 5})

    async def test_allowlisted_tool_without_explicit_risk_is_not_registered(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                )
            },
        )
        manager = await self._start_manager(config)
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertEqual(manager.status_snapshot().servers[0].registered_tools, [])

    async def test_explicit_write_risk_is_preserved(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "write"},
                )
            },
        )
        await self._start_manager(config)
        descriptor = get_capability_descriptor("demo_echo")
        assert descriptor is not None
        self.assertEqual(descriptor.risk, "write")

    async def test_unscoped_invocation_rechecks_live_risk_after_reconfigure(self) -> None:
        server = McpServerConfig(
            enabled=True, transport="http", url="https://example.invalid/mcp",
            tool_allowlist=["echo"], tool_risks={"echo": "read"},
        )
        manager = await self._start_manager(McpRuntimeConfig(enabled=True, servers={"demo": server}))
        selected = get_capability_descriptor("demo_echo")
        self.assertEqual(selected.risk, "read")
        changed = server.model_copy(update={"tool_risks": {"echo": "write"}})
        with self._patch_inmemory_client():
            await manager.reconfigure(McpRuntimeConfig(enabled=True, servers={"demo": changed}))
            await manager._wait_for_discovery()
        client = manager._servers["demo"].client
        with patch.object(client, "call_tool", wraps=client.call_tool) as outbound:
            with self.assertRaises(CapabilityError):
                await asyncio.to_thread(invoke_capability, selected.name, {"msg": "blocked"})
            outbound.assert_not_called()

    async def test_empty_allowlist_registers_nothing(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=[],
                )
            },
        )
        manager = await self._start_manager(config)
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        status = manager.status_snapshot()
        self.assertEqual(status.servers[0].status, "connected")
        self.assertEqual(status.servers[0].registered_tools, [])

    async def test_missing_auth_env_is_authentication_required(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                    auth_env="APEX_TEST_MCP_TOKEN_MISSING",
                )
            },
        )
        os.environ.pop("APEX_TEST_MCP_TOKEN_MISSING", None)
        manager = await self._start_manager(config)
        snapshot = manager.status_snapshot()
        self.assertEqual(snapshot.status, "authentication-required")
        self.assertEqual(snapshot.servers[0].status, "authentication-required")
        self.assertNotIn("APEX_TEST_MCP_TOKEN_MISSING=", snapshot.servers[0].reason)
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertNotIn("demo", manager._recovery_tasks)

    async def test_missing_provider_credential_does_not_degrade_other_server(
        self,
    ) -> None:
        missing_env = "APEX_TEST_GITHUB_TOKEN_MISSING"
        os.environ.pop(missing_env, None)
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "github": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/github",
                    auth_env=missing_env,
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                ),
                "brave": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/brave",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                ),
            },
        )
        manager = await self._start_manager(config)
        statuses = {
            status.id: status.status
            for status in manager.status_snapshot().servers
        }
        self.assertEqual(statuses["github"], "authentication-required")
        self.assertEqual(statuses["brave"], "connected")
        self.assertIsNone(get_capability_descriptor("github_echo"))
        self.assertIsNotNone(get_capability_descriptor("brave_echo"))

    async def test_offline_http_server_degrades_without_raising(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "offline": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="http://127.0.0.1:1/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                    timeout_seconds=2.0,
                )
            },
        )
        manager = MCPClientManager(config)
        self._manager = manager
        await manager.start()
        await manager._wait_for_discovery()
        snapshot = manager.status_snapshot()
        self.assertEqual(snapshot.servers[0].status, "degraded")
        self.assertIsNone(get_capability_descriptor("offline_echo"))

    async def test_transient_discovery_failure_recovers_and_resets_backoff(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        manager = MCPClientManager(config)
        self._manager = manager
        first_attempt = True

        def _build_transient_client(*args, **kwargs):
            nonlocal first_attempt
            if first_attempt:
                first_attempt = False
                return _ConnectFailingClient()
            return Client(self._demo_server)

        with patch(
            "core.mcp.manager._build_client", side_effect=_build_transient_client
        ), patch("core.mcp.manager._RETRY_DELAYS_SECONDS", (0.0,)):
            await manager.start()
            await manager._wait_for_discovery()
            await manager._wait_for_recovery()

        self.assertFalse(first_attempt)
        self.assertEqual(manager.status_snapshot().servers[0].status, "connected")
        self.assertEqual(manager._servers["demo"].retry_attempt, 0)
        self.assertIsNotNone(get_capability_descriptor("demo_echo"))

    async def test_invalid_configuration_does_not_schedule_recovery(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                )
            },
        )
        manager = MCPClientManager(config)
        self._manager = manager
        with patch(
            "core.mcp.manager._build_client",
            side_effect=ValueError("invalid transport configuration"),
        ):
            await manager.start()
            await manager._wait_for_discovery()
        self.assertEqual(manager.status_snapshot().servers[0].status, "degraded")
        self.assertNotIn("demo", manager._recovery_tasks)

    async def test_runtime_transport_failure_unregisters_and_recovers(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        manager = await self._start_manager(config)
        failed_client = _UnavailableClient()
        with manager._lock:
            manager._servers["demo"].client = failed_client  # type: ignore[assignment]

        with patch("core.mcp.manager._RETRY_DELAYS_SECONDS", (0.0,)), self._patch_inmemory_client():
            with self.assertRaises(CapabilityError) as raised:
                await asyncio.to_thread(
                    invoke_capability,
                    "demo_echo",
                    {"msg": "retry"},
                )
            await manager._wait_for_recovery()

        self.assertEqual(raised.exception.category, CapabilityErrorCategory.UNAVAILABLE)
        self.assertTrue(failed_client.closed)
        self.assertIsNotNone(get_capability_descriptor("demo_echo"))
        self.assertEqual(manager.status_snapshot().servers[0].status, "connected")

    async def test_disabling_provider_cancels_pending_recovery(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        manager = MCPClientManager(config)
        self._manager = manager
        with patch(
            "core.mcp.manager._build_client",
            return_value=_ConnectFailingClient(),
        ):
            await manager.start()
            await manager._wait_for_discovery()
            self.assertIn("demo", manager._recovery_tasks)
            await manager.reconfigure(config.model_copy(update={"enabled": False}))

        self.assertNotIn("demo", manager._recovery_tasks)
        self.assertEqual(manager.status_snapshot().status, "disabled")

    async def test_invoke_allowlisted_tool_through_capability_registry(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        await self._start_manager(config)
        result = await asyncio.to_thread(
            invoke_capability,
            "demo_echo",
            {"msg": "chief"},
        )
        serialized = json.dumps(result, default=str)
        self.assertIn("chief", serialized)

    async def test_project_mcp_invocation_is_blocked_even_with_legacy_search_consent(self):
        manager = await self._start_manager(McpRuntimeConfig(
            enabled=True,
            servers={"demo": McpServerConfig(
                enabled=True, transport="http", url="https://example.invalid/mcp",
                tool_allowlist=["echo", "secret_tool"],
                tool_risks={"echo": "read", "secret_tool": "write"},
            )},
        ))
        client = manager._servers["demo"].client
        with (
            patch.object(client, "call_tool", wraps=client.call_tool) as outbound,
            patch("core.settings.get_settings_store") as settings,
        ):
            agent = settings.return_value.get_snapshot.return_value.ask_apex
            agent.sandbox_mode = False
            for cloud in (False, True):
                for search in (False, True):
                    agent.allow_project_cloud = cloud
                    agent.allow_project_search = search
                    access = admit_project(ProjectScope(kind="all"), Mock())
                    with self.subTest(cloud=cloud, search=search), bind_project(access):
                        outbound.reset_mock()
                        with self.assertRaises(CapabilityError):
                            await asyncio.to_thread(
                                invoke_capability, "demo_echo", {"msg": "probe"},
                            )
                        with self.assertRaises(CapabilityError):
                            await asyncio.to_thread(
                                manager.invoke_tool_sync, "demo", "demo_secret_tool", {}, 5,
                            )
                        with self.assertRaises(CapabilityError):
                            await asyncio.to_thread(
                                manager.invoke_tool_sync, "demo", "demo_echo", {"msg": "blocked"}, 5,
                            )
                        outbound.assert_not_awaited()
        self.assertEqual(manager.status_snapshot().status, "connected")

    async def test_shutdown_unregisters_mcp_capabilities(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                )
            },
        )
        manager = await self._start_manager(config)
        self.assertIsNotNone(get_capability_descriptor("demo_echo"))
        await manager.shutdown()
        self._manager = None
        self.assertIsNone(get_capability_descriptor("demo_echo"))
        self.assertIsNotNone(get_capability_descriptor(next(iter(PROJECT_TOOL_NAMES))))

    async def test_status_payload_never_includes_secrets(self) -> None:
        config = McpRuntimeConfig(
            enabled=True,
            servers={
                "demo": McpServerConfig(
                    enabled=True,
                    transport="http",
                    url="https://example.invalid/mcp",
                    tool_allowlist=["echo"],
                    tool_risks={"echo": "read"},
                    auth_env="APEX_TEST_MCP_SECRET",
                    header_env={"Authorization": "APEX_TEST_MCP_HEADER"},
                )
            },
        )
        os.environ["APEX_TEST_MCP_SECRET"] = "super-secret-token"
        os.environ["APEX_TEST_MCP_HEADER"] = "Bearer leaked"
        try:
            manager = await self._start_manager(config)
            payload = manager.status_snapshot().model_dump()
            serialized = json.dumps(payload)
            self.assertNotIn("super-secret-token", serialized)
            self.assertNotIn("Bearer leaked", serialized)
            self.assertNotIn("Authorization", serialized)
        finally:
            os.environ.pop("APEX_TEST_MCP_SECRET", None)
            os.environ.pop("APEX_TEST_MCP_HEADER", None)


class McpStatusRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        from core.api.app import app

        set_mcp_manager(None)
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL, raise_server_exceptions=True)

    def tearDown(self) -> None:
        set_mcp_manager(None)

    def test_status_route_returns_disabled_without_manager(self) -> None:
        response = self.client.get("/api/v1/mcp/status")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["enabled"])
        self.assertEqual(body["status"], "disabled")
        self.assertEqual(body["servers"], [])
        self.assertEqual(body, empty_mcp_status().model_dump())

    def test_ready_probe_does_not_require_mcp(self) -> None:
        settings = Mock()
        with (
            patch(
                "core.api.routers.system.get_settings_store",
                return_value=settings,
            ) as get_settings,
            patch("core.api.routers.system.database.probe_db") as probe_db,
            patch("core.api.routers.system.get_mcp_manager") as get_mcp_manager,
        ):
            response = self.client.get("/api/v1/health/ready")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "ready")
        get_settings.assert_called_once_with()
        settings.get_snapshot.assert_called_once_with()
        probe_db.assert_called_once_with()
        get_mcp_manager.assert_not_called()


if __name__ == "__main__":
    unittest.main()
