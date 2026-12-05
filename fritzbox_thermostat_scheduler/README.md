# FRITZ!Box Thermostat Scheduler 0.5.0

Für FRITZ!Box 5590 / FRITZ!OS 8.20+ / FRITZ!DECT 302.

## Text-Entitäten: Komfortzeiträume je Wochentag

Es gibt eine Text-Entität pro Wochentag und Thermostat. In diese wird nur der/die Komfortzeitraum/-zeiträume eingetragen, zum Beispiel:

`06:30-08:00, 12:40-14:00, 17:00-22:00`

Mehrere Zeiträume mit Komma oder Semikolon trennen. Leerer Text bedeutet: an diesem Tag keine Komfortphase (ganztägig Absenkung).

- Anfang jeder Komfortphase schaltet auf `comfort`.
- Ende jeder Komfortphase schaltet auf `reduced`.
- Andere sechs Wochentage bleiben erhalten.
- Zeiten müssen im 15-Minuten-Raster liegen.
- `24:00` ist als Endzeit erlaubt, z. B. `18:00-24:00`.
- Zeiträume dürfen sich nicht überschneiden und nicht über Mitternacht laufen.

Die Entitäten schreiben nach Änderung automatisch in die FRITZ!Box. Der Wochenplan wird anschließend erneut eingelesen.

Installation: Integrationsordner `custom_components/fritzbox_thermostat_scheduler` ersetzen und Home Assistant neu starten. Bestehenden Heizplan vor dem ersten Schreibtest sichern.


## 0.5.1 – Korrektur HTTP 400
- PUT sendet nur `timer.weekly` und `timerMode`, statt alle vom GET gelieferten Timer-Eigenschaften zurückzusenden.
- HTTP-Fehler zeigen jetzt auch den Antworttext der FRITZ!Box an, damit AVM-Validierungsfehler im Home-Assistant-Protokoll sichtbar werden.


## 0.5.2 – AVM collection parity
AVM verlangt für `timer.weekly` bei Thermostaten genau einen oder eine gerade Anzahl Schaltpunkte. Die Wochenumwandlung erzeugt jetzt zyklische Übergänge, fasst direkt aneinandergrenzende Komfortintervalle zusammen und prüft die Anzahl vor dem HTTP-Aufruf. Bei ungültigen Bestandsdaten wird lokal abgebrochen, statt einen fehlerhaften Zeitplan an die FRITZ!Box zu senden.


## 0.6.0 – Grafischer Lovelace-Wochenplan
Die sieben Tages-Text-Entitäten bleiben erhalten und sind die maßgebliche Schnittstelle. Die Karte bietet Von/Bis-Felder, mehrere Komfortintervalle pro Tag, Hinzufügen/Entfernen und speichert über `text.set_value`. Dadurch wird dieselbe validierte FRITZ!Box-Schreibroutine wie bei den Text-Entitäten verwendet.

Ressource als JavaScript-Modul registrieren: `/local/fritzbox-thermostat-weekly-card.js`

Beispiel:
```yaml
type: custom:fritzbox-thermostat-weekly-card
title: Heizung Wohnzimmer
entities:
  monday: text.wohnzimmer_heizzeiten_montag
  tuesday: text.wohnzimmer_heizzeiten_dienstag
  wednesday: text.wohnzimmer_heizzeiten_mittwoch
  thursday: text.wohnzimmer_heizzeiten_donnerstag
  friday: text.wohnzimmer_heizzeiten_freitag
  saturday: text.wohnzimmer_heizzeiten_samstag
  sunday: text.wohnzimmer_heizzeiten_sonntag
```
Die Entity-IDs ggf. anhand der tatsächlich in Home Assistant angezeigten IDs anpassen.


## 0.7.0 – Wochenraster mit Drag & Drop
Die Lovelace-Karte zeigt sieben Tageszeilen und eine 00–24-Uhr-Zeitachse. Auf freie Flächen ziehen erstellt Komfortzeiten, Blöcke lassen sich verschieben, und die seitlichen Griffe ändern Anfang/Ende. Neue Zeiträume, die über Mitternacht laufen, werden beim Speichern auf die betroffenen Tages-Text-Entitäten aufgeteilt. Die sieben Text-Entitäten bleiben erhalten und werden über `text.set_value` beschrieben.


## 0.7.2 – Karteninitialisierung und tageübergreifende Blöcke
- Shadow DOM wird einmalig im Konstruktor angelegt; `setConfig` kann wiederholt aufgerufen werden.
- Kartenkonfiguration validiert die sieben erforderlichen Text-Entitäten.
- Wochenblöcke werden intern als absolute Wochenminuten gespeichert und beim Rendern über Tagesgrenzen geteilt.
- Verschieben und Anpassen über Mitternacht hinweg möglich; Speichern teilt Intervalle korrekt auf Tages-Text-Entitäten auf und verwendet `24:00` als Tagesende.
- Karte belegt die verfügbare Kartenbreite; Zeitachse kann bei schmalen Spalten horizontal scrollen.


## 0.7.3 – Breite der Lovelace-Karte
Die Custom-Card und `ha-card` erzwingen jetzt explizit die volle vom Sections-Raster zugewiesene Breite (`width:100%`, `max-width:none`, Stretch-Ausrichtung). Die Zeitachse bleibt bei schmalen Ansichten horizontal scrollbar.


## 0.7.4 – Native Sections grid sizing
Implementiert `getGridOptions()` gemäß Home-Assistant-Custom-Card-API. Die Karte fordert im Sections-Dashboard `columns: "full"` und `rows: "auto"` an. Damit wird nicht nur CSS-Breite gesetzt, sondern die Rastergröße direkt an Home Assistant gemeldet.


## 0.8.0 – Drag & Drop und automatische Übertragung
- Pointer-Erkennung innerhalb des Shadow DOM über Track-Geometrie statt `shadowRoot.elementFromPoint`.
- Ziehen zum Erstellen, Verschieben und Anpassen von Komfortzeiten; tageübergreifende Bewegungen werden unterstützt.
- Änderungen werden nach Loslassen automatisch übertragen; kein Speichern-Knopf mehr nötig.
- Nur tatsächlich geänderte Tages-Text-Entitäten werden geschrieben.
- Schreibvorgänge werden serialisiert; während eines laufenden Schreibens vorgenommene Änderungen werden anschließend erneut übertragen.
- Der Status zeigt automatische Übertragung, Erfolg und Fehler an.


## 0.8.1 – Zusammenhängende tageübergreifende Komfortzeiten
- Beim Einlesen werden direkt aneinandergrenzende Tagesfragmente (z. B. Mo 22:00–24:00 und Di 00:00–06:00) zu einem logischen, tageübergreifenden Block verbunden.
- Solche Blöcke können als Ganzes über Tagesgrenzen verschoben und an den Endgriffen verlängert/verkürzt werden.
- Beim Speichern werden sie automatisch wieder auf die jeweiligen Tages-Text-Entitäten aufgeteilt.
- Pointer-Capture stabilisiert Ziehbewegungen über Zeilen und Zwischenräume hinweg.


## 0.9.0 – Wochenweites Zeichnen mit Temperaturmodus
- Entfernt den Button „+ Zeitraum“.
- Auswahl zwischen Komforttemperatur und Absenktemperatur.
- Ziehen auf der Wochenmatrix zeichnet den gewählten Modus über Tagesgrenzen hinweg.
- Komfort-Zeichnen fügt Komfortintervalle hinzu und führt angrenzende/überlappende Intervalle zusammen.
- Absenk-Zeichnen entfernt Komfortintervalle im markierten Bereich; die FRITZ!Box erhält weiterhin die bestehenden Tages-Text-Entitäten mit Komfort-Zeiträumen.
- Bestehende Komfortblöcke können im Komfortmodus weiterhin verschoben und an den Griffen angepasst werden.
- Änderungen werden automatisch übertragen.


## 0.9.1 – Rechteckige Wochen-Auswahl wie in FRITZ!Box
- Ziehen über mehrere Tageszeilen erzeugt keine durchgehende Zeitspanne über 24-Stunden-Grenzen mehr.
- Das horizontale Zeitfenster wird auf jeden vertikal überstrichenen Tag einzeln angewendet.
- Beispiel: Montag 08:00 bis Mittwoch 10:00 markiert Montag, Dienstag und Mittwoch jeweils 08:00–10:00.
- Komfortmodus fügt diese Tagesintervalle hinzu; Absenkmodus entfernt Komfortzeiten in genau diesen Intervallen.
- Die Vorschau zeigt die rechteckige Auswahl während des Ziehens.

## 0.9.2 – Tagesintervalle bleiben getrennt

- Beim Laden werden Komfortintervalle nicht mehr über Mitternacht zusammengeführt.
- Beim Zeichnen über mehrere Wochentage wird das Zeitfenster pro Tag als eigener Block angelegt.
- Verschieben und Ändern der Blockgrenzen bleibt auf den jeweiligen Tag beschränkt.


## 0.9.3 – FRITZ!Box-ähnliche Bedienoberfläche

- Werkzeugauswahl für Komfort- und Absenktemperatur im Stil der FRITZ!Box
- Dialog „Zeitraum eintragen“ mit Zustand, Wochentagen sowie Von-/Bis-Uhrzeit
- Mehrere ausgewählte Tage erhalten jeweils ein eigenes Tagesintervall; Tageslücken bleiben erhalten
- Bestehende Zeiträume werden beim Laden nicht mehr über Mitternacht zusammengeführt
- Verschieben und Ändern der Blockgrenzen bleibt auf den jeweiligen Tag beschränkt


## 0.9.4 – Dialog bleibt geöffnet

Verhindert, dass regelmäßige Home-Assistant-Statusupdates das Dialogfenster „Zeitraum eintragen“ während der Bearbeitung schließen.


## 0.9.6 – Wochentagsbereich im Dialog

Bei der Funktion „Zeitraum eintragen“ werden alle Tage zwischen dem ersten und letzten ausgewählten Wochentag eingeschlossen.


## 0.9.7 – Beschreibbare Temperatur-Presets

Zusätzlich zu den Heizzeiten werden pro Thermostat zwei native Number-Entitäten angelegt:
- **Komforttemperatur** (`number.…_komforttemperatur`)
- **Absenktemperatur** (`number.…_absenktemperatur`)

Beide Werte werden aus der FRITZ!Box-Konfiguration gelesen und sind über Home Assistant beschreibbar. Zulässig sind 8–28 °C in 0,5-°C-Schritten. Änderungen werden über die FRITZ!Box Smart-Home REST-API gespeichert und anschließend neu eingelesen.


## 0.9.8 – Fix: Temperatur-Presets schreiben

Korrigiert den Schreibaufruf für Komfort- und Absenktemperatur:
- verwendet `PUT /api/v0/smarthome/overview/units/{UID}`
- sendet `thermostatInterface` innerhalb von `interfaces`
- liest den Wert nach dem Schreiben erneut aus
- meldet einen Fehler, wenn die FRITZ!Box den Wert nicht übernommen hat


## 0.9.9 – Fix 2: Dauerhafte Komfort-/Absenktemperatur

Komfort- und Absenktemperaturen werden über
`PUT /api/v0/smarthome/configuration/units/{UID}` mit dem
Body-Feld `interfaces.thermostatInterface` geschrieben.
Die Kontrolle liest den Wert ebenfalls über `GET /configuration/units/{UID}`
zurück. Der `/overview/units`-Endpunkt ist für den aktuellen Sollwert und
nicht für diese persistenten Presets vorgesehen.
