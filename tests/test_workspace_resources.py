from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from core import scanner
from core.backend_host import ReminderWindow
from core.host.protocol import ControlEnvelope, ControlProtocolError, decode_frame, encode_envelope


class WorkspaceResourcesTests(unittest.TestCase):
    def test_profile_volume_and_missing_readings(self):
        with (patch("core.runtime_paths.get_runtime_paths", return_value=SimpleNamespace(data_root=Path("profile"))),
              patch.object(scanner.psutil, "disk_usage", return_value=SimpleNamespace(total=420, free=89)) as disk,
              patch.object(scanner.psutil, "cpu_percent", return_value=0),
              patch.object(scanner.psutil, "virtual_memory", side_effect=OSError)):
            result = scanner.workspace_resources()
            disk.assert_called_once_with("profile")
            self.assertEqual(result, {"cpu": 0, "ram": None, "disk": {"total": 420, "free": 89}})
            disk.side_effect = PermissionError
            self.assertIsNone(scanner.workspace_resources()["disk"])

    def test_reminders_only_cross_enabled_time_once(self):
        window = ReminderWindow()
        self.assertFalse(window.advance("production", 5, [4]))
        self.assertTrue(window.advance("production", 8, [6, 8, 10]))
        self.assertFalse(window.advance("production", 7, [6]))
        self.assertFalse(window.advance("production", 9, [8]))
        self.assertTrue(window.advance("production", 10, [10]))
        self.assertFalse(window.advance(None, 11, [11]))
        self.assertFalse(window.advance("production", 12, [11]))
        self.assertFalse(window.advance("sandbox", 14, [13]))
        self.assertFalse(ReminderWindow().advance("sandbox", 16, [15]))

    def test_reminder_frame_has_no_thought_content(self):
        payload = {"instance_id": str(uuid4())}
        event = ControlEnvelope(1, "scheduled_reminder", "reminder:1", payload)
        self.assertEqual(decode_frame(encode_envelope(event)).payload, payload)
        with self.assertRaises(ControlProtocolError):
            encode_envelope(ControlEnvelope(1, "scheduled_reminder", "reminder:1", {**payload, "text": "private"}))
