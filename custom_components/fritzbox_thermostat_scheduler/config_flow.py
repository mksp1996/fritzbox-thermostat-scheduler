from __future__ import annotations

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.exceptions import HomeAssistantError

from .const import DOMAIN, CONF_HOST, CONF_USERNAME, CONF_PASSWORD
from .api import FritzSmartHomeApi


class FritzConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input:
            api = FritzSmartHomeApi(
                user_input[CONF_HOST], user_input[CONF_USERNAME], user_input[CONF_PASSWORD]
            )
            try:
                overview = await api.async_overview()
                thermostats = [
                    u for u in overview.get("units", [])
                    if "thermostatInterface" in u.get("interfaces", {})
                ]
                if not thermostats:
                    errors["base"] = "no_thermostats"
                else:
                    await self.async_set_unique_id(user_input[CONF_HOST].lower())
                    self._abort_if_unique_id_configured()
                    return self.async_create_entry(
                        title=f"FRITZ!Box {user_input[CONF_HOST]}", data=user_input
                    )
            except Exception:
                errors["base"] = "cannot_connect"
            finally:
                await api.async_close()

        schema = vol.Schema({
            vol.Required(CONF_HOST, default="fritz.box"): str,
            vol.Required(CONF_USERNAME): str,
            vol.Required(CONF_PASSWORD): str,
        })
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)
