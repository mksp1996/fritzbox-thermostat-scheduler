import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location(
    "telemetry", Path(__file__).resolve().parents[1] /
    "custom_components/fritzbox_thermostat_scheduler/telemetry.py"
)
telemetry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(telemetry)


class TelemetryTests(unittest.TestCase):
    def setUp(self):
        self.raw = {
            "UID": "device-1", "deviceUid": "device",
            "interfaces": {
                "temperatureInterface": {"state": "valid", "celsius": 20.5},
                "thermostatInterface": {
                    "state": "valid",
                    "setPointTemperature": {"mode": "temperature", "celsius": 22.0},
                    "nextChange": {"changeTime": 1900000000, "temperatureChange": {"celsius": 16.0}},
                    "boost": {"enabled": False}, "windowOpenMode": {"enabled": True},
                }
            },
        }
        self.devices = telemetry.device_index([{
            "UID": "device", "unitUids": ["device-1"], "productName": "FRITZ!DECT 302",
            "batteryState": "known", "batteryValue": 10, "isBatteryLow": True,
            "isConnected": True,
        }])

    def test_live_and_physical_device_values(self):
        data = telemetry.live_telemetry(self.raw, {}, self.devices)
        self.assertEqual(data["current_temperature"], 20.5)
        self.assertEqual(data["set_point_temperature"], 22.0)
        self.assertEqual(data["battery_percent"], 10)
        self.assertTrue(data["battery_low"])
        self.assertTrue(data["connected"])
        self.assertEqual(data["next_change_time"], 1900000000)
        self.assertEqual(data["next_change_temperature"], 16.0)
        self.assertTrue(data["window_open_active"])
        self.assertFalse(data["boost_active"])

    def test_detail_and_config_precedence(self):
        detail = {"interfaces": {"thermostatInterface": {
            "setPointTemperature": {"celsius": 19.5}, "comfortTemperature": {"celsius": 21}
        }}}
        config = {"interfaces": {"thermostatInterface": {
            "comfortTemperature": {"celsius": 23}, "reducedTemperature": {"celsius": 16}
        }}}
        merged = telemetry.thermostat_interface(self.raw, detail, config)
        self.assertEqual(telemetry.temperature(merged["comfortTemperature"]), 23)
        self.assertEqual(telemetry.temperature(merged["reducedTemperature"]), 16)
        self.assertEqual(telemetry.live_telemetry(self.raw, detail, self.devices)["set_point_temperature"], 19.5)

    def test_group_disconnected_and_invalid_values(self):
        self.assertIsNone(telemetry.live_telemetry(
            {**self.raw, "isGroupUnit": True}, {}, self.devices)["battery_percent"])
        data = telemetry.live_telemetry(self.raw, {"isConnected": False}, self.devices)
        self.assertIsNone(data["current_temperature"])
        self.assertIsNone(data["set_point_temperature"])
        self.assertIsNone(data["battery_percent"])
        for value in ({"celsius": "bad"}, {"celsius": float("nan")}, {"celsius": 25, "state": "invalid"}, {"celsius": 28, "mode": "off"}):
            self.assertIsNone(telemetry.temperature(value))

    def test_no_guessing_device_identity_or_battery(self):
        data = telemetry.live_telemetry({"UID": "unknown"}, {}, self.devices)
        self.assertIsNone(data["battery_percent"])
        self.assertIsNone(data["connected"])
        self.assertIsNone(data["current_temperature"])

    def test_zero_battery_is_real_and_not_missing(self):
        devices = telemetry.device_index([{"UID": "device", "batteryState": "known", "batteryValue": 0}])
        self.assertEqual(telemetry.live_telemetry(self.raw, {}, devices)["battery_percent"], 0)

if __name__ == "__main__":
    unittest.main()
