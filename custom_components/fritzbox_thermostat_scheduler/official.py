"""Resolve official FRITZ!SmartHome entities by identity or unique exact name."""
from __future__ import annotations

import math
import re
import unicodedata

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


def normalize_name(value):
    """Match complete names, ignoring formatting and the scheduler's suffix."""
    value = unicodedata.normalize("NFKD", str(value or "").casefold())
    value = "".join(c for c in value if not unicodedata.combining(c))
    value = re.sub(r"[\W_]+", " ", value).strip()
    return re.sub(r"(?:^| )heizplan$", "", value).strip()


def resolve_entities(unit, entries, aliases=None):
    """Prefer AIN, then match the complete name of a unique official climate.

    Never match a group's parent UID or use a partial name.
    Ambiguous identity or name matches are deliberately rejected.
    """
    entries = [e for e in entries if e.platform == DOMAIN]
    climate = [e for e in entries if e.entity_id.startswith("climate.")]
    candidates = [unit.get("ain"), unit.get("AIN"), unit.get("uid"), unit.get("UID")]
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
        name = normalize_name(unit.get("name"))
        if not name:
            return {}
        found = []
        for e in climate:
            names = [
                getattr(e, "name", None),
                getattr(e, "original_name", None),
                e.entity_id.split(".", 1)[1],
                *(aliases or {}).get(e.entity_id, ()),
            ]
            keys = {normalize_name(value) for value in names}
            # HA may append its translated climate entity name to the device.
            keys |= {key.removesuffix(" thermostat") for key in keys if key.endswith(" thermostat")}
            if name in keys:
                found.append(e)
        if len(found) != 1:
            return {}
        match = found[0]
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
    from homeassistant.helpers import device_registry as dr, entity_registry as er

    entries = list(er.async_get(hass).entities.values())
    devices = dr.async_get(hass)
    aliases = {}
    for entry in entries:
        if entry.platform != DOMAIN or not entry.entity_id.startswith("climate."):
            continue
        state = hass.states.get(entry.entity_id)
        device = devices.async_get(entry.device_id) if entry.device_id else None
        aliases[entry.entity_id] = [
            state.attributes.get("friendly_name") if state else None,
            # For groups use the climate entity's own name, not a parent device name.
            *((
                getattr(device, "name", None),
                getattr(device, "name_by_user", None),
            ) if unit.get("isGroupUnit") is not True else ()),
        ]
    return resolve_entities(unit, entries, aliases)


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
