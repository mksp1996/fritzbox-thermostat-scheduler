from homeassistant.components.sensor import SensorEntity
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from .const import DOMAIN
from .official import entity_mapping, preset_values

async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = hass.data[DOMAIN][entry.entry_id]["coordinator"]
    entities = [
        ThermostatScheduleSensor(coordinator, uid)
        for uid in coordinator.data
    ]

    # One FRITZ!Box template can be assigned to several thermostats.
    # Create exactly one sensor per template UID.
    template_uids = {
        str(template.get("uid"))
        for unit in coordinator.data.values()
        for template in unit.get("weekly_templates", [])
        if template.get("uid")
    }
    entities.extend(
        ThermostatTemplateSensor(coordinator, template_uid)
        for template_uid in sorted(template_uids)
    )
    async_add_entities(entities)


class ThermostatScheduleSensor(CoordinatorEntity, SensorEntity):
    _attr_has_entity_name = True
    _attr_icon = "mdi:radiator"

    def __init__(self, coordinator, uid):
        super().__init__(coordinator)
        self.uid = uid
        self._attr_unique_id = f"{uid}_weekly_schedule"
        self._attr_name = "Heizplan"

    @property
    def _unit(self):
        return self.coordinator.data.get(self.uid, {})

    @property
    def native_value(self):
        return self._unit.get("name", "Thermostat")

    @property
    def extra_state_attributes(self):
        unit = self._unit
        mapping = entity_mapping(self.coordinator.hass, unit)
        presets = preset_values(self.coordinator.hass, unit)
        entries = [
            {**point, "temperature": presets.get(
                "comfort_temperature" if point.get("preset") == "comfort" else "reduced_temperature"
            ) if point.get("preset") in ("comfort", "reduced") else point.get("temperature")}
            for point in unit.get("weekly_entries", [])
        ]
        return {
            "unit_uid": self.uid,
            "weekly_schedule": entries,
            "weekly_templates": unit.get("weekly_templates", []),
            "unit_name": unit.get("name"),
            "timer_mode": unit.get("timer_mode"),
            "is_group": unit.get("isGroupUnit") is True,
            "official_entities": mapping,
            **presets,
        }

    @property
    def device_info(self):
        return DeviceInfo(
            identifiers={(DOMAIN, self.uid)},
            name=self._unit.get("name", "FRITZ!DECT 302"),
            manufacturer="AVM",
            model=self._unit.get("productName", "FRITZ!DECT 302"),
        )



class ThermostatTemplateSensor(CoordinatorEntity, SensorEntity):
    """Expose one FRITZ!Box thermostat schedule template as a sensor."""

    _attr_has_entity_name = True
    _attr_icon = "mdi:calendar-clock"

    def __init__(self, coordinator, template_uid):
        super().__init__(coordinator)
        self.template_uid = str(template_uid)
        self._attr_unique_id = f"template_{self.template_uid}_weekly_schedule"
        self._attr_name = "Zeitplan"

    @property
    def _template(self):
        for unit in self.coordinator.data.values():
            for template in unit.get("weekly_templates", []):
                if str(template.get("uid")) == self.template_uid:
                    return template
        return {}

    @property
    def native_value(self):
        return self._template.get("name", "FRITZ!Box-Zeitplanvorlage")

    @property
    def extra_state_attributes(self):
        template = self._template
        schedule = template.get("weekly_schedule", [])
        return {
            "template_uid": self.template_uid,
            "timer_mode": template.get("timer_mode", "unknown"),
            "weekly_schedule": schedule,
            "schedule_entry_count": len(schedule),
            "member_unit_uids": template.get("member_unit_uids", []),
        }

    @property
    def available(self):
        return bool(self._template) and super().available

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
