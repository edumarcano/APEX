import unittest
from unittest import mock


class PowerStateTests(unittest.TestCase):
    def test_unknown_battery_sensor_is_not_battery(self) -> None:
        from core import scanner

        with mock.patch("core.scanner.psutil.sensors_battery", return_value=None):
            self.assertEqual(scanner.get_power_state(), "unknown")

    def test_on_battery_detected(self) -> None:
        from core import scanner

        battery = mock.Mock(power_plugged=False)
        with mock.patch("core.scanner.psutil.sensors_battery", return_value=battery):
            self.assertEqual(scanner.get_power_state(), "battery")


if __name__ == "__main__":
    unittest.main()
