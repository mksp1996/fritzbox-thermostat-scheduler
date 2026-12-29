import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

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
    def test_no_partial_name_and_no_group_parent_match(self):
        self.assertEqual(official.resolve_entities({"name":"rename","uid":"unknown"},self.entries),{})
        self.assertEqual(official.resolve_entities({"uid":"group","deviceUid":"123456789","isGroupUnit":True},self.entries),{})
    def test_ambiguous_climate(self):
        self.assertEqual(official.resolve_entities({"ain":"123456789"},self.entries+[entry("climate.duplicate","123456789",config="other")]),{})
    def test_actual_ain_takes_precedence(self):
        extra=entry("climate.unit","123456789-1",device="unit")
        self.assertEqual(official.resolve_entities({"ain":"123456789-1","deviceUid":"123456789"},self.entries+[extra]),{"climate":"climate.unit"})
    def test_heizplan_suffix_matches_official_friendly_name(self):
        target=entry("climate.renamed","AHA-111",device="living")
        comfort=entry("sensor.official_comfort","AHA-111_comfort_temperature",device="living")
        unit={"uid":"REST-uuid","name":"Heizung 1 Wohnzimmer Heizplan"}
        aliases={target.entity_id:["Heizung 1 Wohnzimmer"]}
        self.assertEqual(official.resolve_entities(unit,[target,comfort],aliases),
                         {"climate":target.entity_id,"comfort":comfort.entity_id})

    def test_exact_slug_and_suffix_only(self):
        target=entry("climate.heizung_2_wohnzimmer","AHA-222")
        self.assertEqual(official.resolve_entities({"name":"  HEIZUNG 2 Wohnzimmer  Heizplan "},[target]),{"climate":target.entity_id})
        self.assertEqual(official.resolve_entities({"name":"Wohnzimmer Heizplan"},[target]),{})
        self.assertEqual(official.resolve_entities({"name":"Heizplan Heizung 2 Wohnzimmer"},[target]),{})

    def test_duplicate_names_and_non_fritz_climate(self):
        a=entry("climate.a","AHA-1")
        b=entry("climate.b","AHA-2",config="other")
        other=entry("climate.heizung_bad","OTHER",platform="generic_thermostat")
        aliases={a.entity_id:["Heizung Bad"],b.entity_id:["Heizung Bad Thermostat"]}
        unit={"name":"Heizung Bad Heizplan"}
        self.assertEqual(official.resolve_entities(unit,[a,b,other],aliases),{})
        self.assertEqual(official.resolve_entities(unit,[other]),{})
        self.assertEqual(official.resolve_entities({**unit,"ain":"AHA-2"},[a,b,other],aliases),{"climate":b.entity_id})

    def test_group_can_match_own_exact_climate_name(self):
        group=entry("climate.wohnzimmer_gruppe","GROUP")
        parent=entry("climate.wohnzimmer","PARENT")
        unit={"uid":"REST-GROUP","deviceUid":"PARENT","isGroupUnit":True,"name":"Wohnzimmer Gruppe Heizplan"}
        self.assertEqual(official.resolve_entities(unit,[group,parent]),{"climate":group.entity_id})

    def test_live_registry_lookup_resolves_renamed_climate_and_sensors(self):
        target=entry("climate.renamed","AHA-111",device="living")
        comfort=entry("sensor.renamed_comfort","AHA-111_comfort_temperature",device="living")
        entries={e.entity_id:e for e in [target,comfort]}
        registry=SimpleNamespace(entities=entries)
        device=SimpleNamespace(name="Heizung 1 Wohnzimmer",name_by_user=None)
        devices=SimpleNamespace(async_get=lambda device_id:device)
        helpers=SimpleNamespace(
            entity_registry=SimpleNamespace(async_get=lambda hass:registry),
            device_registry=SimpleNamespace(async_get=lambda hass:devices))
        hass=SimpleNamespace(states={
            target.entity_id:SimpleNamespace(state="heat",attributes={"friendly_name":"Umbenannte Heizung","temperature":21}),
            comfort.entity_id:SimpleNamespace(state="21",attributes={})})
        with patch.dict("sys.modules",{"homeassistant":SimpleNamespace(helpers=helpers),"homeassistant.helpers":helpers}):
            unit={"name":"Heizung 1 Wohnzimmer Heizplan","uid":"REST-uuid"}
            self.assertEqual(official.entity_mapping(hass,unit),{"climate":target.entity_id,"comfort":comfort.entity_id})
            self.assertEqual(official.preset_values(hass,unit),{"comfort_temperature":21.0,"reduced_temperature":None})

    def test_missing_and_fahrenheit(self):
        hass=SimpleNamespace(states={"sensor.f":SimpleNamespace(state="68",attributes={"unit_of_measurement":"°F"}),"sensor.x":SimpleNamespace(state="unavailable",attributes={})})
        self.assertEqual(official.read_number(hass,"sensor.f"),20)
        self.assertIsNone(official.read_number(hass,"sensor.x"))
        self.assertIsNone(official.read_number(hass,"sensor.missing"))
