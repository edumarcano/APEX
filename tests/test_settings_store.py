"""Regression coverage for persisted singular APEX Agent settings."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pydantic import ValidationError

from core.config import CORTEX_CONVERSATIONS_ARCHIVED_RETENTION_DAYS
from core.settings.models import (
    AgentSettingsPatch,
    CloudSettingsPatch,
    FeaturesPatch,
    SettingsPatch,
)
from core.settings.normalize import NormalizationIssues, normalize_layer
from core.settings.store import RuntimeSettingsStore, SettingsPersistenceError


def _write_json(path: Path, payload: dict[str, object]) -> None:
    path.write_text(json.dumps(payload) + "\n", encoding="utf-8")


class SettingsStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(prefix="apex_settings_")
        self.addCleanup(self._temp_dir.cleanup)
        root = Path(self._temp_dir.name)
        self.config_path = root / "config.json"
        self.local_path = root / "config.local.json"
        _write_json(self.config_path, {"ask_apex": {"enabled": True}})

    def _store(self) -> RuntimeSettingsStore:
        return RuntimeSettingsStore(
            config_path=self.config_path,
            local_config_path=self.local_path,
        )

    def test_shipped_settings_require_calendar_and_project_opt_in(self) -> None:
        store = RuntimeSettingsStore(
            config_path=Path(__file__).resolve().parents[1] / "config.json",
            local_config_path=self.local_path,
        )
        snapshot = store.get_snapshot()
        self.assertFalse(snapshot.features.calendar)
        self.assertFalse(snapshot.ask_apex.allow_project_cloud)
        self.assertFalse(snapshot.ask_apex.allow_project_search)

    def test_selected_model_effort_takes_precedence_over_shipped_last_model(self) -> None:
        _write_json(self.local_path, {"ask_apex": {
            "selected_model": "openai/gpt-6-luna", "cloud": {"effort": "none"},
        }})
        store = RuntimeSettingsStore(
            config_path=Path(__file__).resolve().parents[1] / "config.json",
            local_config_path=self.local_path,
        )
        self.assertEqual(store.get_snapshot().ask_apex.cloud.effort, "none")

    def test_shipped_ember_default_preserves_explicit_glm_on_reload(self) -> None:
        store = RuntimeSettingsStore(
            config_path=Path(__file__).resolve().parents[1] / "config.json",
            local_config_path=self.local_path,
        )
        fresh = store.get_snapshot().ask_apex
        self.assertEqual(fresh.selected_model, "meta/muse-ember-1.1")
        self.assertEqual(fresh.cloud.last_model, fresh.selected_model)
        self.assertEqual(fresh.cloud.effort, "low")

        glm = "z-ai/glm-5.3-flash"
        _write_json(self.local_path, {"ask_apex": {"selected_model": glm, "cloud": {"last_model": glm}}})
        store.reload()
        saved = store.get_snapshot().ask_apex
        self.assertEqual(saved.selected_model, glm)
        self.assertEqual(saved.cloud.last_model, glm)

    def test_saved_flash_selection_stays_on_google_ai_studio(self) -> None:
        flash = "gemini-3.7-flash"
        _write_json(self.local_path, {"ask_apex": {
            "selected_model": flash,
            "cloud": {"last_model": flash, "effort": "high"},
        }})
        settings = self._store().get_snapshot().ask_apex
        self.assertEqual(settings.selected_model, "gemini-helium")
        self.assertEqual(settings.cloud.last_model, "gemini-helium")
        self.assertEqual(settings.cloud.effort, "high")

    def test_fresh_settings_use_apex_and_the_default_cloud_model(self) -> None:
        settings = self._store().get_snapshot().ask_apex

        self.assertEqual(settings.selected_model, "meta/muse-ember-1.1")
        self.assertEqual(settings.cloud.effort, "low")

    def test_ui_experience_defaults_and_persists_across_reload(self) -> None:
        store = self._store()
        self.assertEqual(store.get_snapshot().ui.experience, "portfolio")
        updated = store.apply_patch(SettingsPatch.model_validate({
            "ui": {"experience": "classic"},
        }))
        self.assertEqual(updated.ui.experience, "classic")
        self.assertEqual(
            json.loads(self.local_path.read_text(encoding="utf-8"))["ui"],
            {"experience": "classic"},
        )
        self.assertEqual(self._store().get_snapshot().ui.experience, "classic")
        store.apply_patch(SettingsPatch.model_validate({"features": {"market": True}}))
        self.assertEqual(store.reload().ui.experience, "classic")
        store.apply_patch(SettingsPatch.model_validate({"ui": {"experience": "portfolio"}}))
        self.assertEqual(self._store().get_snapshot().ui.experience, "portfolio")

    def test_route_preferences_survive_independent_changes_and_restart(self):
        store = self._store()
        for patch in ({"focus_speed": "slow", "remember_spotlight": True},
                      {"deck_speed": "cinematic", "use_last_model": False}, {"reduced_motion": True}):
            store.apply_patch(SettingsPatch.model_validate({"ui": patch}))
        ui = self._store().get_snapshot().ui
        self.assertEqual((ui.focus_speed, ui.deck_speed, ui.switch_speed), ("slow", "cinematic", "cinematic"))
        self.assertTrue(ui.reduced_motion and ui.remember_spotlight)
        self.assertFalse(ui.use_last_model)
        with self.assertRaises(ValueError):
            SettingsPatch.model_validate({"ui": {"return_speed": "instant"}})

    def test_layout_patches_preserve_profile_and_inherited_preferences(self) -> None:
        _write_json(self.config_path, {"ui": {"project_layout": {"library_width": 44}}})
        _write_json(self.local_path, {"ui": {"experience": "portfolio"}})
        store = self._store()
        for patch in ({"desk_width": 51.5}, {"desk_collapsed": False, "library_view": "table"}):
            store.apply_patch(SettingsPatch.model_validate({"ui": {"project_layout": patch}}))

        ui = self._store().get_snapshot().ui
        self.assertEqual(ui.experience, "portfolio")
        self.assertEqual(ui.project_layout.library_width, 44)
        self.assertEqual(ui.project_layout.desk_width, 51.5)
        self.assertFalse(ui.project_layout.desk_collapsed)
        self.assertEqual(ui.project_layout.library_view, "table")
        local = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertNotIn("library_width", local["ui"]["project_layout"])

    def test_ui_experience_rejects_invalid_patch_and_local_override(self) -> None:
        for ui in ({"experience": "unknown"}, {"experience": 1}, {"unknown": True}):
            with self.subTest(ui=ui), self.assertRaises(ValidationError):
                SettingsPatch.model_validate({"ui": ui})
        _write_json(self.config_path, {"ui": {"experience": "portfolio"}})
        _write_json(self.local_path, {"ui": {"experience": "unknown"}})
        store = self._store()
        self.assertFalse(store.local_override_active)
        self.assertEqual(store.get_snapshot().ui.experience, "portfolio")
        self.assertIn("ui.experience", store.load_warning or "")

    def test_desktop_preferences_default_false_and_round_trip_in_local_override(self) -> None:
        store = self._store()
        self.assertFalse(store.get_snapshot().desktop.launch_on_startup)
        self.assertFalse(store.get_snapshot().desktop.completion_notifications)

        updated = store.apply_patch(SettingsPatch.model_validate({
            "desktop": {
                "launch_on_startup": True,
                "completion_notifications": True,
            }
        }))
        self.assertTrue(updated.desktop.launch_on_startup)
        self.assertTrue(updated.desktop.completion_notifications)
        self.assertEqual(
            json.loads(self.local_path.read_text(encoding="utf-8"))["desktop"],
            {"launch_on_startup": True, "completion_notifications": True},
        )
        store.apply_patch(SettingsPatch.model_validate({"desktop": {"scheduled_notifications": True}}))
        restored = self._store().get_snapshot().desktop
        self.assertTrue(restored.completion_notifications)
        self.assertTrue(restored.scheduled_notifications)

    def test_desktop_preferences_require_real_booleans_and_known_fields(self) -> None:
        for value in (
            {"desktop": {"launch_on_startup": 1}},
            {"desktop": {"completion_notifications": "true"}},
            {"desktop": {"unknown": False}},
        ):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                SettingsPatch.model_validate(value)

    def test_malformed_local_desktop_preferences_fail_closed(self) -> None:
        _write_json(self.local_path, {"desktop": {"launch_on_startup": "yes"}})
        store = self._store()

        self.assertFalse(store.local_override_active)
        self.assertFalse(store.get_snapshot().desktop.launch_on_startup)
        self.assertFalse(store.get_snapshot().desktop.completion_notifications)
        self.assertIn("desktop.launch_on_startup", store.load_warning or "")

    def test_operator_config_layer_survives_reload_and_unrelated_runtime_patch(self) -> None:
        root = self._temp_root()
        defaults = root / "resources" / "config.json"
        operator = root / "profile" / "config.json"
        local = root / "profile" / "config.local.json"
        defaults.parent.mkdir(parents=True)
        operator.parent.mkdir(parents=True)
        _write_json(defaults, {"features": {"weather": False, "sports": False}})
        _write_json(operator, {"features": {"weather": True}})
        store = RuntimeSettingsStore(
            config_path=defaults,
            operator_config_path=operator,
            local_config_path=local,
        )

        self.assertTrue(store.get_snapshot().features.weather)
        self.assertTrue(store.reload().features.weather)
        patched = store.apply_patch(
            SettingsPatch.model_validate({"features": {"sports": True}})
        )
        self.assertTrue(patched.features.weather)
        self.assertTrue(patched.features.sports)

    def test_retired_news_feature_in_disk_config_is_ignored_without_losing_preferences(self) -> None:
        _write_json(self.config_path, {
            "features": {
                "weather": True,
                "sports": True,
                "news": True,
                "email": True,
                "calendar": False,
                "market": True,
            },
            "ask_apex": {"enabled": True},
        })
        store = self._store()

        loaded = store.get_snapshot().features
        self.assertTrue(loaded.weather)
        self.assertTrue(loaded.sports)
        self.assertFalse(hasattr(loaded, "email"))
        self.assertTrue(loaded.market)
        self.assertFalse(loaded.calendar)
        self.assertFalse(hasattr(loaded, "news"))

        updated = store.apply_patch(
            SettingsPatch.model_validate({"features": {"weather": False}})
        ).features
        self.assertFalse(updated.weather)
        self.assertTrue(updated.sports)
        self.assertFalse(hasattr(updated, "email"))
        self.assertTrue(updated.market)
        self.assertFalse(updated.calendar)
        self.assertFalse(hasattr(updated, "news"))

    def test_retired_choices_remain_unselected_after_unrelated_write_and_restart(self) -> None:
        for model in ("gemma-4-E2B-Q4_K_M.gguf", "unknown", None, []):
            for consent in (False, True):
                with self.subTest(model=model, consent=consent):
                    _write_json(self.local_path, {
                        "llama_cpp": {"managed": True, "host": []},
                        "user_designation": "Operator",
                        "ask_apex": {
                            "selected_model": model,
                            "local": {"personal_context_enabled": True, "context_window": []},
                            "cloud": {"personal_context_enabled": consent, "effort": "high"},
                        },
                    })
                    store = self._store()
                    self.assertIsNone(store.get_snapshot().ask_apex.selected_model)
                    store.apply_patch(SettingsPatch(ask_apex=AgentSettingsPatch(enabled=False)))
                    written = json.loads(self.local_path.read_text(encoding="utf-8"))
                    self.assertIsNone(written["ask_apex"]["selected_model"])
                    snapshot = self._store().get_snapshot()
                    self.assertEqual(snapshot.user_designation, "Operator")
                    self.assertIsNone(snapshot.ask_apex.selected_model)
                    self.assertEqual(snapshot.ask_apex.cloud.personal_context_enabled, consent)
                    self.assertEqual(snapshot.ask_apex.cloud.effort, "high")

    def test_operator_selection_and_inherited_cloud_effort_survive_invalid_local_fields(self) -> None:
        operator = self.config_path.with_name("operator.json")
        _write_json(operator, {
            "llama_cpp": "invalid",
            "ask_apex": {
                "selected_model": "retired",
                "cloud": {"last_model": "openai/gpt-6-luna", "personal_context_enabled": True},
            },
        })
        _write_json(self.local_path, {"ask_apex": {"cloud": {"effort": "none"}, "local": []}})
        store = RuntimeSettingsStore(
            config_path=self.config_path, operator_config_path=operator, local_config_path=self.local_path,
        )
        store.apply_patch(SettingsPatch(ask_apex=AgentSettingsPatch(enabled=False)))
        agent = store.reload().ask_apex
        self.assertIsNone(agent.selected_model)
        self.assertEqual(agent.cloud.effort, "none")
        self.assertTrue(agent.cloud.personal_context_enabled)

    def test_explicit_null_patch_clears_the_default(self) -> None:
        self._store().apply_patch(SettingsPatch(ask_apex=AgentSettingsPatch(selected_model=None)))
        self.assertIsNone(self._store().get_snapshot().ask_apex.selected_model)

    def test_cloud_controls_persist(self) -> None:
        settings = self._store().apply_patch(
            SettingsPatch(
                ask_apex=AgentSettingsPatch(
                    cloud=CloudSettingsPatch(effort="high", personal_context_enabled=True),
                )
            )
        ).ask_apex

        self.assertEqual(settings.cloud.effort, "high")
        self.assertTrue(settings.cloud.personal_context_enabled)

    def test_activity_report_folder_settings_persist_only_in_the_local_layer(self) -> None:
        folder = self._temp_root() / "synced reports"
        settings = self._store().apply_patch(SettingsPatch.model_validate({
            "activity_report_folder": {
                "enabled": True,
                "folder_path": str(folder),
            },
        }))

        self.assertTrue(settings.activity_report_folder.enabled)
        self.assertEqual(settings.activity_report_folder.folder_path, str(folder))
        local = json.loads(self.local_path.read_text(encoding="utf-8"))
        tracked = json.loads(self.config_path.read_text(encoding="utf-8"))
        self.assertEqual(local["activity_report_folder"], {
            "enabled": True,
            "folder_path": str(folder),
        })
        self.assertNotIn("activity_report_folder", tracked)

    def test_activity_report_folder_rejects_relative_paths_and_ignores_tracked_values(self) -> None:
        with self.assertRaises(ValidationError):
            SettingsPatch.model_validate({"activity_report_folder": {"folder_path": "relative"}})

        _write_json(self.config_path, {
            "activity_report_folder": {"enabled": True, "folder_path": str(self.config_path.parent), },
        })
        settings = self._store().get_snapshot().activity_report_folder
        self.assertFalse(settings.enabled)
        self.assertEqual(settings.folder_path, "")

    def test_report_folder_rejects_client_id_field(self) -> None:
        folder = self._temp_root() / "legacy report folder"
        original = {
            "activity_report_folder": {
                "enabled": True,
                "folder_path": str(folder),
                "client_id": "grok-bot",
            },
            "microsoft_todo": {"reminder_list_id": "personal"},
        }
        _write_json(self.local_path, original)

        store = self._store()
        snapshot = store.get_snapshot()
        self.assertTrue(snapshot.activity_report_folder.enabled)
        self.assertEqual(snapshot.activity_report_folder.folder_path, str(folder))
        self.assertIsNotNone(store.load_warning)
        self.assertEqual(json.loads(self.local_path.read_text(encoding="utf-8")), original)

        store.apply_patch(SettingsPatch(user_designation="Operator"))
        saved = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(
            saved["activity_report_folder"],
            {"enabled": True, "folder_path": str(folder), "client_id": "grok-bot"},
        )
        self.assertEqual(saved["microsoft_todo"], {"reminder_list_id": "personal"})

    def test_agent_display_name_is_local_only_and_validated(self) -> None:
        _write_json(self.config_path, {"agent_display_name": "Tracked"})
        store = self._store()
        self.assertEqual(store.get_snapshot().agent_display_name, "")

        _write_json(self.local_path, {"agent_display_name": "  Nova  Agent  "})
        store = self._store()
        self.assertEqual(store.get_snapshot().agent_display_name, "Nova Agent")

        store.apply_patch(SettingsPatch(agent_display_name=""))
        saved = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["agent_display_name"], "")

        _write_json(self.local_path, {"agent_display_name": "x" * 81})
        store = self._store()
        self.assertFalse(store.local_override_active)
        self.assertIn("agent_display_name", store.load_warning or "")

        with self.assertRaises(ValidationError):
            SettingsPatch.model_validate({"agent_display_name": "x" * 81})

    def _temp_root(self) -> Path:
        return self.config_path.parent

    def test_invalid_models_are_rejected_at_the_patch_boundary(self) -> None:
        with self.assertRaises(ValidationError):
            SettingsPatch.model_validate(
                {"ask_apex": {"selected_model": "not-a-model"}}
            )
        with self.assertRaises(ValidationError):
            SettingsPatch.model_validate(
                {"ask_apex": {"cloud": {"last_model": "gemma-4-E2B-Q4_K_M.gguf"}}}
            )

    def test_stale_local_agent_settings_are_ignored_without_rewriting_the_file(self) -> None:
        _write_json(
            self.local_path,
            {
                "ask_apex": {
                    "obsolete_agent": "retired",
                },
            },
        )

        store = self._store()
        settings = store.get_snapshot().ask_apex

        self.assertFalse(store.local_override_active)
        self.assertEqual(settings.selected_model, "meta/muse-ember-1.1")
        self.assertIn("obsolete_agent", store.load_warning or "")
        self.assertEqual(
            json.loads(self.local_path.read_text(encoding="utf-8")),
            {"ask_apex": {"obsolete_agent": "retired"}},
        )

    def test_legacy_briefing_preferences_are_inert_and_not_mapped(self) -> None:
        original = {
            "briefing": {"default_mode": "structured", "model_id": "old/model"},
            "ask_apex": {"selected_model": "openai/gpt-6-luna"},
        }
        _write_json(self.local_path, original)

        store = self._store()
        settings = store.get_snapshot()

        self.assertEqual(settings.ask_apex.selected_model, "openai/gpt-6-luna")
        self.assertFalse(hasattr(settings, "briefing"))
        self.assertEqual(json.loads(self.local_path.read_text(encoding="utf-8")), original)

        store.apply_patch(SettingsPatch(user_designation="Operator"))
        saved = json.loads(self.local_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["briefing"], original["briefing"])
        self.assertEqual(saved["user_designation"], "Operator")

    def test_legacy_restrictions_survive_repair_without_becoming_editable(self) -> None:
        profiles = {
            "custom_profiles": [{"id": "desk", "name": "Desk", "tool_names": ["get_project_desk"]}],
            "default_profile_by_runtime": {"cloud": "desk"},
        }
        _write_json(self.local_path, {"tool_profiles": profiles, "ask_apex": "invalid"})
        store = self._store()
        self.assertEqual(store.get_snapshot().tool_profiles.default_profile_by_runtime, {"cloud": "desk"})
        store.apply_patch(SettingsPatch(user_designation="Operator"))
        snapshot = store.reload()
        self.assertEqual(snapshot.tool_profiles.custom_profiles[0].tool_names, ("get_project_desk",))
        self.assertNotIn("tool_profiles", snapshot.model_dump())
        self.assertEqual(json.loads(self.local_path.read_text())["tool_profiles"], profiles)

    def test_malformed_cloud_profile_cannot_restore_all_tools(self) -> None:
        _write_json(self.local_path, {"tool_profiles": {"default_profile_by_runtime": {"cloud": ""}}})
        self.assertEqual(self._store().get_snapshot().tool_profiles.default_profile_by_runtime, {"cloud": "no_tools"})

    def test_legacy_agent_tool_defaults_are_not_used_as_runtime_defaults(self) -> None:
        _write_json(self.local_path, {
            "tool_profiles": {"default_profile_by_agent": {"apex": "custom"}},
        })

        settings = self._store().get_snapshot().tool_profiles

        self.assertEqual(settings.default_profile_by_runtime, {})
        self.assertTrue(self._store().local_override_active)

    def test_unsupported_engine_uses_the_normal_invalid_engine_path(self) -> None:
        issues = NormalizationIssues()
        normalized = normalize_layer(
            {"tts_settings": {"primary_tts": "unsupported"}},
            layer_name="config.local.json",
            issues=issues,
        )

        self.assertNotIn("tts_settings", normalized)
        self.assertTrue(any("not a valid engine" in item for item in issues.errors))

    def test_persistence_failure_keeps_the_published_snapshot_unchanged(self) -> None:
        store = self._store()
        before = store.get_snapshot()
        with mock.patch("os.replace", side_effect=PermissionError("locked")):
            with self.assertRaises(SettingsPersistenceError):
                store.apply_patch(SettingsPatch(features=FeaturesPatch(sports=True)))

        self.assertEqual(store.get_snapshot(), before)


class ConversationRetentionConfigTests(unittest.TestCase):
    def test_default_retention_is_thirty_days(self) -> None:
        self.assertEqual(CORTEX_CONVERSATIONS_ARCHIVED_RETENTION_DAYS, 30)

    def test_retention_config_is_not_treated_as_an_unknown_editable_setting(self) -> None:
        issues = NormalizationIssues()

        normalized = normalize_layer(
            {"cortex_conversations": {"archived_retention_days": 30}},
            layer_name="config.json",
            issues=issues,
        )

        self.assertEqual(normalized, {})
        self.assertEqual(issues.warnings, [])


if __name__ == "__main__":
    unittest.main()
