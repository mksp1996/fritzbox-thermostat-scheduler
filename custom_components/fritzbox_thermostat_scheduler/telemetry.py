"""Read-only live data from the existing Smart Home REST overview response."""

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


def _boolean(value):
    return value if isinstance(value, bool) else None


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


def _uid(value):
    return str(value or "").strip().casefold()


def device_index(devices):
    """Index physical devices only by documented UID / unitUids references."""
    by_device, by_unit = {}, {}
    for value in devices if isinstance(devices, list) else []:
        device = _dict(value)
        if uid := _uid(device.get("UID") or device.get("uid")):
            by_device[uid] = device
        for uid in device.get("unitUids") or []:
            if key := _uid(uid):
                by_unit[key] = device
    return by_device, by_unit


def live_telemetry(raw, detail, devices):
    """No additional API requests; unavailable values stay None."""
    unit = {**raw, **detail}
    raw_interfaces = _dict(raw.get("interfaces"))
    detail_interfaces = _dict(detail.get("interfaces"))
    temp_interface = _dict(detail_interfaces.get(
        "temperatureInterface", raw_interfaces.get("temperatureInterface")
    ))
    live = {
        **_dict(raw_interfaces.get("thermostatInterface")),
        **_dict(detail_interfaces.get("thermostatInterface")),
    }
    by_device, by_unit = devices
    group = unit.get("isGroupUnit") is True
    device = {} if group else (
        by_device.get(_uid(unit.get("deviceUid")))
        or by_unit.get(_uid(unit.get("UID") or unit.get("unitUid")))
        or {}
    )
    connected = _boolean(unit.get("isConnected"))
    if connected is None:
        connected = _boolean(device.get("isConnected"))
    battery = None
    if device.get("batteryState") in (None, "known") and device.get("isBatteryPowered") is not False:
        battery = _number(device.get("batteryValue"))
        if battery is not None and not 0 <= battery <= 100:
            battery = None
    data = {
        "connected": connected,
        "is_group": group,
        "device_model": device.get("productName") or unit.get("productName"),
        "battery_percent": battery,
        "battery_low": _boolean(device.get("isBatteryLow")),
        "current_temperature": temperature(temp_interface),
        "set_point_temperature": None,
        "next_change_time": None,
        "next_change_temperature": None,
        "boost_active": None,
        "window_open_active": None,
        "holiday_active": None,
        "summer_active": None,
        "set_point_mode": None,
    }
    if connected is False:
        # Cached values from a disconnected thermostat are not live readings.
        data.update(battery_percent=None, battery_low=None, current_temperature=None)
        return data
    if live.get("state") not in (None, "valid"):
        return data
    target = _dict(live.get("setPointTemperature"))
    next_change = _dict(live.get("nextChange"))
    timestamp = _number(next_change.get("changeTime"))
    data.update(
        set_point_temperature=temperature(target),
        set_point_mode=target.get("mode"),
        next_change_time=int(timestamp) if timestamp is not None and timestamp > 0 else None,
        next_change_temperature=temperature(next_change.get("temperatureChange")),
        boost_active=_boolean(_dict(live.get("boost")).get("enabled")),
        window_open_active=_boolean(_dict(live.get("windowOpenMode")).get("enabled")),
        holiday_active=_boolean(live.get("isHolidayActive")),
        summer_active=_boolean(live.get("isSummertimeActive")),
    )
    return data
