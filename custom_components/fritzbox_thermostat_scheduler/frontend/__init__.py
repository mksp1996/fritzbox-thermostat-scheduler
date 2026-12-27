"""Serve and register the bundled Lovelace card."""
from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from homeassistant.components import panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

from ..const import FRONTEND_CARD_FILENAME, FRONTEND_URL_BASE, INTEGRATION_VERSION, FRONTEND_PANEL_PATH

_LOGGER = logging.getLogger(__name__)


async def async_register_frontend(hass: HomeAssistant) -> None:
    """Expose the card file, permanent sidebar page and Lovelace resource."""
    frontend_dir = Path(__file__).parent
    try:
        await hass.http.async_register_static_paths(
            [StaticPathConfig(FRONTEND_URL_BASE, frontend_dir, False)]
        )
    except RuntimeError:
        # The path may already have been registered during a reload.
        _LOGGER.debug("Frontend path %s is already registered", FRONTEND_URL_BASE)

    # Keep panel registration independent of Lovelace's resource mode and loading
    # state, so even YAML dashboards get the fixed Home Assistant sidebar page.
    frontend_data = hass.data.setdefault("fritzbox_thermostat_scheduler_frontend", {})
    if not frontend_data.get("panel_registered"):
        try:
            await panel_custom.async_register_panel(
                hass,
                webcomponent_name="fritzbox-thermostat-fixed-week-panel",
                frontend_url_path=FRONTEND_PANEL_PATH,
                sidebar_title="FRITZ!Box Wochenprogramm",
                sidebar_icon="mdi:calendar-clock",
                module_url=f"{FRONTEND_URL_BASE}/{FRONTEND_CARD_FILENAME}?v={INTEGRATION_VERSION}",
                embed_iframe=False,
                require_admin=False,
                config={},
            )
            frontend_data["panel_registered"] = True
        except Exception:
            _LOGGER.exception("Could not register the FRITZ!Box weekly schedule sidebar panel")

    for _ in range(60):
        lovelace = hass.data.get("lovelace")
        if lovelace is not None and getattr(lovelace.resources, "loaded", False):
            if lovelace.mode != "storage":
                _LOGGER.info(
                    "Lovelace is in YAML mode. Add the resource manually: %s/%s",
                    FRONTEND_URL_BASE,
                    FRONTEND_CARD_FILENAME,
                )
                return

            card_url = f"{FRONTEND_URL_BASE}/{FRONTEND_CARD_FILENAME}"
            versioned_url = f"{card_url}?v={INTEGRATION_VERSION}"
            existing = next(
                (
                    resource
                    for resource in lovelace.resources.async_items()
                    if resource["url"].split("?", 1)[0] == card_url
                ),
                None,
            )
            if existing is None:
                await lovelace.resources.async_create_item(
                    {"res_type": "module", "url": versioned_url}
                )
                _LOGGER.info("Registered FRITZ!Box weekly schedule dashboard card")
            elif existing["url"] != versioned_url:
                await lovelace.resources.async_update_item(
                    existing["id"],
                    {"res_type": "module", "url": versioned_url},
                )
                _LOGGER.info("Updated FRITZ!Box weekly schedule dashboard card resource")
            return

        await asyncio.sleep(1)

    _LOGGER.warning(
        "Could not register the FRITZ!Box dashboard card automatically. "
        "Add %s/%s manually as a Lovelace module resource.",
        FRONTEND_URL_BASE,
        FRONTEND_CARD_FILENAME,
    )
