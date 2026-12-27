from __future__ import annotations

import json
from pathlib import Path

DOMAIN = "fritzbox_thermostat_scheduler"
CONF_HOST = "host"
CONF_USERNAME = "username"
CONF_PASSWORD = "password"
SCAN_INTERVAL = 60

_MANIFEST = json.loads(
    (Path(__file__).parent / "manifest.json").read_text(encoding="utf-8")
)
INTEGRATION_VERSION = _MANIFEST["version"]
FRONTEND_URL_BASE = "/fritzbox-thermostat-scheduler"
FRONTEND_CARD_FILENAME = "thermostat-schedule-card.js"
FRONTEND_PANEL_PATH = "fritzbox-wochenprogramm"
