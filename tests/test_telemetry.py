import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

spec=importlib.util.spec_from_file_location("official",Path(__file__).resolve().parents[1]/"custom_components/fritzbox_thermostat_scheduler/official.py")
official=importlib.util.module_from_spec(spec)
spec.loader.exec_module(official)

def entry(entity_id, uid, platform="fritzbox", device="d", config="c"):
    return SimpleNamespace(entity_id=entity_id, unique_id=uid, platform=platform, device_id=device, config_entry_id=config)

class OfficialTests(unittest.TestCase):
    def setUp(self):
        self.entries=[entry("climate.renamed","12345 6789"),
                      entry("sensor.renamed_comfort","123456789_comfort_temperature"),
                      entry("sensor.battery","123456789_battery"),
                      entry("sensor.bad","123456789_eco_temperature",platform="other"),
                      entry("sensor.other","123456789_nextchange_time",device="wrong")]
    def test_exact_identity_rename_and_official_platform(self):
        self.assertEqual(official.resolve_entities({"uid":"123456789-1","deviceUid":"12345 6789"},self.entries),
                         {"climate":"climate.renamed","comfort":"sensor.renamed_comfort","battery":"sensor.battery"})
    def test_no_name_guess_and_no_group_parent_match(self):
        self.assertEqual(official.resolve_entities({"name":"renamed","uid":"unknown"},self.entries),{})
        self.assertEqual(official.resolve_entities({"uid":"group","deviceUid":"123456789","isGroupUnit":True},self.entries),{})
    def test_ambiguous_climate(self):
        self.assertEqual(official.resolve_entities({"ain":"123456789"},self.entries+[entry("climate.duplicate","123456789",config="other")]),{})
    def test_actual_ain_takes_precedence(self):
        extra=entry("climate.unit","123456789-1",device="unit")
        self.assertEqual(official.resolve_entities({"ain":"123456789-1","deviceUid":"123456789"},self.entries+[extra]),{"climate":"climate.unit"})
    def test_missing_and_fahrenheit(self):
        hass=SimpleNamespace(states={"sensor.f":SimpleNamespace(state="68",attributes={"unit_of_measurement":"°F"}),"sensor.x":SimpleNamespace(state="unavailable",attributes={})})
        self.assertEqual(official.read_number(hass,"sensor.f"),20)
        self.assertIsNone(official.read_number(hass,"sensor.x"))
        self.assertIsNone(official.read_number(hass,"sensor.missing"))
