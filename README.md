# FRITZ!Box Thermostat Scheduler

Home-Assistant-Custom-Integration für FRITZ!Box Smart-Home-Thermostate.

**Repository:** `mksp1996/fritzbox-thermostat-scheduler`  
**Integration-Domain:** `fritzbox_thermostat_scheduler`  
**Paketversion:** `0.9.9`

## Funktionen

- Verbindung zur FRITZ!Box über Benutzername und Passwort
- Heizplan je Wochentag als Text-Entität mit Komfort-Zeitfenstern
- Komfort- und Absenktemperatur als beschreibbare Number-Entitäten
- Wochenplan-Service zum Schreiben von Schaltpunkten
- Lokales regelmäßiges Einlesen der Thermostatdaten

## Installation über HACS

1. HACS öffnen und **Integrationen** auswählen.
2. Menü oben rechts → **Benutzerdefinierte Repositories**.
3. Repository-URL `https://github.com/mksp1996/fritzbox-thermostat-scheduler` eintragen.
4. Kategorie **Integration** auswählen und hinzufügen.
5. In HACS nach **FRITZ!Box Thermostat Scheduler** suchen und installieren.
6. Home Assistant neu starten.
7. Unter **Einstellungen → Geräte & Dienste → Integration hinzufügen** nach der Integration suchen.

## Manuelle Installation

Den Ordner `custom_components/fritzbox_thermostat_scheduler` aus diesem Repository nach
`config/custom_components/fritzbox_thermostat_scheduler` in Home Assistant kopieren und
Home Assistant neu starten.

## Temperatur-Presets

Pro erkanntem Thermostat werden diese Entitäten angelegt:

- `number.…_comfort_temperature` – Komforttemperatur
- `number.…_reduced_temperature` – Absenktemperatur

Der in dieser Version enthaltene Schreibweg und die Rückleseprüfung müssen vor einer
öffentlichen Freigabe mit dem konkreten FRITZ!Box-Modell und FRITZ!OS getestet werden.
Die Integration wurde hier paketiert und syntaktisch geprüft; ein Live-Test gegen eine
FRITZ!Box war nicht möglich.

## Hinweise

- Es wird ein FRITZ!Box-Benutzer mit Smart-Home-Berechtigung benötigt.
- Zugangsdaten werden in der Home-Assistant-Konfiguration gespeichert.
- Vor Änderungen am Wochenplan empfiehlt sich eine Sicherung der bestehenden Heizzeiten.
- Fehler und Verbesserungsvorschläge bitte über
  [GitHub Issues](https://github.com/mksp1996/fritzbox-thermostat-scheduler/issues) melden.

## Lizenz

Noch nicht festgelegt. Vor einer öffentlichen Veröffentlichung bitte eine passende
Open-Source-Lizenz auswählen und eine `LICENSE`-Datei ergänzen.


## Symbol

Das Integrationssymbol verwendet das FRITZ! F!-Signet. Für helle und dunkle Home-Assistant-Oberflächen liegen Varianten unter `custom_components/fritzbox_thermostat_scheduler/brand/`.
