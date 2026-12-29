"""Resolve FRITZ!SmartHome entities via registry identity, never names."""
from __future__ import annotations

import math

DOMAIN = "fritzbox"

# Official entity descriptions use <AIN>_<key>; the climate unique ID is AIN.
SENSORS = {
    "temperature": ("sensor", "temperature"),
    "comfort": ("sensor", "comfort_temperature"),
    "reduced": ("sensor", "eco_temperature"),
    "battery": ("sensor", "battery"),
    "battery_low": ("binary_sensor", "battery_low"),
    "next_time": ("sensor", "nextchange_time"),
    "next_temperature": ("sensor", "nextchange_temperature"),
    "next_preset": ("sensor", "nextchange_preset"),
    "scheduled_preset": ("sensor", "scheduled_preset"),
    "window": ("binary_sensor", "window_open"),
    "holiday": ("binary_sensor", "holiday_mode"),
    "summer": ("binary_sensor", "summer_mode"),
}


def normalize(value):
    return "".join(str(value or "").split()).casefold()


def resolve_entities(unit, entries):
    """Match AIN first; only use physical device UID as a last resort.

    Group units must never be associated with an individual member's AIN.
    Return no mapping when registry identity isn't unambiguous.
    """
    entries = [e for e in entries if e.platform == DOMAIN]
    climate = [e for e in entries if e.entity_id.startswith("climate.")]
    candidates = [unit.get("ain"), unit.get("uid")]
    if unit.get("isGroupUnit") is not True:
        candidates.append(unit.get("deviceUid"))
    match = None
    for candidate in candidates:
        key = normalize(candidate)
        if not key:
            continue
        found = [e for e in climate if normalize(e.unique_id) == key]
        if len(found) > 1:
            return {}
        if found:
            match = found[0]
            break
    if match is None:
        return {}
    result = {"climate": match.entity_id}
    for key, (domain, suffix) in SENSORS.items():
        siblings = [
            e for e in entries
            if e.entity_id.startswith(domain + ".")
            and e.config_entry_id == match.config_entry_id
            and e.device_id == match.device_id
            and normalize(e.unique_id) == normalize(f"{match.unique_id}_{suffix}")
        ]
        if len(siblings) == 1:
            result[key] = siblings[0].entity_id
    return result


def entity_mapping(hass, unit):
    from homeassistant.helpers import entity_registry as er
    return resolve_entities(unit, er.async_get(hass).entities.values())


def read_number(hass, entity_id):
    """HA's own state, not the REST API; normalize Fahrenheit to Celsius."""
    state = hass.states.get(entity_id) if entity_id else None
    if state is None:
        return None
    try:
        value = float(state.state)
    except (ValueError, TypeError):
        return None
    if not math.isfinite(value):
        return None
    if state.attributes.get("unit_of_measurement") == "°F":
        value = (value - 32) * 5 / 9
    return value


def preset_values(hass, unit):
    mapping = entity_mapping(hass, unit)
    return {
        "comfort_temperature": read_number(hass, mapping.get("comfort")),
        "reduced_temperature": read_number(hass, mapping.get("reduced")),
    }
