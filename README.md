# FRITZ!Box Thermostat Scheduler

Home-Assistant-Custom-Integration für FRITZ!Box Smart-Home-Thermostate.

**Repository:** `mksp1996/fritzbox-thermostat-scheduler`  
**Integration-Domain:** `fritzbox_thermostat_scheduler`  
**Version:** `0.10.6`

## Funktionen

- Verbindung zur FRITZ!Box über Benutzername und Passwort
- Heizplan je Wochentag als Text-Entität mit Komfort-Zeitfenstern
- Komfort- und Absenktemperatur als beschreibbare Number-Entitäten
- Wochenplan-Service zum Schreiben von Schaltpunkten
- Grafische Lovelace-Karte mit Wochenübersicht und Zeit-Editor
- Lokales regelmäßiges Einlesen der Thermostatdaten

## Installation über HACS

1. HACS öffnen und **Integrationen** auswählen.
2. Menü oben rechts → **Benutzerdefinierte Repositories**.
3. Repository-URL `https://github.com/mksp1996/fritzbox-thermostat-scheduler` eintragen.
4. Kategorie **Integration** auswählen und hinzufügen.
5. In HACS nach **FRITZ!Box Thermostat Scheduler** suchen und installieren.
6. Home Assistant neu starten.
7. Unter **Einstellungen → Geräte & Dienste → Integration hinzufügen** nach der Integration suchen.

## Grafische Wochenzeitplan-Karte

Die Lovelace-Karte ist direkt in der Integration enthalten. Bei normalen, speicherbasierten Dashboards wird die Kartenressource nach dem Home-Assistant-Neustart automatisch registriert.

Anschließend im Dashboard eine Karte hinzufügen und **FRITZ!Box Wochenzeitplan** auswählen. Als Entität den Heizplan-Sensor des gewünschten Thermostats auswählen.

Beispiel für YAML-Dashboards:

```yaml
type: custom:fritzbox-thermostat-schedule-card
entity: sensor.dein_thermostat_heizplan
```

Bei `lovelace: resource_mode: yaml` muss die Ressource in `configuration.yaml` unter `lovelace.resources` ergänzt werden:

```yaml
lovelace:
  resource_mode: yaml
  resources:
    - url: /fritzbox-thermostat-scheduler/thermostat-schedule-card.js?v=0.10.6
      type: module
```

Die Karte zeigt Komfortzeiten für Montag bis Sonntag. Komfort- und Absenktemperatur können direkt in der Karte geändert und gespeichert werden. Im Bearbeitungsmodus kann oberhalb des Wochenplans zwischen **Komfort** und **Absenkung** gewählt werden. Anschließend wird der gewünschte Zeitraum direkt in der Tageszeile mit gedrückter Maustaste oder per Finger aufgezogen. Durch Ziehen auf einer Tageszeile lassen sich neue Zeiträume im 15-Minuten-Raster einzeichnen: Komfort wird hinzugefügt, Absenkung nimmt den markierten Abschnitt aus bestehenden Komfortzeiten heraus. Vorhandene Komfortbalken können innerhalb des Wochenplans zweidimensional verschoben werden: horizontal entlang der Uhrzeit und vertikal auf einen anderen Wochentag. An den Kanten lassen sich Start und Ende verlängern oder verkürzen. Beim Verschieben werden Überschneidungen und mehr als acht Zeiträume am Zieltag verhindert. Zum Kopieren eines ganzen Tagesplans die Tagesbeschriftung greifen und nach unten oder oben auf einen anderen Tag ziehen; alle dazwischenliegenden Tage übernehmen den gleichen Zeitplan. Beim Speichern wird der vollständige Wochenplan über den Integrationsdienst `fritzbox_thermostat_scheduler.set_weekly_schedule` an die FRITZ!Box übertragen.

## Manuelle Installation

Den Ordner `custom_components/fritzbox_thermostat_scheduler` aus diesem Repository nach
`config/custom_components/fritzbox_thermostat_scheduler` in Home Assistant kopieren und
Home Assistant neu starten.

## Temperatur-Presets

Pro erkanntem Thermostat werden diese Entitäten angelegt:

- `number.…_comfort_temperature` – Komforttemperatur
- `number.…_reduced_temperature` – Absenktemperatur

## Hinweise

- Es wird ein FRITZ!Box-Benutzer mit Smart-Home-Berechtigung benötigt.
- Zugangsdaten werden in der Home-Assistant-Konfiguration gespeichert.
- Vor Änderungen am Wochenplan empfiehlt sich eine Sicherung der bestehenden Heizzeiten.
- Fehler und Verbesserungsvorschläge bitte über
  [GitHub Issues](https://github.com/mksp1996/fritzbox-thermostat-scheduler/issues) melden.

## Symbol

Das Integrationssymbol verwendet das FRITZ! F!-Signet. Für helle und dunkle Home-Assistant-Oberflächen liegen Varianten unter `custom_components/fritzbox_thermostat_scheduler/brand/`.

## Version 0.10.6

- Komfortzeiträume können zweidimensional innerhalb des Wochenplans verschoben werden: horizontal für die Uhrzeit und vertikal für den Wochentag
- Während des Ziehens wird der Balken direkt in der Ziel-Tageszeile angezeigt
- Ungültige Zielpositionen mit Überschneidungen oder mehr als acht Zeiträumen werden angezeigt und nicht übernommen
- Start- und Endkanten bleiben zum separaten Anpassen der Uhrzeit nutzbar

## Version 0.10.5

- Ziehbewegungen werden zentral verfolgt und brechen beim Verlassen eines Balkens nicht mehr ab
- Touch-Ziehen auf der Zeitachse blockiert während der Auswahl das Browser-Wischen
- Tagesbeschriftung ist der größere Ziehgriff zum Kopieren des Tagesplans

- Komfort- und Absenktemperatur direkt in der Karte ändern und speichern
- Tagesplan mit dem Ziehgriff auf weitere Wochentage kopieren

- Komfort- und Absenkmodus zum Einzeichnen neuer Zeiträume
- Neue Zeiträume können direkt per Ziehen auf der Tages-Zeitachse erstellt werden
- Absenkzeiten können Komfortabschnitte gezielt aus dem Plan herausnehmen
- Stundenmarken 00, 06, 12, 18 und 24 stehen horizontal oberhalb der Zeitachse
- Komfortzeiträume können verschoben sowie an den Kanten verändert werden
- Entitätsauswahl im Karten-Editor bleibt beim Öffnen stabil

- Neue grafische Lovelace-Karte für den Wochenzeitplan
- Automatische Ressourcenregistrierung bei speicherbasierten Dashboards
- Editor mit 15-Minuten-Raster, Zeiträumen hinzufügen/löschen und Eingabeprüfung
- Wochenplan wird mit einem einzigen Dienstaufruf gespeichert
- Wochenplan-Dienst akzeptiert nun auch explizite Presets `comfort` und `reduced`

## Lizenz

Noch nicht festgelegt. Vor einer öffentlichen Veröffentlichung bitte eine passende
Open-Source-Lizenz auswählen und eine `LICENSE`-Datei ergänzen.
