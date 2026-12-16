from homeassistant.components.sensor import SensorEntity
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from .const import DOMAIN

async def async_setup_entry(hass, entry, async_add_entities):
    coordinator = hass.data[DOMAIN][entry.entry_id]["coordinator"]
    async_add_entities(ThermostatScheduleSensor(coordinator, uid) for uid in coordinator.data)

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
        return {
            "unit_uid": self.uid,
            "weekly_schedule": self._unit.get("weekly_entries", []),
            "comfort_temperature": self._unit.get("comfort_temperature"),
            "reduced_temperature": self._unit.get("reduced_temperature"),
            "weekly_templates": self._unit.get("weekly_templates", []),
        }

    @property
    def device_info(self):
        return DeviceInfo(
            identifiers={(DOMAIN, self.uid)},
            name=self._unit.get("name", "FRITZ!DECT 302"),
            manufacturer="AVM",
            model=self._unit.get("productName", "FRITZ!DECT 302"),
        )
