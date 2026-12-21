"""Google Calendar authentication paths follow the selected data profile."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


class CalendarRuntimePathTests(unittest.TestCase):
    def test_tool_catalog_checks_google_markers_from_selected_profile(self) -> None:
        from core.agent import tool_catalog

        with tempfile.TemporaryDirectory(prefix="apex-google-profile-") as temporary:
            root = Path(temporary) / "operator-data"
            paths = SimpleNamespace(
                google_credentials_path=root / "credentials.json",
                google_token_path=root / "token.json",
            )
            store = self.enterContext(patch("core.settings.get_settings_store"))
            store.return_value.get_snapshot.return_value.features.calendar = True
            with patch.object(tool_catalog, "get_runtime_paths", return_value=paths):
                available_without_markers = tool_catalog._native_availability("get_upcoming_calendar_events")

                root.mkdir(parents=True)
                paths.google_credentials_path.touch()
                paths.google_token_path.touch()
                available_with_markers = tool_catalog._native_availability("get_upcoming_calendar_events")

            self.assertFalse(available_without_markers[0])
            self.assertTrue(available_with_markers[0])
            self.assertEqual(
                {path.name for path in root.iterdir()},
                {"credentials.json", "token.json"},
            )


if __name__ == "__main__":
    unittest.main()
