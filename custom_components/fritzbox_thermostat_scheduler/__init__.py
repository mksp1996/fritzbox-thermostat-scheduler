from __future__ import annotations

from datetime import timedelta
import logging
import voluptuous as vol

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import CoreState, EVENT_HOMEASSISTANT_STARTED, HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import FritzSmartHomeApi
from .const import DOMAIN, CONF_HOST, CONF_USERNAME, CONF_PASSWORD, SCAN_INTERVAL
from .frontend import async_register_frontend

_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.SENSOR, Platform.TEXT, Platform.NUMBER]


def _find_timer(obj):
    """Find timer object even if firmware wraps unit configuration."""
    if isinstance(obj, dict):
        timer = obj.get("timer")
        if isinstance(timer, dict) and (
            isinstance(timer.get("weekly"), list) or "timerMode" in timer
        ):
            return timer
        for value in obj.values():
            found = _find_timer(value)
            if found is not None:
                return found
    elif isinstance(obj, list):
        for value in obj:
            found = _find_timer(value)
            if found is not None:
                return found
    return {}


def _find_thermostat_interface(*objects):
    for obj in objects:
        if not isinstance(obj, dict):
            continue
        interfaces = obj.get("interfaces") or {}
        if isinstance(interfaces, dict) and isinstance(interfaces.get("thermostatInterface"), dict):
            return interfaces["thermostatInterface"]
    return {}


def _temp(interface, key):
    value = (interface.get(key) or {}).get("celsius")
    return float(value) if value is not None else None


def _unit_data(raw, detail=None, config=None):
    detail = detail or {}
    config = config or {}
    uid = str(raw.get("UID") or raw.get("unitUid") or detail.get("UID") or "")
    thermostat = _find_thermostat_interface(raw, detail, config)
    timer = _find_timer(detail) or _find_timer(config) or _find_timer(raw)
    timer_mode = str(
        timer.get("timerMode") or ("weekly" if timer.get("weekly") else "disabled")
    ).lower()
    entries = []
    weekly = timer.get("weekly", []) if timer_mode != "disabled" else []
    for point in weekly:
        if not isinstance(point, dict) or "time" not in point:
            continue
        preset = point.get("temperaturePreset")
        if preset == "comfort":
            temperature = _temp(thermostat, "comfortTemperature")
        elif preset == "reduced":
            temperature = _temp(thermostat, "reducedTemperature")
        else:
            temperature = (point.get("temperature") or {}).get("celsius")
        entries.append({
            "time": int(point["time"]),
            "temperature": float(temperature) if temperature is not None else None,
            "preset": preset,
        })
    merged = {**raw, **detail}
    return {
        **merged,
        "uid": uid,
        "weekly_entries": sorted(entries, key=lambda item: item["time"]),
        "timer": timer,
        "timer_mode": timer_mode,
        "set_point_temperature": _temp(thermostat, "setPointTemperature"),
        "comfort_temperature": _temp(thermostat, "comfortTemperature"),
        "reduced_temperature": _temp(thermostat, "reducedTemperature"),
        "thermostat_interface": thermostat,
    }


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Register the bundled Lovelace card once Home Assistant has started."""
    async def register_frontend(_event=None):
        try:
            await async_register_frontend(hass)
        except Exception:
            _LOGGER.exception("Could not register the FRITZ!Box dashboard card")

    if hass.state == CoreState.running:
        hass.async_create_task(register_frontend())
    else:
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, register_frontend)
    return True

async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    api = FritzSmartHomeApi(
        entry.data[CONF_HOST], entry.data[CONF_USERNAME], entry.data[CONF_PASSWORD]
    )

    async def update_data():
        try:
            overview = await api.async_overview()
            result = {}
            for raw in overview.get("units", []):
                interfaces = raw.get("interfaces") or {}
                unit_type = str(raw.get("unitType") or "").lower()
                if "thermostatInterface" not in interfaces and "thermostat" not in unit_type:
                    continue
                uid = str(raw.get("UID") or raw.get("unitUid") or "")
                if not uid:
                    continue
                # The per-unit overview contains timer.weekly on firmwares that omit it
                # from the overview collection. Configuration is fetched as a fallback.
                detail = await api.async_get_unit_overview(uid)
                config = await api.async_get_unit_config(uid)
                unit = _unit_data(raw, detail, config)
                result[uid] = unit
            return result
        except Exception as err:
            raise UpdateFailed(f"FRITZ!Box-Daten konnten nicht gelesen werden: {err}") from err

    coordinator = DataUpdateCoordinator(
        hass, _LOGGER, name=DOMAIN, update_method=update_data,
        update_interval=timedelta(seconds=SCAN_INTERVAL),
    )
    await coordinator.async_config_entry_first_refresh()

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = {
        "api": api, "coordinator": coordinator
    }

    async def write_entries(uid: str, entries: list[dict]):
        unit = coordinator.data.get(uid)
        if not unit:
            raise HomeAssistantError(f"Thermostat {uid} wurde nicht gefunden.")
        comfort = unit.get("comfort_temperature")
        reduced = unit.get("reduced_temperature")
        avm_entries = []
        for item in entries:
            preset = str(item.get("temperaturePreset", "")).lower()
            if preset not in ("comfort", "reduced"):
                if "temperature" not in item:
                    raise HomeAssistantError(
                        "Jeder Schaltpunkt benötigt temperaturePreset ('comfort'/'reduced') "
                        "oder eine passende temperature."
                    )
                temperature = float(item["temperature"])
                if comfort is not None and abs(temperature - comfort) < 0.26:
                    preset = "comfort"
                elif reduced is not None and abs(temperature - reduced) < 0.26:
                    preset = "reduced"
                else:
                    raise HomeAssistantError(
                        f"{temperature:g} °C ist weder Komfort ({comfort}) noch Absenkung "
                        f"({reduced}) °C. Bitte die Temperaturen am DECT 302 prüfen."
                    )
            avm_entries.append({"time": int(item["time"]), "temperaturePreset": preset})
        expected = sorted(
            (int(item["time"]), str(item["temperaturePreset"]))
            for item in avm_entries
        )
        if not avm_entries:
            if reduced is None:
                raise HomeAssistantError(
                    "Die Absenktemperatur konnte nicht gelesen werden. "
                    "Der leere Wochenplan wurde nicht gespeichert."
                )
            # AVM rejects a one-entry weekly schedule with the "reduced" preset.
            # An empty week is therefore represented as manual mode at the reduced
            # target temperature, with the weekly timer disabled.
            await api.async_disable_weekly_timer(uid)
            await api.async_set_target_temperature(uid, float(reduced))
        else:
            await api.async_set_weekly_timer(uid, avm_entries)
        await coordinator.async_request_refresh()

        # Verify the write by reading the schedule and setpoint back from the FRITZ!Box.
        refreshed = coordinator.data.get(uid, {})
        actual = sorted(
            (int(item["time"]), str(item.get("preset") or "").lower())
            for item in refreshed.get("weekly_entries", [])
            if item.get("preset") in ("comfort", "reduced")
        )
        if not avm_entries:
            actual_setpoint = refreshed.get("set_point_temperature")
            if (
                refreshed.get("timer_mode") != "disabled"
                or actual_setpoint is None
                or abs(float(actual_setpoint) - float(reduced)) > 0.26
            ):
                raise HomeAssistantError(
                    "Die leere Woche wurde nicht vollständig übernommen. "
                    "Bitte prüfen, ob der Wochen-Timer deaktiviert und die "
                    "Absenktemperatur als aktuelle Solltemperatur gesetzt wurde."
                )
        elif actual != expected:
            raise HomeAssistantError(
                "Der Wochenplan wurde an die FRITZ!Box gesendet, stimmt nach dem "
                "erneuten Auslesen aber nicht vollständig überein. Bitte Verbindung "
                "und Thermostat prüfen; der Plan wurde nicht als erfolgreich bestätigt."
            )

    hass.data[DOMAIN][entry.entry_id]["write_entries"] = write_entries
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    async def set_schedule(call: ServiceCall):
        try:
            await write_entries(call.data["unit_uid"], call.data["entries"])
        except Exception as err:
            raise HomeAssistantError(f"Zeitplan konnte nicht gespeichert werden: {err}") from err

    async def refresh_schedule(call: ServiceCall):
        await coordinator.async_request_refresh()

    hass.services.async_register(
        DOMAIN, "set_weekly_schedule", set_schedule,
        schema=vol.Schema({
            vol.Required("unit_uid"): str,
            vol.Required("entries"): [
                vol.Schema({
                    vol.Required("time"): vol.Coerce(int),
                    vol.Optional("temperature"): vol.Coerce(float),
                    vol.Optional("temperaturePreset"): vol.In(["comfort", "reduced"]),
                })
            ],
        }),
    )
    hass.services.async_register(
        DOMAIN, "refresh_schedule", refresh_schedule,
        schema=vol.Schema({vol.Optional("unit_uid"): str}),
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if ok:
        data = hass.data[DOMAIN].pop(entry.entry_id)
        await data["api"].async_close()
        if not hass.data[DOMAIN]:
            hass.services.async_remove(DOMAIN, "set_weekly_schedule")
            hass.services.async_remove(DOMAIN, "refresh_schedule")
    return ok
