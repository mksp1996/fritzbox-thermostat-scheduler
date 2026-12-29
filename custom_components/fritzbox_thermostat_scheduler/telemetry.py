"""REST temperature parsing solely for schedule write verification."""

from __future__ import annotations

import math


def _dict(value):
    return value if isinstance(value, dict) else {}


def _number(value):
    if isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (ValueError, TypeError, OverflowError):
        return None
    return result if math.isfinite(result) else None


def temperature(value):
    """Celsius from a valid temperature object, never from off/on/unknown modes."""
    value = _dict(value)
    if value.get("state") not in (None, "valid") or value.get("mode") not in (
        None, "temperature"
    ):
        return None
    return _number(value.get("celsius"))


def thermostat_interface(raw, detail, config):
    """Combine API sections without losing configured presets to sparse live data."""
    def interface(obj):
        return _dict(_dict(obj.get("interfaces")).get("thermostatInterface"))

    settings, summary, live = map(interface, (config, raw, detail))
    combined = {**settings, **summary, **live}
    for key in ("comfortTemperature", "reducedTemperature"):
        if temperature(settings.get(key)) is not None:
            combined[key] = settings[key]
    return combined

