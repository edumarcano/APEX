"""Agent catalog and dormant speech runtime behavior."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from core.api.routers.cortex import cortex_agent
from core.agent.providers.cloud_verification import clear_cloud_status_cache
from core.settings.models import SettingsPatch
from core.settings.store import RuntimeSettingsStore, reset_settings_store_for_tests


def _write_json(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


class CortexAgentCatalogTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_cloud_status_cache()
        self.addCleanup(clear_cloud_status_cache)
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self.config_path = root / "config.json"
        self.local_path = root / "config.local.json"
        _write_json(
            self.config_path,
            {
                "features": {
                    "weather": True,
                    "sports": True,
                    "email": True,
                    "calendar": True,
                    "market": False,
                },
                "modules": {"f1": True, "football": False},
                "ask_apex": {
                    "enabled": True,
                    "selected_model": "qwen3:1.7b",
                    "cloud": {
                        "last_model": "gpt-5.6-luna",
                        "effort": "low",
                    },
                    "local": {
                        "last_model": "qwen3:1.7b",
                        "reasoning_mode": "none",
                    },
                },
                "ollama": {"enabled": True},
                "tts_settings": {"primary_tts": "pyttsx3", "voice_gender": "male"},
            },
        )
        reset_settings_store_for_tests()
        self.store = RuntimeSettingsStore(
            config_path=self.config_path,
            local_config_path=self.local_path,
        )
        self._store_patch = mock.patch(
            "core.settings.get_settings_store",
            return_value=self.store,
        )
        self._cortex_store_patch = mock.patch(
            "core.api.routers.cortex.get_settings_store",
            return_value=self.store,
        )
        self._store_patch.start()
        self._cortex_store_patch.start()
        self.addCleanup(self._store_patch.stop)
        self.addCleanup(self._cortex_store_patch.stop)
        self.addCleanup(reset_settings_store_for_tests)
        self.addCleanup(self._tmp.cleanup)

    def test_cortex_agent_uses_saved_display_name(self) -> None:
        self.store.apply_patch(SettingsPatch(agent_display_name="Nova"))
        response = cortex_agent()
        self.assertEqual(response.key, "apex")
        self.assertEqual(response.display_name, "Nova")


class TrySpeakLockTests(unittest.TestCase):
    def setUp(self) -> None:
        from core import speaker

        speaker._CANCEL_EVENT.clear()
        self.addCleanup(speaker._CANCEL_EVENT.clear)

    def test_route_reports_terminal_engine_after_google_fallback(self) -> None:
        from core import speaker

        with (
            mock.patch.object(speaker, "chunk_text", return_value=["Fallback test"]),
            mock.patch.object(speaker, "_speak_streamed", side_effect=RuntimeError("boom")),
            mock.patch.object(speaker, "_speak_pyttsx3_local", return_value=True),
        ):
            resolved = speaker._route_tts_playback(  # noqa: SLF001
                "Fallback test", "google", gender="female"
            )

        self.assertEqual(resolved, "pyttsx3")

    def test_route_reports_kokoro_when_primary_completes(self) -> None:
        from core import speaker

        with (
            mock.patch.object(
                speaker, "_admit_kokoro", return_value=(True, None, False)
            ),
            mock.patch.object(speaker, "chunk_text", return_value=["Local test"]),
            mock.patch.object(speaker, "_speak_streamed", return_value=True),
        ):
            resolved = speaker._route_tts_playback(  # noqa: SLF001
                "Local test", "kokoro", gender="female"
            )

        self.assertEqual(resolved, "kokoro")

    def test_try_speak_returns_none_when_lock_held(self) -> None:
        from core import speaker

        held = threading.Event()
        release = threading.Event()

        def holder() -> None:
            with speaker._SPEAK_LOCK:  # noqa: SLF001
                held.set()
                release.wait(timeout=2)

        thread = threading.Thread(target=holder)
        thread.start()
        self.assertTrue(held.wait(timeout=2))
        try:
            self.assertIsNone(speaker.try_speak("blocked"))
        finally:
            release.set()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
