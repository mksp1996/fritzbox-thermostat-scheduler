"""AVM FRITZ! Smart Home REST API client."""
from __future__ import annotations

import hashlib
import xml.etree.ElementTree as ET
from urllib.parse import urljoin

import aiohttp


class FritzApiError(Exception):
    """FRITZ!Box API error."""


class FritzSmartHomeApi:
    def __init__(self, host: str, username: str, password: str) -> None:
        host = host.strip().rstrip("/")
        if not host.startswith(("http://", "https://")):
            host = "http://" + host
        self.base = host + "/"
        self.username = username
        self.password = password
        self.session = aiohttp.ClientSession()
        self.sid: str | None = None

    async def async_login(self) -> str:
        url = urljoin(self.base, "login_sid.lua")
        async with self.session.get(url) as resp:
            resp.raise_for_status()
            xml = ET.fromstring(await resp.text())
        sid = xml.findtext("SID", "")
        if sid and sid != "0000000000000000":
            self.sid = sid
            return sid

        challenge = xml.findtext("Challenge", "")
        if challenge.startswith("2$"):
            # FRITZ!OS challenge: 2$iterations1$salt1$iterations2$salt2
            _version, iter1, salt1, iter2, salt2 = challenge.split("$", 4)
            first = hashlib.pbkdf2_hmac(
                "sha256", self.password.encode("utf-16le"),
                bytes.fromhex(salt1), int(iter1)
            )
            digest = hashlib.pbkdf2_hmac(
                "sha256", first, bytes.fromhex(salt2), int(iter2)
            ).hex()
            answer = f"{salt2}${digest}"
        else:
            answer = challenge + "-" + hashlib.md5(
                (challenge + "-" + self.password).encode("utf-16le")
            ).hexdigest()

        async with self.session.get(
            url, params={"username": self.username, "response": answer}
        ) as resp:
            resp.raise_for_status()
            xml = ET.fromstring(await resp.text())
        sid = xml.findtext("SID", "")
        if not sid or sid == "0000000000000000":
            raise FritzApiError("Anmeldung fehlgeschlagen. Benutzerrechte und Passwort prüfen.")
        self.sid = sid
        return sid

    async def _request(self, method: str, path: str, *, body=None):
        sid = self.sid or await self.async_login()
        url = urljoin(self.base, path.lstrip("/"))
        headers = {"Authorization": f"AVM-SID {sid}"}
        async with self.session.request(method, url, headers=headers, json=body) as resp:
            if resp.status == 401:
                self.sid = None
                sid = await self.async_login()
                headers["Authorization"] = f"AVM-SID {sid}"
                async with self.session.request(method, url, headers=headers, json=body) as retry:
                    raw = await retry.text()
                    if retry.status >= 400:
                        raise FritzApiError(
                            f"FRITZ!Box HTTP {retry.status}: {raw[:1500] or retry.reason}"
                        )
            else:
                raw = await resp.text()
                if resp.status >= 400:
                    raise FritzApiError(
                        f"FRITZ!Box HTTP {resp.status}: {raw[:1500] or resp.reason}"
                    )
        if not raw:
            return {}
        try:
            return __import__("json").loads(raw)
        except ValueError as err:
            raise FritzApiError(f"Unerwartete API-Antwort: {raw[:200]}") from err

    async def async_overview(self):
        return await self._request("GET", "/api/v0/smarthome/overview")

    async def async_get_unit(self, uid: str):
        return await self._request("GET", f"/api/v0/smarthome/overview/units/{uid}")

    async def async_get_unit_config(self, uid: str):
        return await self._request("GET", f"/api/v0/smarthome/configuration/units/{uid}")

    async def async_get_unit_overview(self, uid: str):
        return await self._request("GET", f"/api/v0/smarthome/overview/units/{uid}")


    async def async_get_templates_overview(self):
        """List Smart Home templates from the dedicated overview endpoint."""
        return await self._request("GET", "/api/v0/smarthome/overview/templates")

    async def async_get_template_config(self, uid: str):
        """Read a complete Smart Home template configuration."""
        return await self._request(
            "GET", f"/api/v0/smarthome/configuration/templates/{uid}"
        )

    async def async_update_template(self, uid: str, payload: dict):
        """Update a Smart Home template configuration."""
        return await self._request(
            "PUT",
            f"/api/v0/smarthome/configuration/templates/{uid}",
            body=payload,
        )

    async def async_set_thermostat_temperature(self, uid: str, preset: str, celsius: float):
        """Write and verify a persistent thermostat comfort/reduced preset."""
        if preset not in ("comfortTemperature", "reducedTemperature"):
            raise ValueError("Unbekanntes Temperatur-Preset.")
        value = float(celsius)
        if not 8 <= value <= 28 or round(value * 2) != value * 2:
            raise ValueError(
                "Temperaturen müssen zwischen 8 und 28 °C in 0,5-°C-Schritten liegen."
            )

        # Comfort/reduced presets are persistent configuration, not the
        # current set-point control exposed by /overview/units.
        body = {
            "interfaces": {
                "thermostatInterface": {
                    preset: {"mode": "temperature", "celsius": value}
                }
            }
        }
        await self._request(
            "PUT",
            f"/api/v0/smarthome/configuration/units/{uid}",
            body=body,
        )

        # Read back from configuration, not overview (which reports active set point).
        config = await self.async_get_unit_config(uid)
        interfaces = config.get("interfaces") or {}
        thermostat = interfaces.get("thermostatInterface") or {}
        actual = (thermostat.get(preset) or {}).get("celsius")
        if actual is None or abs(float(actual) - value) > 0.01:
            label = "Komforttemperatur" if preset == "comfortTemperature" else "Absenktemperatur"
            raise FritzApiError(
                f"FRITZ!Box hat {value:g} °C nicht als {label} gespeichert "
                f"(zurückgelesen: {actual!r})."
            )
        return float(actual)

    async def async_disable_weekly_timer(self, uid: str):
        """Disable the weekly timer so an empty plan can use manual reduced mode."""
        await self._request(
            "PUT",
            f"/api/v0/smarthome/configuration/units/{uid}",
            body={"timer": {"timerMode": "disabled"}},
        )

    async def async_set_target_temperature(self, uid: str, celsius: float):
        """Set the current thermostat target temperature in manual mode."""
        value = float(celsius)
        if not 8 <= value <= 28 or round(value * 2) != value * 2:
            raise ValueError(
                "Solltemperaturen müssen zwischen 8 und 28 °C in 0,5-°C-Schritten liegen."
            )
        body = {
            "interfaces": {
                "thermostatInterface": {
                    "setPointTemperature": {"mode": "temperature", "celsius": value}
                }
            }
        }
        await self._request(
            "PUT",
            f"/api/v0/smarthome/overview/units/{uid}",
            body=body,
        )
        return value

    async def async_set_weekly_timer(self, uid: str, entries: list[dict]):
        """Write AVM thermostat weekly timer using comfort/reduced presets."""
        if not entries:
            await self.async_disable_weekly_timer(uid)
            return []
        cleaned, seen = [], set()
        for item in entries:
            minute = int(item["time"])
            preset = str(item.get("temperaturePreset", item.get("preset", ""))).lower()
            if not 0 <= minute <= 10079 or minute % 15:
                raise ValueError(f"Ungültige Zeit {minute}: nur 15-Minuten-Schritte.")
            if minute in seen:
                raise ValueError(f"Zeitpunkt {minute} ist doppelt vorhanden.")
            if preset not in ("comfort", "reduced"):
                raise ValueError("temperaturePreset muss 'comfort' oder 'reduced' sein.")
            seen.add(minute)
            cleaned.append({"time": minute, "temperaturePreset": preset})
        cleaned.sort(key=lambda x: x["time"])
        if len(cleaned) != 1 and len(cleaned) % 2 != 0:
            raise ValueError(
                f"FRITZ!Box-Thermostatzeitpläne benötigen einen oder eine gerade Anzahl "
                f"Schaltpunkte; erhalten: {len(cleaned)}."
            )
        # AVM's thermostat-group example uses exactly these timer fields.
        # Do not echo the complete GET configuration: it may contain read-only
        # or firmware-specific properties which cause HTTP 400 on PUT.
        timer = {"weekly": cleaned, "timerMode": "weekly"}
        await self._request(
            "PUT",
            f"/api/v0/smarthome/configuration/units/{uid}",
            body={"timer": timer},
        )
        return cleaned

    async def async_close(self):
        await self.session.close()
