"""API and boot-config tests for live runtime settings."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from tests.support import LOOPBACK_API_BASE_URL
from core.settings.models import SettingsPatch, FootballPatch, FootballTeamPatch, MarketPatch
from core.settings.store import (
    RuntimeSettingsStore,
    SettingsPersistenceError,
    reset_settings_store_for_tests,
)


def _write_json(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


class SettingsApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="apex_settings_api_")
        self.addCleanup(self._temp_dir.cleanup)
        self._dir = Path(self._temp_dir.name)
        self.config_path = self._dir / "config.json"
        self.local_path = self._dir / "config.local.json"
        self.base = {
            "features": {
                "weather": True,
                "sports": True,
                "news": True,
                "email": True,
                "calendar": True,
                "market": True,
            },
            "modules": {"football": False, "f1": True},
            "ask_apex": {
                "enabled": True,
                "selected_model": "gpt-5.6-luna",
                "cloud": {
                    "last_model": "gpt-5.6-luna",
                    "effort": "medium",
                },
                "local": {
                    "last_model": "gemma-4-E2B-Q4_K_M.gguf",
                },
            },
            "tts_settings": {
                "primary_tts": "google",
                "voice_gender": "female",
            },
        }
        _write_json(self.config_path, self.base)
        reset_settings_store_for_tests()
        self.store = RuntimeSettingsStore(
            config_path=self.config_path,
            local_config_path=self.local_path,
        )
        self._store_patches = [
            mock.patch(
                "core.api.routers.system.get_settings_store", return_value=self.store
            ),
            mock.patch("core.speaker.get_settings_store", return_value=self.store),
        ]
        for patcher in self._store_patches:
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(reset_settings_store_for_tests)

        # Import after patches so handlers resolve the test store.
        from core.api import app

        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL)

    def test_get_settings_envelope(self) -> None:
        response = self.client.get("/api/v1/settings")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertNotIn("schema_version", payload)
        self.assertTrue(payload["settings"]["features"]["market"])
        self.assertTrue(payload["settings"]["features"]["weather"])
        self.assertNotIn("news", payload["settings"]["features"])
        self.assertNotIn("email", payload["settings"]["features"])
        self.assertNotIn("briefing", payload["settings"])
        self.assertEqual(payload["settings"]["voice"]["mode"], "automatic")
        self.assertTrue(payload["settings"]["modules"]["f1"])
        ask_apex = payload["settings"]["ask_apex"]
        self.assertIsNone(ask_apex["selected_model"])
        self.assertEqual(
            ask_apex["cloud"]["last_model"],
            "meta/muse-ember-1.1",
        )
        self.assertNotIn("local", ask_apex)
        self.assertNotIn("llama_cpp", payload["settings"])
        self.assertTrue(ask_apex["cloud"]["hosted_tools"]["google_maps"])
        self.assertEqual(payload["settings"]["voice"]["engine"], "google")
        self.assertEqual(
            payload["settings"]["calendar"],
            {"selected_calendar_ids": ["primary"], "show_calendar_names": True},
        )
        self.assertEqual(payload["settings"]["context_vault"], {"enabled": False, "scopes": []})
        self.assertFalse(payload["settings"]["mcp"]["enabled"])
        self.assertFalse(payload["settings"]["mcp"]["servers"]["github"]["enabled"])
        self.assertIn("local_file_present", payload)
        self.assertIn("local_override_active", payload)
        self.assertIn("load_warning", payload)
        self.assertIn("dev_mode_active", payload)
        self.assertIn("demo_mode_active", payload)

    def test_display_preferences_persist_as_independent_partial_updates(self) -> None:
        url = "/api/v1/settings"
        ui = self.client.get(url).json()["settings"]["ui"]
        self.assertFalse(ui["reduced_motion"])
        self.assertTrue(ui["show_backdrop"])
        for field, value in (("reduced_motion", True), ("show_backdrop", False)):
            response = self.client.patch(url, json={"ui": {field: value}})
            self.assertEqual(response.status_code, 200)
            self.assertIs(response.json()["settings"]["ui"][field], value)
        saved = self.store.reload().ui
        self.assertTrue(saved.reduced_motion)
        self.assertFalse(saved.show_backdrop)

    @mock.patch("core.api.routers.system.is_dev_mode", return_value=True)
    def test_portfolio_credentials_report_presence_only_in_production(self, _dev_mode) -> None:
        url = "/api/v1/settings"
        for demo, sandbox, github, notion, expected in (
            (False, False, "github-fixture", " ", (True, False)),
            (False, False, "", "notion-fixture", (False, True)),
            (True, False, "github-fixture", "notion-fixture", (False, False)),
            (False, True, "github-fixture", "notion-fixture", (False, False)),
        ):
            _write_json(self.local_path, {"ask_apex": {"sandbox_mode": sandbox}})
            self.store.reload()
            with (
                self.subTest(demo=demo, sandbox=sandbox, expected=expected),
                mock.patch("core.api.routers.system.DEMO_MODE", demo),
                mock.patch.dict(os.environ, {
                    "APEX_PORTFOLIO_GITHUB_TOKEN": github, "APEX_NOTION_TOKEN": notion,
                }),
            ):
                response = self.client.get(url)
                payload = response.json()
                self.assertEqual((payload["github_configured"], payload["notion_configured"]), expected)
                self.assertNotIn("github-fixture", response.text)
                self.assertNotIn("notion-fixture", response.text)

    def test_calendar_toggle_preserves_selection_across_reload(self) -> None:
        calendar = {"selected_calendar_ids": ["team"], "show_calendar_names": False}
        _write_json(self.local_path, {"calendar": calendar})
        self.store.reload()
        for enabled in (False, True):
            response = self.client.patch(
                "/api/v1/settings", json={"features": {"calendar": enabled}},
            )
            self.assertEqual(response.status_code, 200)
            snapshot = self.store.reload()
            self.assertIs(snapshot.features.calendar, enabled)
            self.assertEqual(snapshot.calendar.model_dump(mode="json"), calendar)

    def test_project_permissions_are_independent_of_provider_and_mcp(self) -> None:
        model = "openai/gpt-6-luna"
        self.base["ask_apex"]["selected_model"] = model
        self.base["ask_apex"]["cloud"]["hosted_tools"] = {"google_search": True}
        self.base["mcp"] = {"enabled": True, "servers": {"brave": {"enabled": True}}}
        _write_json(self.config_path, self.base)
        self.store.reload()
        agent = self.client.get("/api/v1/settings").json()["settings"]["ask_apex"]
        self.assertFalse(agent["allow_project_cloud"])
        self.assertFalse(agent["allow_project_search"])
        for cloud in (True, False):
            response = self.client.patch("/api/v1/settings", json={"ask_apex": {"allow_project_cloud": cloud}})
            self.assertEqual(response.status_code, 200)
            settings = self.store.reload().ask_apex
            self.assertIs(settings.allow_project_cloud, cloud)
            self.assertFalse(settings.allow_project_search)
            self.assertEqual(settings.selected_model, model)

    def test_stale_mcp_server_does_not_discard_other_local_settings(self) -> None:
        _write_json(self.local_path, {
            "mcp": {"servers": {"alphavantage": {"enabled": "invalid"}, "github": {"enabled": True}}},
            "tool_profiles": {"default_profile_by_runtime": {"cloud": "no_tools"}},
        })
        self.store.reload()
        settings = self.client.get("/api/v1/settings").json()["settings"]
        self.assertNotIn("tool_profiles", settings)
        self.assertNotIn("alphavantage", settings["mcp"]["servers"])
        self.assertTrue(settings["mcp"]["servers"]["github"]["enabled"])
        self.assertEqual(self.store.get_snapshot().tool_profiles.default_profile_by_runtime["cloud"], "no_tools")

    def test_rejects_legacy_email_and_coerced_opt_ins(self) -> None:
        for patch in (
            {"features": {"email": True}},
            {"features": {"calendar": "true"}},
            {"ask_apex": {"allow_project_cloud": 1}},
            {"ask_apex": {"allow_project_search": "true"}},
            {"ask_apex": {"allow_project_search": True}},
            {"ask_apex": {"cloud": {"hosted_tools": {"google_search": True}}}},
            {"tool_profiles": {"custom_profiles": []}},
            {"mcp": {"servers": {"alphavantage": {"enabled": True}}}},
        ):
            with self.subTest(patch=patch):
                response = self.client.patch("/api/v1/settings", json=patch)
                self.assertEqual(response.status_code, 422)
        self.assertFalse(self.local_path.exists())

    def test_stale_drawer_cannot_save_model_preferences_in_another_mode(self) -> None:
        with mock.patch("core.config.DEMO_MODE", False), mock.patch("core.config.is_dev_mode", return_value=False):
            response = self.client.patch(
                "/api/v1/settings", headers={"X-APEX-Portfolio-Mode": "sandbox"},
                json={"ask_apex": {"allow_project_cloud": True}},
            )
        self.assertEqual(response.status_code, 412)
        self.assertFalse(self.store.get_snapshot().ask_apex.allow_project_cloud)
        self.assertFalse(self.local_path.exists())

    def test_sandbox_patch_rechecks_mode_when_production_wins_before_merge(self) -> None:
        apply = self.store.apply_patch
        apply(SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": True}}))

        def switch_then_apply(payload, **kwargs):
            apply(SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": False}}))
            return apply(payload, **kwargs)

        with (
            mock.patch("core.config.DEMO_MODE", False),
            mock.patch("core.config.is_dev_mode", return_value=True),
            mock.patch("core.settings.get_settings_store", return_value=self.store),
            mock.patch.object(self.store, "apply_patch", side_effect=switch_then_apply),
        ):
            response = self.client.patch(
                "/api/v1/settings", headers={"X-APEX-Portfolio-Mode": "sandbox"},
                json={"ask_apex": {"allow_project_cloud": True}},
            )
        self.assertEqual(response.status_code, 412)
        self.assertFalse(self.store.get_snapshot().ask_apex.allow_project_cloud)
        saved = self.store.reload().ask_apex
        self.assertFalse(saved.sandbox_mode)
        self.assertFalse(saved.allow_project_cloud)

    def test_duplicate_mode_headers_reject_settings_write(self) -> None:
        from core.project_scope import current_mode

        response = self.client.patch(
            "/api/v1/settings", headers=[("X-APEX-Portfolio-Mode", current_mode())] * 2,
            json={"ask_apex": {"allow_project_cloud": True}},
        )
        self.assertEqual(response.status_code, 412)
        self.assertFalse(self.local_path.exists())

    def test_patch_football_and_market_symbol_lists(self) -> None:
        response = self.client.patch(
            "/api/v1/settings",
            json={
                "football": {
                    "teams": [{"id": 81, "name": "Barcelona"}],
                },
                "market": {"symbols": ["SPY", "AAPL"]},
            },
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(
            payload["settings"]["football"]["teams"],
            [{"id": 81, "name": "Barcelona"}],
        )
        self.assertEqual(payload["settings"]["market"]["symbols"], ["SPY", "AAPL"])

        written = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(
            written["football"]["teams"],
            [{"id": 81, "name": "Barcelona"}],
        )
        self.assertEqual(written["market"]["symbols"], ["SPY", "AAPL"])

    def test_patch_context_vault_selection_round_trips_without_a_destination(self) -> None:
        scope = {
            "id": "2b3f6110-4c85-4f4f-950a-8aefba30c120",
            "name": "Planning",
            "enabled": True,
            "selected_entity_ids": ["ac907b7a-c7a4-441c-ad2c-b044d1247cbc"],
            "record_ids": [],
            "excluded_record_ids": [],
            "include_sensitive": False,
        }
        response = self.client.patch(
            "/api/v1/settings",
            json={"context_vault": {"enabled": True, "scopes": [scope]}},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["settings"]["context_vault"],
            {"enabled": True, "scopes": [scope]},
        )
        written = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(
            written["context_vault"],
            {"enabled": True, "scopes": [scope]},
        )

    def test_market_patch_is_exposed_by_boot_config(self) -> None:
        response = self.client.patch(
            "/api/v1/settings", json={"features": {"market": False}}
        )
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["settings"]["features"]["market"])

        boot = self.client.get("/api/v1/config")
        self.assertEqual(boot.status_code, 200)
        self.assertFalse(boot.json()["market_enabled"])

    def test_layout_defaults_and_strict_patch_boundary(self) -> None:
        url = "/api/v1/settings"
        layout = self.client.get(url).json()["settings"]["ui"]["project_layout"]
        self.assertEqual(layout["desk_width"], 35)
        self.assertTrue(layout["desk_collapsed"])
        for bad in (
            {"desk_width": 9}, {"library_width": 91}, {"activity_width": "38"},
            {"desk_collapsed": 1}, {"library_view": "grid"}, {"query": "private"},
        ):
            with self.subTest(bad=bad):
                response = self.client.patch(url, json={"ui": {"project_layout": bad}})
                self.assertEqual(response.status_code, 422)
        response = self.client.patch(url, json={"ui": {"project_layout": {"desk_width": 55}}})
        self.assertEqual(response.json()["settings"]["ui"]["project_layout"]["desk_width"], 55)
        self.assertEqual(self.client.get("/api/v1/config").json()["ui_experience"], "portfolio")

    def test_ui_experience_patch_updates_boot_config(self) -> None:
        self.assertEqual(self.client.get("/api/v1/config").json()["ui_experience"], "portfolio")
        response = self.client.patch(
            "/api/v1/settings", json={"ui": {"experience": "classic"}},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["settings"]["ui"]["experience"], "classic")
        self.assertEqual(self.client.get("/api/v1/config").json()["ui_experience"], "classic")
        invalid = self.client.patch(
            "/api/v1/settings", json={"ui": {"experience": "invalid"}},
        )
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(self.client.get("/api/v1/config").json()["ui_experience"], "classic")

    def test_settings_expose_no_retired_briefing_mode_preference(self) -> None:
        response = self.client.get("/api/v1/settings")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("briefing", response.json()["settings"])

        boot = self.client.get("/api/v1/config")
        self.assertEqual(boot.status_code, 200)
        self.assertNotIn("briefing_default_mode", boot.json())

    def test_partial_patch_persists_and_returns_resolved(self) -> None:
        response = self.client.patch(
            "/api/v1/settings",
            json={"features": {"market": False}, "voice": {"gender": "male"}},
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertNotIn("news", payload["settings"]["features"])
        self.assertFalse(payload["settings"]["features"]["market"])
        self.assertTrue(payload["settings"]["features"]["weather"])
        self.assertEqual(payload["settings"]["voice"]["gender"], "male")
        self.assertEqual(payload["settings"]["voice"]["engine"], "google")
        self.assertTrue(payload["local_file_present"])
        self.assertTrue(self.local_path.is_file())

        again = self.client.get("/api/v1/settings").json()
        self.assertNotIn("news", again["settings"]["features"])
        self.assertFalse(again["settings"]["features"]["market"])
        self.assertEqual(again["settings"]["voice"]["gender"], "male")
        persisted = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertFalse(persisted["features"]["market"])

    def test_desktop_preferences_publish_only_after_successful_commit(self) -> None:
        app = self.client.app
        prior_sink = getattr(app.state, "desktop_preferences_sink", None)
        observed: list[tuple[bool, bool, bool]] = []
        def observe_committed_preferences() -> None:
            settings = self.store.get_snapshot().desktop
            observed.append((
                settings.launch_on_startup,
                settings.completion_notifications,
                self.local_path.is_file(),
            ))

        app.state.desktop_preferences_sink = observe_committed_preferences
        self.addCleanup(setattr, app.state, "desktop_preferences_sink", prior_sink)

        response = self.client.patch(
            "/api/v1/settings",
            json={"desktop": {"launch_on_startup": True}},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(observed, [(True, False, True)])

        observed.clear()
        app.state.desktop_preferences_sink = mock.Mock(side_effect=BrokenPipeError())
        pipe_failure = self.client.patch(
            "/api/v1/settings",
            json={"desktop": {"completion_notifications": True}},
        )
        self.assertEqual(pipe_failure.status_code, 200)
        self.assertTrue(self.store.get_snapshot().desktop.completion_notifications)
        saved = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertTrue(saved["desktop"]["completion_notifications"])

        with mock.patch.object(
            self.store,
            "apply_patch",
            side_effect=SettingsPersistenceError("disk unavailable"),
        ):
            failed = self.client.patch(
                "/api/v1/settings",
                json={"desktop": {"completion_notifications": True}},
            )
        self.assertEqual(failed.status_code, 500)
        self.assertEqual(observed, [])

    def test_device_preference_applies_and_publishes_only_after_durable_commit(self) -> None:
        from core.device_context import DeviceContextService, get_device_context_service, set_device_context_service

        app = self.client.app
        prior_sink = getattr(app.state, "device_preferences_sink", None)
        prior_service = get_device_context_service()
        service = DeviceContextService(
            instance_id="e783bad3-cd83-4c26-9edc-91f8f67d23e4",
            enabled=False,
            supported=True,
            request_sink=lambda _payload, _request_id: True,
        )
        set_device_context_service(service)
        device_sink = mock.Mock()
        app.state.device_preferences_sink = device_sink
        self.addCleanup(setattr, app.state, "device_preferences_sink", prior_sink)
        self.addCleanup(set_device_context_service, prior_service)

        response = self.client.patch(
            "/api/v1/settings",
            json={"device_context": {"location_enabled": True}},
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(service.preference_payload()["location_enabled"])
        self.assertEqual(service.preference_payload()["revision"], 2)
        self.assertEqual(device_sink.call_count, 1)
        self.assertTrue(json.loads(self.local_path.read_text(encoding="utf-8"))["device_context"]["location_enabled"])

        device_sink.reset_mock()
        with mock.patch.object(
            self.store,
            "apply_patch",
            side_effect=SettingsPersistenceError("disk unavailable"),
        ):
            failed = self.client.patch(
                "/api/v1/settings",
                json={"device_context": {"location_enabled": False}},
            )
        self.assertEqual(failed.status_code, 500)
        self.assertTrue(service.preference_payload()["location_enabled"])
        self.assertEqual(service.preference_payload()["revision"], 2)
        device_sink.assert_not_called()

    def test_unknown_field_rejected(self) -> None:
        for payload in (
            {"features": {"weather": True, "unknown": True}},
            {"features": {"news": True}},
            {"briefing": {"default_mode": "unknown-mode"}},
            {"ask_apex": {"cloud": {"provider": "gemini"}}},
            {"ask_apex": {"local": {"runtime": "ollama"}}},
            {"llama_cpp": {"enabled": True}},
        ):
            with self.subTest(payload=payload):
                response = self.client.patch("/api/v1/settings", json=payload)
                self.assertEqual(response.status_code, 422)

    def test_mcp_patch_rejects_advanced_or_unknown_fields(self) -> None:
        for payload in (
            {"mcp": {"servers": {"custom": {"enabled": True}}}},
            {"mcp": {"servers": {"github": {"url": "https://unsafe.test"}}}},
            {"mcp": {"auth_token": "secret"}},
        ):
            with self.subTest(payload=payload):
                response = self.client.patch("/api/v1/settings", json=payload)
                self.assertEqual(response.status_code, 422)

    def test_mcp_patch_preserves_advanced_local_configuration(self) -> None:
        advanced = {
            "unrelated": {"keep": True},
            "mcp": {
                "enabled": False,
                "servers": {
                    "github": {
                        "enabled": False,
                        "url": "https://example.test/mcp",
                        "auth_env": "GITHUB_TOKEN_NAME_ONLY",
                        "tool_allowlist": ["search_code"],
                    },
                    "custom": {
                        "enabled": True,
                        "transport": "http",
                        "url": "https://custom.test/mcp",
                    },
                },
            },
        }
        _write_json(self.local_path, advanced)
        store = RuntimeSettingsStore(
            config_path=self.config_path,
            local_config_path=self.local_path,
        )
        store.apply_patch(
            SettingsPatch.model_validate(
                {
                    "mcp": {
                        "enabled": True,
                        "servers": {"github": {"enabled": True}},
                    }
                }
            )
        )
        persisted = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertTrue(persisted["mcp"]["enabled"])
        self.assertTrue(persisted["mcp"]["servers"]["github"]["enabled"])
        self.assertEqual(
            persisted["mcp"]["servers"]["github"]["tool_allowlist"],
            ["search_code"],
        )
        self.assertEqual(
            persisted["mcp"]["servers"]["custom"]["url"],
            "https://custom.test/mcp",
        )
        self.assertEqual(persisted["unrelated"], {"keep": True})

    def test_malformed_mcp_enablement_fails_closed_with_warning(self) -> None:
        _write_json(
            self.local_path,
            {
                "mcp": {
                    "enabled": "yes",
                    "servers": {"github": {"enabled": "yes", "url": "preserved"}},
                }
            },
        )
        store = RuntimeSettingsStore(
            config_path=self.config_path,
            local_config_path=self.local_path,
        )
        self.assertFalse(store.get_snapshot().mcp.enabled)
        self.assertFalse(store.get_snapshot().mcp.servers.github.enabled)
        self.assertIn("Configuration warning", store.load_warning or "")
        store.apply_patch(
            SettingsPatch.model_validate({"mcp": {"enabled": True}})
        )
        persisted = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(
            persisted["mcp"]["servers"]["github"]["url"],
            "preserved",
        )

    def test_mcp_save_reconciles_running_manager(self) -> None:
        manager = mock.Mock()
        manager.reconfigure = mock.AsyncMock()
        resolved = mock.sentinel.resolved_mcp_config
        with (
            mock.patch(
                "core.api.routers.system.get_mcp_manager",
                return_value=manager,
            ),
            mock.patch(
                "core.api.routers.system.load_mcp_config",
                return_value=resolved,
            ),
        ):
            response = self.client.patch(
                "/api/v1/settings",
                json={
                    "mcp": {
                        "enabled": True,
                        "servers": {"github": {"enabled": True}},
                    }
                },
            )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["settings"]["mcp"]["enabled"])
        manager.reconfigure.assert_awaited_once_with(resolved)

    def test_mcp_persistence_failure_does_not_reconcile(self) -> None:
        manager = mock.Mock()
        manager.reconfigure = mock.AsyncMock()
        with (
            mock.patch.object(
                self.store,
                "apply_patch",
                side_effect=SettingsPersistenceError("disk full"),
            ),
            mock.patch(
                "core.api.routers.system.get_mcp_manager",
                return_value=manager,
            ),
        ):
            response = self.client.patch(
                "/api/v1/settings",
                json={"mcp": {"enabled": True}},
            )
        self.assertEqual(response.status_code, 500)
        manager.reconfigure.assert_not_awaited()

    def test_invalid_profile_rejected(self) -> None:
        response = self.client.patch(
            "/api/v1/settings",
            json={"ask_apex": {"selected_model": "not-a-model"}},
        )
        self.assertEqual(response.status_code, 422)

    def test_empty_patch_returns_current_without_write(self) -> None:
        response = self.client.patch("/api/v1/settings", json={})
        self.assertEqual(response.status_code, 200)
        self.assertFalse(self.local_path.is_file())

    def test_persistence_failure_leaves_snapshot_unchanged(self) -> None:
        with mock.patch.object(
            self.store,
            "apply_patch",
            side_effect=SettingsPersistenceError("disk full"),
        ):
            response = self.client.patch(
                "/api/v1/settings",
                json={"features": {"weather": False}},
            )
        self.assertEqual(response.status_code, 500)
        self.assertIn("config.local.json", response.json()["detail"])

    def test_config_boot_reads_retired_selection_as_unselected(self) -> None:
        _write_json(self.local_path, {
            "ask_apex": {"enabled": False, "selected_model": "gemma-4-E2B-Q4_K_M.gguf"},
        })
        self.store.reload()
        with mock.patch("core.agent.catalog.is_dev_mode", return_value=False):
            response = self.client.get("/api/v1/config")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["cortex_initial_selection"]["agent"], "apex")
        self.assertEqual(payload["cortex_initial_selection"]["display_name"], "Lynx")
        self.assertEqual(payload["cortex_initial_selection"]["canonical_name"], "APEX Agent")
        self.assertIsNone(payload["cortex_initial_selection"]["model_id"])
        with mock.patch("core.api.routers.cortex.get_settings_store", return_value=self.store):
            catalog = self.client.get("/api/v1/cortex/agent")
        self.assertEqual(catalog.status_code, 200)
        self.assertIsNone(catalog.json()["selected_model"])
        patched = self.client.patch("/api/v1/settings", json={"features": {"weather": False}})
        self.assertEqual(patched.status_code, 200)
        self.assertIsNone(patched.json()["settings"]["ask_apex"]["selected_model"])
        self.store.reload()
        settings = self.client.get("/api/v1/settings").json()["settings"]
        self.assertIsNone(settings["ask_apex"]["selected_model"])
        self.assertFalse(payload["ask_apex_enabled"])
        self.assertIn("max_recent_conversation_messages", payload)
        self.assertIn("dev_mode_active", payload)
        self.assertIn("demo_mode_active", payload)

    def test_dev_demo_not_patchable(self) -> None:
        response = self.client.patch(
            "/api/v1/settings",
            json={"dev_mode_active": True},
        )
        self.assertEqual(response.status_code, 422)

    def test_local_model_is_rejected(self) -> None:
        response = self.client.patch(
            "/api/v1/settings",
            json={
                "ask_apex": {
                    "selected_model": "gemma-4-E2B-Q4_K_M.gguf",
                }
            },
        )

        self.assertEqual(response.status_code, 422)
        self.assertFalse(self.local_path.exists())

    def test_agent_display_name_round_trips_without_changing_identity(self) -> None:
        response = self.client.patch(
            "/api/v1/settings",
            json={"agent_display_name": "  Nova  "},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["settings"]["agent_display_name"], "Nova")
        written = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(written["agent_display_name"], "Nova")

        boot = self.client.get("/api/v1/config")
        self.assertEqual(boot.status_code, 200)
        self.assertEqual(boot.json()["cortex_initial_selection"]["display_name"], "Lynx")
        self.assertEqual(boot.json()["cortex_initial_selection"]["agent"], "apex")

        invalid = self.client.patch(
            "/api/v1/settings",
            json={"agent_display_name": "x" * 81},
        )
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(
            json.loads(self.local_path.read_text(encoding="utf-8"))["agent_display_name"],
            "Nova",
        )


if __name__ == "__main__":
    unittest.main()
