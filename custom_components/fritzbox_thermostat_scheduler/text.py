from __future__ import annotations

import re

from homeassistant.components.text import TextEntity
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN

DAYS = ("Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag")
DAY_MINUTES = 1440
WEEK_MINUTES = 7 * DAY_MINUTES


def _entries_for_day(unit: dict, day_index: int) -> list[dict]:
    start = day_index * DAY_MINUTES
    end = start + DAY_MINUTES
    return [
        item for item in unit.get("weekly_entries", [])
        if start <= int(item["time"]) < end
    ]


def _comfort_periods(unit: dict, day_index: int) -> list[tuple[int, int]]:
    """Convert weekly comfort/reduced transitions into daily comfort intervals."""
    day_start = day_index * DAY_MINUTES
    day_end = day_start + DAY_MINUTES
    entries = sorted(unit.get("weekly_entries", []), key=lambda item: int(item["time"]))

    # Determine the active preset at the beginning of this day by replaying all
    # transitions from the start of the week. Unknown initial state defaults to reduced.
    active = "reduced"
    for item in entries:
        if int(item["time"]) >= day_start:
            break
        active = item.get("preset") or active

    intervals = []
    active_start = 0 if active == "comfort" else None

    for item in entries:
        minute = int(item["time"])
        if not day_start <= minute < day_end:
            continue
        local_minute = minute - day_start
        preset = item.get("preset")
        if preset not in ("comfort", "reduced"):
            continue
        if preset == "comfort" and active != "comfort":
            active_start = local_minute
            active = "comfort"
        elif preset == "reduced" and active == "comfort":
            if active_start is not None and local_minute > active_start:
                intervals.append((active_start, local_minute))
            active_start = None
            active = "reduced"

    if active == "comfort" and active_start is not None and active_start < DAY_MINUTES:
        intervals.append((active_start, DAY_MINUTES))

    # Clamp, discard zero-length, and merge adjacent/overlapping intervals.
    merged = []
    for start, end in sorted(intervals):
        start, end = max(0, start), min(DAY_MINUTES, end)
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _fmt_minute(minute: int) -> str:
    if minute == DAY_MINUTES:
        return "24:00"
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _format_day(unit: dict, day_index: int) -> str:
    periods = _comfort_periods(unit, day_index)
    return ", ".join(f"{_fmt_minute(start)}-{_fmt_minute(end)}" for start, end in periods)


def _parse_periods(value: str, day_index: int) -> list[tuple[int, int]]:
    """Parse '06:30-08:00, 12:40-22:00' into minute-of-day intervals."""
    value = value.strip()
    if not value:
        return []

    result = []
    pattern = re.compile(r"^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$")
    for chunk in re.split(r"\s*[,;]\s*", value):
        match = pattern.fullmatch(chunk)
        if not match:
            raise ValueError(
                f"Ungültiger Zeitraum '{chunk}'. Beispiel: 06:30-08:00, 12:40-22:00"
            )
        sh, sm, eh, em = map(int, match.groups())
        if sh > 23 or sm > 59 or eh > 24 or em > 59:
            raise ValueError("Uhrzeit außerhalb des gültigen Bereichs.")
        if eh == 24 and em != 0:
            raise ValueError("24:00 ist nur als Endzeit erlaubt.")
        start, end = sh * 60 + sm, eh * 60 + em
        if start % 15 or end % 15:
            raise ValueError("Schaltzeiten müssen im 15-Minuten-Raster liegen.")
        if end <= start:
            raise ValueError(
                "Das Ende muss nach dem Anfang liegen. Für Mitternacht 24:00 verwenden."
            )
        result.append((start, end))

    result.sort()
    for previous, current in zip(result, result[1:]):
        if current[0] < previous[1]:
            raise ValueError("Komfortzeiträume dürfen sich nicht überschneiden.")
    if len(result) > 8:
        raise ValueError("Maximal 8 Komfortzeiträume pro Tag.")
    return result


def _build_week_entries(unit: dict, changed_day: int, new_periods: list[tuple[int, int]]) -> list[dict]:
    """Build cyclic weekly preset transitions; AVM requires one or an even number."""
    all_periods = {}
    for day in range(7):
        all_periods[day] = new_periods if day == changed_day else _comfort_periods(unit, day)

    # Collect boundaries as events. At a shared boundary, reduced+comfort cancel:
    # the comfort period is continuous across that point (e.g. 08:00-12:00,
    # 12:00-14:00). This avoids overwriting one event with the other.
    events: dict[int, set[str]] = {}
    for day, periods in all_periods.items():
        base = day * DAY_MINUTES
        for start_minute, end_minute in periods:
            start_abs = (base + start_minute) % WEEK_MINUTES
            end_abs = (base + end_minute) % WEEK_MINUTES
            events.setdefault(start_abs, set()).add("comfort")
            events.setdefault(end_abs, set()).add("reduced")

    transitions = []
    for minute, presets in events.items():
        if presets == {"comfort", "reduced"}:
            continue
        if len(presets) == 1:
            transitions.append((minute, next(iter(presets))))

    transitions.sort(key=lambda item: item[0])

    # With a cyclic week, each transition into comfort must have a matching
    # transition into reduced. AVM accepts a single state marker for a constant
    # all-week state, otherwise the number of timer.weekly items must be even.
    if not transitions:
        # No intervals means all-week reduced; all-week comfort is detected below
        # from seven full-day periods.
        all_week_comfort = all(
            periods == [(0, DAY_MINUTES)] for periods in all_periods.values()
        )
        return [{"time": 0, "temperaturePreset": "comfort" if all_week_comfort else "reduced"}]

    if len(transitions) % 2:
        # Defensive parity repair: discard no schedule data silently. This should
        # only occur for malformed/inconsistent source schedules.
        raise ValueError(
            f"Interner Zeitplanfehler: {len(transitions)} Schaltpunkte; "
            "FRITZ!Box erwartet eine gerade Anzahl."
        )

    return [
        {"time": minute, "temperaturePreset": preset}
        for minute, preset in transitions
    ]


async def async_setup_entry(hass, entry, async_add_entities):
    data = hass.data[DOMAIN][entry.entry_id]
    coordinator = data["coordinator"]
    api = data["api"]

    entities = [
        ComfortPeriodsText(coordinator, uid, day, index, api)
        for uid in coordinator.data
        for index, day in enumerate(DAYS)
    ]

    # A template may be assigned to more than one thermostat. Expose one set
    # of seven weekday text entities per unique FRITZ!Box template.
    template_uids = {
        str(template.get("uid"))
        for unit in coordinator.data.values()
        for template in unit.get("weekly_templates", [])
        if template.get("uid")
    }
    entities.extend(
        TemplateComfortPeriodsText(coordinator, template_uid, day, index, api)
        for template_uid in sorted(template_uids)
        for index, day in enumerate(DAYS)
    )
    async_add_entities(entities)


async def _async_save_template_weekly_entries(
    api, template_uid: str, entries: list[dict]
) -> dict:
    """Write a template timer and verify it by reading the template back."""
    current = await api.async_get_template_config(template_uid)
    template_data = current.get("template") or {}
    member_uids = {
        str(value).strip().casefold()
        for value in template_data.get("memberUnitUids", [])
    }
    if not member_uids:
        raise ValueError("Die FRITZ!Box-Vorlage ist keinem Thermostat zugeordnet.")
    if str(template_data.get("memberType") or "").lower() != "thermostat":
        raise ValueError("Die ausgewählte FRITZ!Box-Vorlage ist keine Thermostat-Vorlage.")
    if template_data.get("isAutoCreated", False):
        raise ValueError("Automatisch erzeugte FRITZ!Box-Vorlagen können nicht bearbeitet werden.")

    cleaned = []
    seen = set()
    for item in entries:
        minute = int(item["time"])
        preset = str(item.get("temperaturePreset", "")).lower()
        if not 0 <= minute <= 10079 or minute % 15:
            raise ValueError(f"Ungültige Vorlagenzeit {minute}: nur 15-Minuten-Schritte.")
        if minute in seen:
            raise ValueError(f"Zeitpunkt {minute} ist doppelt vorhanden.")
        if preset not in ("comfort", "reduced"):
            raise ValueError("Vorlagen-Schaltpunkte benötigen comfort oder reduced.")
        seen.add(minute)
        cleaned.append({"time": minute, "temperaturePreset": preset})
    cleaned.sort(key=lambda item: item["time"])

    # AVM rejects a single reduced marker. An all-reduced template is stored
    # as a disabled weekly timer; a single comfort marker remains supported.
    if len(cleaned) == 1 and cleaned[0]["temperaturePreset"] == "reduced":
        cleaned = []
    elif cleaned and len(cleaned) != 1 and len(cleaned) % 2:
        raise ValueError("Die Vorlage enthält eine ungerade Anzahl von Schaltpunkten.")

    updated_template = dict(template_data)
    timer = dict(updated_template.get("timer") or {})
    if cleaned:
        timer["timerMode"] = "weekly"
        timer["weekly"] = cleaned
    else:
        timer["timerMode"] = "disabled"
        timer.pop("weekly", None)
    updated_template["timer"] = timer

    payload = {"name": current.get("name", template_uid), "template": updated_template}
    if "delayTime" in current:
        payload["delayTime"] = current["delayTime"]
    await api.async_update_template(template_uid, payload)

    saved = await api.async_get_template_config(template_uid)
    saved_template = saved.get("template") or {}
    saved_timer = saved_template.get("timer") or {}
    actual = sorted(
        (int(item["time"]), str(item.get("temperaturePreset") or "").lower())
        for item in saved_timer.get("weekly", [])
        if isinstance(item, dict) and "time" in item
    )
    expected = sorted(
        (int(item["time"]), str(item["temperaturePreset"]))
        for item in cleaned
    )
    actual_mode = str(
        saved_timer.get("timerMode")
        or ("weekly" if saved_timer.get("weekly") else "disabled")
    ).lower()
    expected_mode = "weekly" if cleaned else "disabled"
    if actual != expected or actual_mode != expected_mode:
        raise ValueError(
            "Die FRITZ!Box-Vorlage stimmt nach dem Speichern nicht mit den "
            "übertragenen Tageszeiten überein."
        )
    return {
        "name": str(saved.get("name") or current.get("name") or template_uid),
        "timer_mode": actual_mode,
        "weekly_schedule": [
            {
                "time": int(item["time"]),
                "preset": str(item["temperaturePreset"]),
            }
            for item in cleaned
        ],
    }


class ThermostatTemplateComfortPeriodsText(CoordinatorEntity, TextEntity):
    """Expose one weekday of a FRITZ!Box template as an editable text entity."""

    _attr_has_entity_name = True
    _attr_native_min = 0
    _attr_native_max = 255
    _attr_mode = "text"
    _attr_icon = "mdi:calendar-clock"

    def __init__(self, coordinator, template_uid, day, index, api):
        super().__init__(coordinator)
        self.template_uid = str(template_uid)
        self.day = day
        self.index = index
        self.api = api
        self._attr_unique_id = (
            f"template_{self.template_uid}_{day.lower()}_comfort_periods"
        )
        self._attr_name = f"Heizzeiten {day}"

    @property
    def _template(self):
        for unit in self.coordinator.data.values():
            for template in unit.get("weekly_templates", []):
                if str(template.get("uid")) == self.template_uid:
                    return template
        return {}

    def _template_as_unit(self):
        template = self._template
        return {
            "weekly_entries": [
                {
                    "time": int(item["time"]),
                    "preset": str(item.get("preset") or item.get("temperaturePreset") or "").lower(),
                }
                for item in template.get("weekly_schedule", [])
            ]
        }

    @property
    def native_value(self):
        if not self._template:
            return ""
        return _format_day(self._template_as_unit(), self.index)

    @property
    def available(self):
        return bool(self._template) and super().available

    async def async_set_value(self, value: str) -> None:
        periods = _parse_periods(value, self.index)
        template = self._template
        if not template:
            raise ValueError("FRITZ!Box-Zeitplanvorlage nicht verfügbar.")

        entries = _build_week_entries(
            self._template_as_unit(), self.index, periods
        )
        saved = await _async_save_template_weekly_entries(
            self.api, self.template_uid, entries
        )

        updated_data = dict(self.coordinator.data)
        for unit_uid, unit in self.coordinator.data.items():
            templates = unit.get("weekly_templates", [])
            if not any(str(item.get("uid")) == self.template_uid for item in templates):
                continue
            updated_unit = dict(unit)
            updated_templates = []
            for item in templates:
                if str(item.get("uid")) == self.template_uid:
                    updated_templates.append({
                        **item,
                        "name": saved["name"],
                        "timer_mode": saved["timer_mode"],
                        "weekly_schedule": saved["weekly_schedule"],
                    })
                else:
                    updated_templates.append(item)
            updated_unit["weekly_templates"] = updated_templates
            updated_data[unit_uid] = updated_unit
        self.coordinator.async_set_updated_data(updated_data)
        await self.coordinator.async_request_refresh()

    @property
    def device_info(self):
        template = self._template
        name = template.get("name", self.template_uid)
        return DeviceInfo(
            identifiers={(DOMAIN, f"template_{self.template_uid}")},
            name=f"FRITZ!Box-Vorlage {name}",
            manufacturer="AVM",
            model="Thermostat-Zeitplanvorlage",
        )


class ComfortPeriodsText(CoordinatorEntity, TextEntity):
    _attr_has_entity_name = True
    _attr_native_min = 0
    _attr_native_max = 255
    _attr_mode = "text"
    _attr_icon = "mdi:calendar-clock"

    def __init__(self, coordinator, uid, day, index, api):
        super().__init__(coordinator)
        self.uid = uid
        self.day = day
        self.index = index
        self.api = api
        self._attr_unique_id = f"{uid}_{day.lower()}_comfort_periods"
        self._attr_name = f"Heizzeiten {day}"

    @property
    def native_value(self):
        return _format_day(self.coordinator.data.get(self.uid, {}), self.index)

    async def async_set_value(self, value: str) -> None:
        periods = _parse_periods(value, self.index)
        unit = self.coordinator.data.get(self.uid)
        if not unit:
            raise ValueError("Thermostat nicht verfügbar.")

        entries = _build_week_entries(unit, self.index, periods)
        await self.api.async_set_weekly_timer(self.uid, entries)

        # Update the coordinator's in-memory weekly schedule immediately after
        # a successful PUT. The card writes changed weekdays one after another
        # through text.set_value. Without this optimistic update, the next
        # weekday can be calculated from the old coordinator snapshot and
        # overwrite the change written for the previous weekday.
        updated_unit = dict(unit)
        updated_unit["weekly_entries"] = [
            {
                "time": int(item["time"]),
                "preset": item.get("temperaturePreset", item.get("preset")),
                "temperature": (
                    updated_unit.get("comfort_temperature")
                    if item.get("temperaturePreset", item.get("preset")) == "comfort"
                    else updated_unit.get("reduced_temperature")
                ),
            }
            for item in entries
        ]
        updated_data = dict(self.coordinator.data)
        updated_data[self.uid] = updated_unit
        self.coordinator.async_set_updated_data(updated_data)

        await self.coordinator.async_request_refresh()

    @property
    def device_info(self):
        unit = self.coordinator.data.get(self.uid, {})
        return DeviceInfo(
            identifiers={(DOMAIN, self.uid)},
            name=unit.get("name", "FRITZ!DECT 302"),
            manufacturer="AVM",
            model=unit.get("productName", "FRITZ!DECT 302"),
        )
