# FRITZ!Box Thermostat Scheduler

Home-Assistant-Custom-Integration für FRITZ!Box Smart-Home-Thermostate.

**Repository:** `mksp1996/fritzbox-thermostat-scheduler`  
**Integration-Domain:** `fritzbox_thermostat_scheduler`  
**Version:** `0.15.3`

## Funktionen

- Verbindung zur FRITZ!Box über Benutzername und Passwort
- Heizplan je Wochentag als Text-Entität mit Komfort-Zeitfenstern
- Komfort- und Absenktemperatur als beschreibbare Number-Entitäten
- Wochenplan-Service zum Schreiben von Schaltpunkten
- Wochenplan zwischen Thermostaten übernehmen und als JSON sichern oder wiederherstellen
- Rückgängig-/Wiederholen-Funktion für Änderungen im Wochenplan
- Vorhandene FRITZ!Box-Thermostat-Zeitplanvorlagen direkt in der Lovelace-Karte auswählen, bearbeiten und zurückspeichern
- Für jede erkannte FRITZ!Box-Thermostat-Zeitplanvorlage wird eine eigene Home-Assistant-Sensor-Entität mit Vorlagenname und Zeitplan-Attributen erstellt
- Schreibvorgänge werden nach dem Übertragen durch erneutes Auslesen verifiziert
- Eine leere Woche deaktiviert den Wochen-Timer und setzt die aktuelle Solltemperatur auf die konfigurierte Absenktemperatur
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

## Festes Dashboard „FRITZ!Box Heizung“

Nach Installation oder Update und einem vollständigen Home-Assistant-Neustart erscheint automatisch der zusätzliche Seitenleisten-Eintrag **FRITZ!Box Heizung** (`/fritzbox-wochenprogramm`). Die Seite ist unabhängig von Lovelace und benötigt keine manuelle Ressource oder YAML-Konfiguration.

### Vier Ansichten

- **Übersicht:** automatisch erkannte Thermostate und Gruppen, Ist-/Solltemperatur, Batteriestand (soweit das physische Gerät ihn meldet), Verbindungsstatus, Sondermodi, aktuelles Zeitfenster und nächster Wechsel.
- **Wochenprogramm:** der bewährte vollständige Editor mit explizitem Speichern. Ein Entwurf muss vor einem Thermostat- oder Ansichtswechsel gespeichert bzw. verworfen werden.
- **Heizprofile:** bereits vorhandene, zugeordnete FRITZ!Box-Zeitplanvorlagen und Temperatur-Presets öffnen und bearbeiten. Eine Vorlagenänderung wendet die Vorlage nicht automatisch an.
- **Statistik:** wöchentliche geplante Komfort-/Absenkzeiten je Thermostat; Ist- und Soll-Verläufe öffnen die Home-Assistant-Entitätshistorie.

Fehlende oder ungültige Messwerte werden nicht geschätzt. Die aktuelle FRITZ!Box-Umschaltzeit wird bevorzugt; ein berechneter Wechsel wird ausdrücklich als „laut Wochenplan“ gekennzeichnet. Die Anzeige „Komfort laut Plan“ und der Soll-/Ist-Vergleich sind keine tatsächliche Ventilstellungs- oder Verbrauchsmessung. Gruppen besitzen keinen gemeinsamen Batteriewert. Die Temperaturverläufe verwenden die bereits vorhandenen offiziellen Home-Assistant-Entitäten und deren Recorder-Historie.

### Wochenprogramm

- Automatische Auswahl aller verfügbaren Thermostat-Heizplansensoren dieser Integration.
- Breite Wochenübersicht mit türkisfarbenen Komfortzeiten, Tagesstatus, aktueller Uhrzeit gemäß Home-Assistant-Zeitzone und deutlich erkennbarer Speicherleiste. Die Bearbeitungswerkzeuge sind sofort sichtbar.
- Wochenplan im unterstützten 15-Minuten-Raster bearbeiten: Verschieben/Größe, Komfort einzeichnen und Absenkung einzeichnen.
- Komfort- und Absenktemperaturen, Zeitplanvorlagen, Undo/Redo, Tageskopie und Backup wie in der bestehenden Karte.
- Live-Hervorhebung des aktuellen Zeitfensters **laut gespeichertem Plan**, nicht der tatsächlichen Ventilstellung.
- Automatischer Dark Mode passend zum Home-Assistant-Theme; auf Mobilgeräten bleibt die Wochenübersicht sichtbar und präzise Zeitfelder sind unter „Uhrzeiten genau eingeben“ erreichbar.
- Das feste Dashboard verwendet ein eigenes Web-Component-Element, damit eine ältere im Browser geladene Lovelace-Karte nicht versehentlich das alte Design anzeigt. Der vorhandene Lovelace-Kartentyp bleibt erhalten. Beim Thermostatwechsel muss ein laufender Entwurf erst gespeichert oder abgebrochen werden.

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
    - url: /fritzbox-thermostat-scheduler/thermostat-schedule-card.js?v=0.15.3
      type: module
```

Die Karte zeigt Komfortzeiten für Montag bis Sonntag. Am Desktop erfolgt die Bearbeitung grafisch durch Ziehen im Wochenplan. Auf Smartphones wird beim Bearbeiten stattdessen eine kompakte Eingabeansicht mit Von-/Bis-Uhrzeiten pro Wochentag angezeigt. Komfort- und Absenktemperatur können direkt in der Karte geändert und gespeichert werden. Im Bearbeitungsmodus kann oberhalb des Wochenplans zwischen **Komfort** und **Absenkung** gewählt werden. Anschließend lässt sich im Wochenplan mit gedrückter Maustaste oder per Finger ein rechteckiger Zeitraum über Uhrzeiten und Wochentage aufziehen. Der markierte Uhrzeitbereich wird auf alle berührten Tageszeilen angewendet. Komfort fügt die Zeit hinzu, Absenkung nimmt sie aus bestehenden Komfortzeiten heraus. Die Auswahl funktioniert auch über bereits eingefärbte Bereiche. Start und Ende lassen sich weiterhin über die Balkenkanten verändern. Überschneidende Komfortzeiträume werden zusammengeführt; maximal acht Komfortzeiträume pro Tag sind möglich. Zum Kopieren eines ganzen Tagesplans die Tagesbeschriftung greifen und nach unten oder oben auf einen anderen Tag ziehen; alle dazwischenliegenden Tage übernehmen den gleichen Zeitplan. Über den Vorlagenbereich lassen sich passende, in der FRITZ!Box gespeicherte Thermostat-Zeitplanvorlagen öffnen, inklusive Vorlagenname und Wochenschaltpunkten bearbeiten und zurück in die FRITZ!Box schreiben. Das Bearbeiten einer Vorlage ändert nicht automatisch den aktiven Wochenplan des Thermostats; die Vorlage muss anschließend bei Bedarf in der FRITZ!Box angewendet werden. Beim Speichern wird der vollständige Wochenplan über den Integrationsdienst `fritzbox_thermostat_scheduler.set_weekly_schedule` an die FRITZ!Box übertragen.

## Manuelle Installation

Den Ordner `custom_components/fritzbox_thermostat_scheduler` aus diesem Repository nach
`config/custom_components/fritzbox_thermostat_scheduler` in Home Assistant kopieren und
Home Assistant neu starten.

## Offizielle FRITZ!SmartHome-Integration als Datenquelle

Ab 0.15.1 stammen Ist-/Solltemperatur, Batteriestand, Sondermodi, Komfort-/Eco-Presets und nächste Schaltzeit aus den Entitäten der offiziellen [FRITZ!SmartHome-Integration](https://www.home-assistant.io/integrations/fritzbox/). Seit 0.15.2 bevorzugt die Zuordnung die AIN im HA-Entitätsregister (Integration `fritzbox`); wenn diese nicht übereinstimmt, wird ein eindeutiger vollständiger offizieller Geräte- oder Entitätsname ohne den Zusatz „Heizplan“ gesucht. Mehrdeutige Treffer werden abgelehnt. Nicht zuordenbare Gruppen, deaktivierte oder nicht verfügbare Entitäten werden nicht durch REST-Messwerte ersetzt. Bei fehlenden Werten die zugehörigen Diagnose-Sensoren in Home Assistant aktivieren.

**Direktsteuerung (ab 0.15.3):** In der Raumübersicht kannst du jeden verfügbaren Thermostat ein- oder ausschalten und den aktuellen Sollwert über +/− verändern. Die Befehle gehen an `climate.set_hvac_mode` bzw. `climate.set_temperature` der offiziellen Integration. Wochenprogramme und gespeicherte Presets bleiben unverändert. Eine manuelle Einstellung kann durch den nächsten FRITZ!Box-Schaltzeitpunkt ersetzt werden. Die Anzeige folgt dem bestätigten Home-Assistant-Zustand; bei fehlender Bestätigung oder Fehlern erscheint ein Hinweis auf der Raumkarte.

Die eigenen Wochenzeitprogramme und Zeitplanvorlagen bleiben erhalten. Für die dauerhafte Änderung der Komfort-/Absenk-Presets bleiben die bisherigen Number-Entitäten als Schreibschnittstelle bestehen: Die offizielle Integration bietet nur lesbare Preset-Temperaturen und das Aktivieren eines Preset-Modus. Die eigenen Number-Entitäten lesen ihren Zustand aus den offiziellen Sensoren. Direkte REST-Rücklesevorgänge erfolgen ausschließlich zur Verifikation von Schreibvorgängen. Die zusätzlichen Temperatur-Sensoren aus 0.15.0 werden nicht weiter erstellt; vorhandene alte Registry-Einträge oder Historien werden nicht gelöscht.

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

## Version 0.13.3

- Fehler behoben, durch den sich das Auswahlmenü der FRITZ!Box-Zeitplanvorlagen bei Home-Assistant-Zustandsupdates sofort wieder schloss
- Das Dropdown bleibt jetzt während der Auswahl geöffnet; andere Karteninhalte werden während der Bedienung nicht neu aufgebaut
- Die zuletzt ergänzten sieben Text-Entitäten je FRITZ!Box-Vorlage wurden zurückgenommen, da die Änderung die Verfügbarkeit der bestehenden Text-Entitäten beeinträchtigte
- Die bisherigen Tages-Text-Entitäten der Thermostate sind wiederhergestellt
- Die Vorlagensensoren und die übrige Vorlagenverwaltung bleiben erhalten

## Version 0.13.0

- Neue Sensor-Entität für jede erkannte FRITZ!Box-Thermostat-Zeitplanvorlage
- Der Vorlagensensor stellt Vorlagen-ID, Timer-Modus, Schaltpunkte, Anzahl der Schaltpunkte und zugeordnete Thermostate als Attribute bereit
- Wird dieselbe Vorlage mehreren Thermostaten zugeordnet, entsteht nur ein gemeinsamer Sensor
- Thermostat-Zeitplanvorlagen werden auch bei abweichender Groß-/Kleinschreibung des FRITZ!Box-Merkmals `thermostatTimeTable` erkannt
- Zuordnung der Vorlagen zu Thermostaten vergleicht Geräte-IDs jetzt ohne Beachtung der Groß-/Kleinschreibung und mit bereinigten Leerzeichen
- Zusätzliche Diagnose im Home-Assistant-Log zeigt die Anzahl geladener Thermostatvorlagen
- Fehler behoben, durch den FRITZ!Box-Zeitplanvorlagen nicht angezeigt wurden: Vorlagen werden jetzt über den separaten Endpunkt `/api/v0/smarthome/overview/templates` ausgelesen
- Zugehörige Thermostat-Vorlagen werden anhand ihrer `memberUnitUids` den jeweiligen Geräten zugeordnet
- Vorhandene FRITZ!Box-Thermostat-Zeitplanvorlagen passend zum ausgewählten Thermostat auflisten
- Vorlagenname und wöchentliche Komfort-/Absenk-Schaltpunkte direkt im Zeitplan-Editor bearbeiten
- Änderungen über die FRITZ!Box Smart-Home-REST-API in der ausgewählten Vorlage speichern und durch erneutes Auslesen verifizieren
- Automatisch erzeugte Vorlagen und Vorlagen anderer Gerätetypen werden nicht zur Bearbeitung angeboten
- Fehler beim Speichern einer vollständig leeren Woche behoben: AVM akzeptiert keinen einzelnen Absenk-Schaltpunkt; die leere Woche wird jetzt als deaktivierter Wochen-Timer im manuellen Absenkmodus gespeichert
- Beim Speichern einer leeren Woche wird die aktuelle Solltemperatur auf die konfigurierte Absenktemperatur gesetzt und anschließend zurückgelesen/verifiziert
- Leere Eintragslisten sind im Wochenplan-Service zulässig
- Rückgängig und Wiederholen für Änderungen am Wochenplan
- Vollständigen Wochenplan eines anderen erkannten FRITZ!Box-Thermostats in den aktuellen Entwurf übernehmen
- Wochenplan als JSON-Backup exportieren und aus einer passenden Backup-Datei wiederherstellen
- Übertragung wird erst als erfolgreich bestätigt, wenn der neu ausgelesene FRITZ!Box-Wochenplan mit den gesendeten Schaltpunkten übereinstimmt
- Automatisierte JavaScript-Tests für Zeitplan-Konvertierung, Zusammenführen, Absenkung, Validierung und Undo/Redo
- GitHub Actions führt die neuen Zeitplan-Tests zusätzlich zu den Syntaxprüfungen aus

## Version 0.10.9

- Responsive Bedienung nach Bildschirmgröße: Desktop nutzt die grafische Zieh-Oberfläche im Wochenplan
- Smartphones wechseln im Bearbeitungsmodus automatisch zu direkten Von-/Bis-Uhrzeitfeldern
- Zeitfelder sind auf Touch-Bedienung ausgelegt und bleiben bei Home-Assistant-Zustandsupdates während der Eingabe stabil
- Hinzufügen und Löschen von Zeiträumen bleibt auch in der Smartphone-Eingabeansicht verfügbar

## Version 0.10.8

- Wochenplan-Auswahl wie in der FRITZ!Box-Oberfläche: Zeitbereich diagonal über mehrere Tageszeilen aufziehen
- Derselbe Uhrzeitbereich wird auf alle berührten Wochentage angewendet
- Funktioniert auch beim Ziehen über bereits eingefärbte Komfortbereiche
- Komfort fügt den ausgewählten Bereich hinzu; Absenkung entfernt ihn aus den betroffenen Tagen
- Vorschau zeigt die rechteckige Mehrtages-Auswahl während des Ziehens
- Balkenkanten bleiben zum separaten Ändern von Start und Ende nutzbar

## Version 0.10.7

- Vertikales Ziehen eines Komfortzeitraums überträgt ihn zusätzlich auf alle überstrichenen Wochentage; der ursprüngliche Tag bleibt bestehen
- Horizontales Ziehen verschiebt die Uhrzeit des Zeitraums im 15-Minuten-Raster
- Während des Ziehens werden Kopiervorschauen auf allen betroffenen Tagen angezeigt
- Überschneidungen und mehr als acht Komfortzeiträume an einem betroffenen Tag verhindern die Übernahme
- Bestehende Komfortbalken lassen sich unabhängig vom ausgewählten Einzeichnungsmodus verschieben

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
