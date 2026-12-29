from __future__ import annotations

from homeassistant.components.number import NumberEntity
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .official import preset_values


async def async_setup_entry(hass, entry, async_add_entities):
    data = hass.data[DOMAIN][entry.entry_id]
    coordinator = data["coordinator"]
    api = data["api"]
    entities = []
    for uid in coordinator.data:
        entities.append(ThermostatPresetNumber(coordinator, uid, api, "comfortTemperature"))
        entities.append(ThermostatPresetNumber(coordinator, uid, api, "reducedTemperature"))
    async_add_entities(entities)


class ThermostatPresetNumber(CoordinatorEntity, NumberEntity):
    _attr_has_entity_name = True
    _attr_native_min_value = 8.0
    _attr_native_max_value = 28.0
    _attr_native_step = 0.5
    _attr_native_unit_of_measurement = "°C"
    _attr_mode = "box"

    def __init__(self, coordinator, uid, api, preset):
        super().__init__(coordinator)
        self.uid = uid
        self.api = api
        self.preset = preset
        if preset == "comfortTemperature":
            self._attr_unique_id = f"{uid}_comfort_temperature"
            self._attr_name = "Komforttemperatur"
            self._attr_icon = "mdi:thermometer-high"
        else:
            self._attr_unique_id = f"{uid}_reduced_temperature"
            self._attr_name = "Absenktemperatur"
            self._attr_icon = "mdi:thermometer-low"

    @property
    def _unit(self):
        return self.coordinator.data.get(self.uid, {})

    @property
    def native_value(self):
        return preset_values(self.coordinator.hass, self._unit).get(
            "comfort_temperature" if self.preset == "comfortTemperature"
            else "reduced_temperature"
        )

    @property
    def extra_state_attributes(self):
        """Expose a stable lookup key for the dashboard's temperature controls."""
        return {
            "unit_uid": self.uid,
            "preset": "comfort" if self.preset == "comfortTemperature" else "reduced",
        }

    async def async_set_native_value(self, value: float) -> None:
        await self.api.async_set_thermostat_temperature(self.uid, self.preset, value)
        await self.coordinator.async_request_refresh()

    @property
    def device_info(self):
        return DeviceInfo(
            identifiers={(DOMAIN, self.uid)},
            name=self._unit.get("name", "FRITZ!DECT 302"),
            manufacturer="AVM",
            model=self._unit.get("productName", "FRITZ!DECT 302"),
        )
