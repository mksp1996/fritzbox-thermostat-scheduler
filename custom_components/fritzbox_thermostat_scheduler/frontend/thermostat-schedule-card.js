const DOMAIN = "fritzbox_thermostat_scheduler";
const DAY_NAMES = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
const DAY_MINUTES = 1440;
const WEEK_MINUTES = 7 * DAY_MINUTES;

class FritzboxThermostatScheduleCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = null;
    this._hass = null;
    this._editing = false;
    this._draft = null;
    this._busy = false;
    this._message = "";
    this._error = "";
    this._drag = null;
    this._drawPreset = "comfort";
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Bitte eine Heizplan-Sensor-Entität unter 'entity' angeben.");
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    // Preserve focused temperature fields while HA sends unrelated state updates.
    var focused = this.shadowRoot && this.shadowRoot.activeElement;
    if (this._drag || (focused && focused.matches && focused.matches("[data-temperature]"))) return;
    this._render();
  }

  static getConfigElement() {
    return document.createElement("fritzbox-thermostat-schedule-card-editor");
  }

  static getStubConfig() {
    return { entity: "" };
  }

  getCardSize() { return 7; }

  _escape(value) {
    return String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  _formatTime(minutes, displayEnd) {
    if (minutes === DAY_MINUTES && displayEnd) return "24:00";
    return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
  }

  _parseTime(value, isEnd) {
    if (isEnd && value === "00:00") return DAY_MINUTES;
    var match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || "");
    if (!match) throw new Error("Bitte gültige Uhrzeiten eingeben.");
    return Number(match[1]) * 60 + Number(match[2]);
  }

  _findPresetEntity(unitUid, preset) {
    if (!this._hass || !unitUid) return null;
    return Object.keys(this._hass.states).find((entityId) => {
      var candidate = this._hass.states[entityId];
      var attrs = candidate && candidate.attributes ? candidate.attributes : {};
      return attrs.unit_uid === unitUid && attrs.preset === preset;
    }) || null;
  }

  _scheduleFromState(state) {
    var raw = state && state.attributes ? state.attributes.weekly_schedule : null;
    if (!Array.isArray(raw)) return [];
    return raw.map(function (item) {
      return { time: Number(item.time), preset: String(item.preset || item.temperaturePreset || "").toLowerCase() };
    }).filter(function (item) {
      return Number.isInteger(item.time) && item.time >= 0 && item.time < WEEK_MINUTES &&
        ["comfort", "reduced"].includes(item.preset);
    }).sort(function (a, b) { return a.time - b.time; });
  }

  _intervalsForDay(schedule, dayIndex) {
    var dayStart = dayIndex * DAY_MINUTES;
    var dayEnd = dayStart + DAY_MINUTES;
    var previous = schedule.filter(function (item) { return item.time < dayStart; }).at(-1);
    // The timer is cyclic: Sunday's last preset is active at Monday 00:00.
    var active = (previous && previous.preset) || (schedule.length ? schedule[schedule.length - 1].preset : "reduced");
    var activeStart = active === "comfort" ? 0 : null;
    var intervals = [];
    schedule.forEach(function (item) {
      if (item.time < dayStart || item.time >= dayEnd) return;
      var minute = item.time - dayStart;
      if (item.preset === "comfort" && active !== "comfort") {
        activeStart = minute;
        active = "comfort";
      } else if (item.preset === "reduced" && active === "comfort") {
        if (activeStart !== null && minute > activeStart) intervals.push({ start: activeStart, end: minute });
        activeStart = null;
        active = "reduced";
      }
    });
    if (active === "comfort" && activeStart !== null && activeStart < DAY_MINUTES) {
      intervals.push({ start: activeStart, end: DAY_MINUTES });
    }
    return intervals;
  }

  _makeDraft(schedule) {
    var self = this;
    return DAY_NAMES.map(function (_, day) {
      return self._intervalsForDay(schedule, day).map(function (item) {
        return { start: item.start, end: item.end };
      });
    });
  }

  _defaultInterval(existing) {
    for (var start = 6 * 60; start <= 21 * 60; start += 30) {
      var end = start + 60;
      if (!existing.some(function (item) { return start < item.end && end > item.start; })) {
        return { start: start, end: end };
      }
    }
    return { start: 0, end: 60 };
  }

  _validateDraft() {
    for (var day = 0; day < 7; day += 1) {
      var periods = this._draft[day].slice().sort(function (a, b) { return a.start - b.start; });
      if (periods.length > 8) throw new Error(DAY_NAMES[day] + ": maximal 8 Komfortzeiträume.");
      var previousEnd = -1;
      for (var i = 0; i < periods.length; i += 1) {
        var period = periods[i];
        if (!Number.isInteger(period.start) || !Number.isInteger(period.end) ||
            period.start < 0 || period.start >= DAY_MINUTES ||
            period.end <= period.start || period.end > DAY_MINUTES) {
          throw new Error(DAY_NAMES[day] + ": Ende muss nach dem Anfang liegen.");
        }
        if (period.start % 15 || period.end % 15) throw new Error(DAY_NAMES[day] + ": Zeiten müssen im 15-Minuten-Raster liegen.");
        if (period.start < previousEnd) throw new Error(DAY_NAMES[day] + ": Komfortzeiträume dürfen sich nicht überschneiden.");
        previousEnd = period.end;
      }
    }
  }

  _buildEntries() {
    var events = new Map();
    function addEvent(minute, preset) {
      var normalized = ((minute % WEEK_MINUTES) + WEEK_MINUTES) % WEEK_MINUTES;
      if (!events.has(normalized)) events.set(normalized, new Set());
      events.get(normalized).add(preset);
    }
    for (var day = 0; day < 7; day += 1) {
      var base = day * DAY_MINUTES;
      this._draft[day].forEach(function (period) {
        addEvent(base + period.start, "comfort");
        addEvent(base + period.end, "reduced");
      });
    }
    var transitions = [];
    events.forEach(function (presets, time) {
      // Adjacent comfort periods form one continuous period.
      if (presets.size === 1) transitions.push({ time: time, temperaturePreset: Array.from(presets)[0] });
    });
    transitions.sort(function (a, b) { return a.time - b.time; });
    if (transitions.length === 0) {
      var allWeekComfort = this._draft.every(function (periods) {
        return periods.length === 1 && periods[0].start === 0 && periods[0].end === DAY_MINUTES;
      });
      return [{ time: 0, temperaturePreset: allWeekComfort ? "comfort" : "reduced" }];
    }
    if (transitions.length % 2 !== 0) throw new Error("Der Wochenplan ergibt eine ungerade Zahl von Schaltpunkten. Bitte Zeiten prüfen.");
    return transitions;
  }

  _timeline(intervals, dayIndex) {
    var self = this;
    var bars = intervals.map(function (period, index) {
      var left = (period.start / DAY_MINUTES) * 100;
      var width = ((period.end - period.start) / DAY_MINUTES) * 100;
      var label = self._formatTime(period.start, false) + "–" + self._formatTime(period.end, true);
      var handles = self._editing
        ? '<span class="drag-handle start" data-drag-edge="start" title="Startzeit ziehen"></span>' +
          '<span class="drag-handle end" data-drag-edge="end" title="Endzeit ziehen"></span>'
        : "";
      return '<div class="bar' + (self._editing ? ' draggable' : '') + '" data-day="' + dayIndex +
        '" data-index="' + index + '" style="left:' + left + "%;width:" + width + '%" title="' +
        self._escape(label) + '">' + handles + '<span class="bar-label">' +
        (width > 13 ? self._escape(label) : "") + "</span></div>";
    }).join("");
    return '<div class="track' + (this._editing ? ' draw-enabled' : '') + '" data-day="' + dayIndex + '">' + bars + "</div>";
  }

  _renderChart(draft) {
    var self = this;
    var rows = draft.map(function (intervals, day) {
      var copyHandle = self._editing
        ? '<button class="copy-day-handle" data-copy-day="' + day + '" title="Tagesplan auf andere Tage kopieren" aria-label="' +
          DAY_NAMES[day] + ' kopieren">↕</button>'
        : "";
      return '<div class="chart-row" data-day-row="' + day + '"><div class="day-name"><span>' +
        DAY_NAMES[day] + "</span>" + copyHandle + "</div>" + self._timeline(intervals, day) + "</div>";
    }).join("");
    return '<div class="hours"><div class="hours-spacer"></div><div class="hour-labels">' +
      '<span>00</span><span>06</span><span>12</span><span>18</span><span>24 Uhr</span></div></div>' +
      '<div class="chart">' + rows + '</div><div class="legend">' +
      '<span><i class="comfort-dot"></i>Komfort</span><span><i class="reduced-dot"></i>Absenkung</span></div>';
  }

  _renderEditor() {
    var self = this;
    return this._draft.map(function (periods, day) {
      var entries = periods.map(function (period, index) {
        return '<div class="period"><label><span class="sr-only">Von</span><input type="time" step="900" value="' +
          self._formatTime(period.start, false) + '" data-day="' + day + '" data-index="' + index +
          '" data-field="start" aria-label="' + DAY_NAMES[day] + ' Beginn"></label><span class="to">bis</span>' +
          '<label><span class="sr-only">Bis</span><input type="time" step="900" value="' +
          self._formatTime(period.end === DAY_MINUTES ? 0 : period.end, false) + '" data-day="' + day + '" data-index="' + index +
          '" data-field="end" aria-label="' + DAY_NAMES[day] + ' Ende"></label>' +
          '<button class="remove" data-action="remove" data-day="' + day + '" data-index="' + index +
          '" aria-label="Zeitraum löschen" title="Zeitraum löschen">×</button></div>';
      }).join("");
      return '<section class="edit-day"><h4>' + DAY_NAMES[day] + "</h4>" +
        (entries || '<div class="empty">Keine Komfortzeit</div>') +
        '<button class="add" data-action="add" data-day="' + day + '">＋ Zeitraum hinzufügen</button></section>';
    }).join("");
  }

  _render() {
    if (!this.shadowRoot || !this._config || !this._hass) return;
    var state = this._hass.states[this._config.entity];
    if (!state) {
      this.shadowRoot.innerHTML = '<ha-card><div class="pad">Heizplan-Entität nicht gefunden: ' +
        this._escape(this._config.entity) + "</div></ha-card>";
      return;
    }
    var attributes = state.attributes || {};
    var schedule = this._scheduleFromState(state);
    var source = this._draft || this._makeDraft(schedule);
    var name = this._config.name || attributes.friendly_name || state.state || "Thermostat";
    var comfort = attributes.comfort_temperature;
    var reduced = attributes.reduced_temperature;
    var self = this;
    function formatTemp(value) {
      return value === undefined || value === null ? "–" : Number(value).toLocaleString("de-DE") + " °C";
    }

    var styles = [
      ":host{display:block} ha-card{padding:18px;color:var(--primary-text-color)}",
      ".head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}",
      "h3{margin:0;font-size:1.15rem;font-weight:600}.subtitle{color:var(--secondary-text-color);font-size:.86rem;margin-top:4px}",
      ".temps{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 12px}.temp{padding:7px 10px;border-radius:9px;background:var(--secondary-background-color);font-size:.86rem}.temperature-editor{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 18px}.temperature-field{display:flex;align-items:center;gap:6px;padding:6px 9px;border-radius:9px;background:var(--secondary-background-color);font-size:.82rem}.temperature-input{width:64px;padding:6px;border:1px solid var(--divider-color);border-radius:7px;background:var(--card-background-color);color:var(--primary-text-color);font:inherit;text-align:center}.temperature-save{background:var(--secondary-background-color);color:var(--primary-text-color);border:1px solid var(--divider-color);padding:7px 10px;border-radius:8px;font-size:.82rem}",
      ".temp strong{margin-left:5px;font-weight:600}.hours{display:grid;grid-template-columns:78px minmax(0,1fr);gap:8px;color:var(--secondary-text-color);font-size:.72rem;margin-bottom:5px}",
      ".hour-labels{display:flex;justify-content:space-between;align-items:center;min-width:0}.hour-labels span{display:block;white-space:nowrap}.chart{display:grid;gap:9px}",
      ".chart-row{display:grid;grid-template-columns:78px minmax(0,1fr);align-items:center;gap:8px;border-radius:7px;padding:1px 3px;margin:0 -3px}.chart-row.copy-target{background:var(--primary-color);background:color-mix(in srgb,var(--primary-color) 13%,transparent);outline:1px dashed var(--primary-color)}.day-name{font-size:.82rem;display:flex;align-items:center;justify-content:space-between;gap:3px}.copy-day-handle{background:transparent;color:var(--secondary-text-color);padding:0 4px;line-height:1.2;font-size:1.15rem;cursor:grab;touch-action:none}.copy-day-handle:active{color:var(--primary-color)}",
      ".track{position:relative;height:27px;border-radius:6px;overflow:hidden;background:repeating-linear-gradient(to right,transparent 0,transparent calc(25% - 1px),var(--divider-color) calc(25% - 1px),var(--divider-color) 25%),var(--secondary-background-color)}.track.draw-enabled{cursor:crosshair}",
      ".bar{position:absolute;top:3px;bottom:3px;border-radius:4px;background:var(--warning-color,#e6a23c);color:#241b0b;font-size:.68rem;line-height:21px;text-align:center;white-space:nowrap;overflow:hidden;padding:0 2px;box-sizing:border-box}",
      ".bar.draggable{cursor:grab;touch-action:none;user-select:none}.bar.dragging{z-index:8;cursor:grabbing;filter:brightness(.93)}.bar-label{pointer-events:none}",
      ".drag-handle{position:absolute;top:0;bottom:0;width:10px;z-index:3;cursor:ew-resize;touch-action:none;background:rgba(0,0,0,.16)}.drag-handle.start{left:0;border-left:3px solid rgba(0,0,0,.4)}.drag-handle.end{right:0;border-right:3px solid rgba(0,0,0,.4)}",
      ".legend{display:flex;gap:18px;margin:13px 0 4px 86px;color:var(--secondary-text-color);font-size:.75rem}.legend span{display:flex;align-items:center;gap:6px}",
      ".legend i{width:9px;height:9px;border-radius:3px;display:inline-block;background:var(--warning-color,#e6a23c)}.legend .reduced-dot{background:var(--secondary-background-color);border:1px solid var(--divider-color)}",
      ".actions{display:flex;justify-content:flex-end;gap:8px;margin-top:17px}button{border:0;border-radius:8px;padding:9px 13px;font:inherit;cursor:pointer}",
      "button:disabled{opacity:.55;cursor:wait}.primary{background:var(--primary-color);color:var(--text-primary-color,white)}.secondary{background:var(--secondary-background-color);color:var(--primary-text-color)}",
      ".draw-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0 12px}.draw-label{font-size:.8rem;color:var(--secondary-text-color);margin-right:3px}.preset-button{border:1px solid var(--divider-color);background:var(--secondary-background-color);color:var(--primary-text-color);padding:7px 11px;border-radius:8px;font-size:.82rem}.preset-button.selected{border-color:var(--primary-color);box-shadow:inset 0 0 0 1px var(--primary-color);background:var(--primary-color);color:var(--text-primary-color,white)}",
      ".draw-preview{position:absolute;top:3px;bottom:3px;z-index:5;pointer-events:none;border-radius:4px;box-sizing:border-box}.draw-preview.comfort{background:var(--warning-color,#e6a23c);opacity:.85}.draw-preview.reduced{background:var(--secondary-background-color);border:2px dashed var(--primary-color);opacity:.95}",
      ".editor{margin-top:18px;border-top:1px solid var(--divider-color);padding-top:14px}.editor-note{color:var(--secondary-text-color);font-size:.8rem;margin-bottom:12px}",
      ".edit-day{display:grid;grid-template-columns:96px minmax(0,1fr);gap:7px 10px;padding:9px 0;border-bottom:1px solid var(--divider-color)}",
      ".edit-day h4{margin:6px 0 0;font-size:.88rem;font-weight:600}.period{grid-column:2;display:flex;align-items:center;gap:7px}",
      "input{width:105px;box-sizing:border-box;padding:7px 6px;border:1px solid var(--divider-color);border-radius:7px;background:var(--card-background-color);color:var(--primary-text-color);font:inherit}",
      ".to{color:var(--secondary-text-color);font-size:.82rem}.remove{background:transparent;color:var(--error-color);font-size:1.25rem;padding:2px 8px}",
      ".add{grid-column:2;justify-self:start;background:transparent;color:var(--primary-color);padding:5px 0;font-size:.82rem}",
      ".empty{grid-column:2;color:var(--secondary-text-color);font-size:.8rem;padding:4px 0}.notice{margin-top:10px;font-size:.82rem;color:var(--success-color,var(--primary-color))}",
      ".error{margin-top:10px;font-size:.82rem;color:var(--error-color)}.pad{padding:16px}",
      ".sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",
      "@media(max-width:500px){ha-card{padding:13px}.chart-row,.hours{grid-template-columns:68px 1fr}.edit-day{grid-template-columns:76px minmax(0,1fr)}input{width:92px}.legend{margin-left:76px}}"
    ].join("");

    var drawControls = "";
    var editor = "";
    if (this._editing) {
      drawControls = '<div class="draw-tools"><span class="draw-label">Einzeichnen:</span>' +
        '<button class="preset-button' + (this._drawPreset === "comfort" ? ' selected' : '') +
        '" data-action="preset-comfort">Komfort ' + this._escape(formatTemp(comfort)) + '</button>' +
        '<button class="preset-button' + (this._drawPreset === "reduced" ? ' selected' : '') +
        '" data-action="preset-reduced">Absenkung ' + this._escape(formatTemp(reduced)) + '</button></div>';
      editor = '<div class="editor-note">Auf einer Tageszeile ziehen, um einen Zeitraum einzuzeichnen. Vorhandene Balken lassen sich verschieben oder an den Kanten ändern. 15-Minuten-Raster.</div>' +
        '<div class="editor">' + this._renderEditor() + '</div><div class="actions"><button class="secondary" data-action="cancel"' +
        (this._busy ? " disabled" : "") + '>Abbrechen</button><button class="primary" data-action="save"' +
        (this._busy ? " disabled" : "") + ">" + (this._busy ? "Speichere …" : "Änderungen speichern") + "</button></div>";
    } else {
      editor = '<div class="actions"><button class="primary" data-action="edit">Zeiten bearbeiten</button></div>';
    }

    this.shadowRoot.innerHTML = "<style>" + styles + "</style>" +
      '<ha-card><div class="head"><div><h3>' + this._escape(name) + '</h3><div class="subtitle">Wochenzeitplan · 7 Tage</div></div>' +
      '<ha-icon icon="mdi:calendar-clock"></ha-icon></div><div class="temps"><div class="temp">Komfort<strong>' +
      this._escape(formatTemp(comfort)) + '</strong></div><div class="temp">Absenkung<strong>' +
      this._escape(formatTemp(reduced)) + "</strong></div></div>" +
      '<div class="temperature-editor"><label class="temperature-field">Komfort °C <input class="temperature-input" type="number" min="8" max="28" step="0.5" data-temperature="comfort" value="' +
      this._escape(comfort === undefined || comfort === null ? "" : Number(comfort).toFixed(1)) + '"></label>' +
      '<label class="temperature-field">Absenkung °C <input class="temperature-input" type="number" min="8" max="28" step="0.5" data-temperature="reduced" value="' +
      this._escape(reduced === undefined || reduced === null ? "" : Number(reduced).toFixed(1)) + '"></label>' +
      '<button class="temperature-save" data-action="save-temperatures"' + (this._busy ? " disabled" : "") + '>Temperaturen speichern</button></div>' +
      drawControls + this._renderChart(source) + editor +
      (this._error ? '<div class="error" role="alert">' + this._escape(this._error) + "</div>" : "") +
      (this._message ? '<div class="notice" role="status">' + this._escape(this._message) + "</div>" : "") + "</ha-card>";

    this.shadowRoot.querySelectorAll("button[data-action]").forEach(function (button) {
      button.addEventListener("click", function (event) { self._handleAction(event.currentTarget); });
    });
    this.shadowRoot.querySelectorAll("input[data-field]").forEach(function (input) {
      input.addEventListener("change", function (event) { self._handleTimeChange(event.currentTarget); });
    });
    this.shadowRoot.querySelectorAll(".bar.draggable").forEach(function (bar) {
      bar.addEventListener("pointerdown", function (event) { self._beginDrag(event); });
    });
    this.shadowRoot.querySelectorAll(".track").forEach(function (track) {
      track.addEventListener("pointerdown", function (event) { self._beginDraw(event); });
    });
    this.shadowRoot.querySelectorAll(".copy-day-handle").forEach(function (handle) {
      handle.addEventListener("pointerdown", function (event) { self._beginCopyDay(event); });
    });
  }

  _beginCopyDay(event) {
    if (!this._editing || this._busy || this._drag ||
        (event.button !== undefined && event.button !== 0)) return;
    var handle = event.currentTarget;
    var sourceDay = Number(handle.dataset.copyDay);
    var snapshot = (this._draft[sourceDay] || []).map(function (period) {
      return { start: period.start, end: period.end };
    });
    var drag = {
      kind: "copy-day",
      handle: handle,
      sourceDay: sourceDay,
      targetDay: sourceDay,
      snapshot: snapshot,
      pointerId: event.pointerId
    };
    this._drag = drag;
    if (typeof handle.setPointerCapture === "function") handle.setPointerCapture(event.pointerId);
    drag.onMove = (moveEvent) => this._moveCopyDay(moveEvent);
    drag.onUp = (upEvent) => {
      if (upEvent.pointerId === drag.pointerId) this._finishCopyDay(false);
    };
    drag.onCancel = (cancelEvent) => {
      if (cancelEvent.pointerId === drag.pointerId) this._finishCopyDay(true);
    };
    handle.addEventListener("pointermove", drag.onMove);
    handle.addEventListener("pointerup", drag.onUp);
    handle.addEventListener("pointercancel", drag.onCancel);
    event.preventDefault();
    event.stopPropagation();
  }

  _moveCopyDay(event) {
    var drag = this._drag;
    if (!drag || drag.kind !== "copy-day" || event.pointerId !== drag.pointerId) return;
    var rows = Array.from(this.shadowRoot.querySelectorAll(".chart-row[data-day-row]"));
    if (!rows.length) return;
    var nearest = rows.reduce(function (best, row) {
      var rect = row.getBoundingClientRect();
      var center = rect.top + rect.height / 2;
      var distance = Math.abs(event.clientY - center);
      return !best || distance < best.distance ? { day: Number(row.dataset.dayRow), distance: distance } : best;
    }, null);
    drag.targetDay = nearest ? nearest.day : drag.sourceDay;
    var low = Math.min(drag.sourceDay, drag.targetDay);
    var high = Math.max(drag.sourceDay, drag.targetDay);
    rows.forEach(function (row) {
      var day = Number(row.dataset.dayRow);
      row.classList.toggle("copy-target", day !== drag.sourceDay && day >= low && day <= high);
    });
    event.preventDefault();
  }

  _finishCopyDay(cancelled) {
    var drag = this._drag;
    if (!drag || drag.kind !== "copy-day") return;
    drag.handle.removeEventListener("pointermove", drag.onMove);
    drag.handle.removeEventListener("pointerup", drag.onUp);
    drag.handle.removeEventListener("pointercancel", drag.onCancel);
    if (typeof drag.handle.releasePointerCapture === "function" &&
        drag.handle.hasPointerCapture && drag.handle.hasPointerCapture(drag.pointerId)) {
      drag.handle.releasePointerCapture(drag.pointerId);
    }
    this.shadowRoot.querySelectorAll(".chart-row.copy-target").forEach(function (row) {
      row.classList.remove("copy-target");
    });
    if (!cancelled && drag.targetDay !== drag.sourceDay) {
      var low = Math.min(drag.sourceDay, drag.targetDay);
      var high = Math.max(drag.sourceDay, drag.targetDay);
      for (var day = low; day <= high; day += 1) {
        if (day !== drag.sourceDay) {
          this._draft[day] = drag.snapshot.map(function (period) {
            return { start: period.start, end: period.end };
          });
        }
      }
      this._message = "Tagesplan von " + DAY_NAMES[drag.sourceDay] +
        " auf " + (high - low) + " weiteren Tag(e) kopiert.";
      this._error = "";
    }
    this._drag = null;
    this._render();
  }

  _snapMinute(clientX, track) {
    var rect = track.getBoundingClientRect();
    if (!rect.width) return 0;
    var fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.max(0, Math.min(DAY_MINUTES, Math.round((fraction * DAY_MINUTES) / 15) * 15));
  }

  _beginDraw(event, trackOverride) {
    if (!this._editing || this._busy || this._drag ||
        (event.button !== undefined && event.button !== 0)) return;

    var track = trackOverride || event.currentTarget;
    var day = Number(track.dataset.day);
    var startMinute = this._snapMinute(event.clientX, track);
    startMinute = Math.min(startMinute, DAY_MINUTES - 15);
    var preview = document.createElement("div");
    preview.className = "draw-preview " + this._drawPreset;
    track.appendChild(preview);

    var drag = {
      kind: "draw",
      track: track,
      day: day,
      preset: this._drawPreset,
      pointerId: event.pointerId,
      startMinute: startMinute,
      currentMinute: startMinute,
      preview: preview
    };
    this._drag = drag;
    if (typeof track.setPointerCapture === "function") track.setPointerCapture(event.pointerId);
    drag.onMove = (moveEvent) => this._moveDraw(moveEvent);
    drag.onUp = (upEvent) => {
      if (upEvent.pointerId === drag.pointerId) this._finishDraw(false);
    };
    drag.onCancel = (cancelEvent) => {
      if (cancelEvent.pointerId === drag.pointerId) this._finishDraw(true);
    };
    track.addEventListener("pointermove", drag.onMove);
    track.addEventListener("pointerup", drag.onUp);
    track.addEventListener("pointercancel", drag.onCancel);
    this._updateDrawPreview(drag);
    event.preventDefault();
    event.stopPropagation();
  }

  _updateDrawPreview(drag) {
    var start = Math.min(drag.startMinute, drag.currentMinute);
    var end = Math.max(drag.startMinute, drag.currentMinute);
    drag.preview.style.left = (start / DAY_MINUTES * 100) + "%";
    drag.preview.style.width = (Math.max(15, end - start) / DAY_MINUTES * 100) + "%";
  }

  _moveDraw(event) {
    var drag = this._drag;
    if (!drag || drag.kind !== "draw" || event.pointerId !== drag.pointerId) return;
    drag.currentMinute = this._snapMinute(event.clientX, drag.track);
    this._updateDrawPreview(drag);
    event.preventDefault();
  }

  _mergeComfortPeriods(periods) {
    var sorted = periods.slice().sort(function (a, b) { return a.start - b.start; });
    var merged = [];
    sorted.forEach(function (period) {
      var last = merged[merged.length - 1];
      if (last && period.start <= last.end) {
        last.end = Math.max(last.end, period.end);
      } else {
        merged.push({ start: period.start, end: period.end });
      }
    });
    return merged;
  }

  _subtractReducedPeriod(periods, start, end) {
    var result = [];
    periods.forEach(function (period) {
      if (end <= period.start || start >= period.end) {
        result.push({ start: period.start, end: period.end });
        return;
      }
      if (start > period.start) result.push({ start: period.start, end: start });
      if (end < period.end) result.push({ start: end, end: period.end });
    });
    return result;
  }

  _finishDraw(cancelled) {
    var drag = this._drag;
    if (!drag || drag.kind !== "draw") return;

    drag.track.removeEventListener("pointermove", drag.onMove);
    drag.track.removeEventListener("pointerup", drag.onUp);
    drag.track.removeEventListener("pointercancel", drag.onCancel);
    if (typeof drag.track.releasePointerCapture === "function" &&
        drag.track.hasPointerCapture && drag.track.hasPointerCapture(drag.pointerId)) {
      drag.track.releasePointerCapture(drag.pointerId);
    }
    drag.preview.remove();
    this._drag = null;

    if (!cancelled) {
      var start = Math.min(drag.startMinute, drag.currentMinute);
      var end = Math.max(drag.startMinute, drag.currentMinute);
      if (end - start < 15) {
        this._error = "Bitte mindestens 15 Minuten weit ziehen.";
      } else {
        var oldPeriods = this._draft[drag.day];
        var updated = drag.preset === "comfort"
          ? this._mergeComfortPeriods(oldPeriods.concat([{ start: start, end: end }]))
          : this._subtractReducedPeriod(oldPeriods, start, end);
        if (updated.length > 8) {
          this._error = DAY_NAMES[drag.day] + ": maximal 8 Komfortzeiträume.";
        } else {
          this._draft[drag.day] = updated;
          this._error = "";
          this._message = drag.preset === "comfort"
            ? "Komfortzeit eingezeichnet."
            : "Absenkzeit eingezeichnet.";
        }
      }
    }
    this._render();
  }

  _beginDrag(event) {
    if (!this._editing || this._busy || this._drag || (event.button !== undefined && event.button !== 0)) return;
    var bar = event.currentTarget;
    var edge = event.target.closest("[data-drag-edge]");
    if (this._drawPreset === "reduced" && !edge) {
      this._beginDraw(event, bar.parentElement);
      return;
    }
    var day = Number(bar.dataset.day);
    var index = Number(bar.dataset.index);
    var period = this._draft && this._draft[day] ? this._draft[day][index] : null;
    var track = bar.parentElement;
    if (!period || !track) return;

    var others = this._draft[day].filter(function (item) { return item !== period; });
    var previousEnd = others.filter(function (item) { return item.end <= period.start; })
      .reduce(function (value, item) { return Math.max(value, item.end); }, 0);
    var nextStart = others.filter(function (item) { return item.start >= period.end; })
      .reduce(function (value, item) { return Math.min(value, item.start); }, DAY_MINUTES);
    var mode = edge ? edge.dataset.dragEdge : "move";
    var drag = {
      bar: bar, day: day, index: index, period: period, mode: mode,
      pointerId: event.pointerId, startX: event.clientX,
      trackWidth: track.getBoundingClientRect().width,
      originalStart: period.start, originalEnd: period.end,
      previousEnd: previousEnd, nextStart: nextStart
    };
    if (!drag.trackWidth) return;

    this._drag = drag;
    bar.classList.add("dragging");
    if (typeof bar.setPointerCapture === "function") bar.setPointerCapture(event.pointerId);
    drag.onMove = (moveEvent) => this._moveDrag(moveEvent);
    drag.onUp = (upEvent) => {
      if (upEvent.pointerId === drag.pointerId) this._finishDrag(false);
    };
    drag.onCancel = (cancelEvent) => {
      if (cancelEvent.pointerId === drag.pointerId) this._finishDrag(true);
    };
    bar.addEventListener("pointermove", drag.onMove);
    bar.addEventListener("pointerup", drag.onUp);
    bar.addEventListener("pointercancel", drag.onCancel);
    event.preventDefault();
    event.stopPropagation();
  }

  _moveDrag(event) {
    var drag = this._drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    var steps = Math.round(((event.clientX - drag.startX) / drag.trackWidth * DAY_MINUTES) / 15);
    var delta = steps * 15;
    var period = drag.period;
    var duration = drag.originalEnd - drag.originalStart;
    var clamp = function (value, min, max) { return Math.max(min, Math.min(max, value)); };

    if (drag.mode === "start") {
      period.start = clamp(drag.originalStart + delta, drag.previousEnd, drag.originalEnd - 15);
    } else if (drag.mode === "end") {
      period.end = clamp(drag.originalEnd + delta, drag.originalStart + 15, drag.nextStart);
    } else {
      period.start = clamp(drag.originalStart + delta, drag.previousEnd, drag.nextStart - duration);
      period.end = period.start + duration;
    }

    var left = (period.start / DAY_MINUTES) * 100;
    var width = ((period.end - period.start) / DAY_MINUTES) * 100;
    var label = this._formatTime(period.start, false) + "–" + this._formatTime(period.end, true);
    drag.bar.style.left = left + "%";
    drag.bar.style.width = width + "%";
    drag.bar.title = label;
    var labelElement = drag.bar.querySelector(".bar-label");
    if (labelElement) labelElement.textContent = width > 13 ? label : "";
    event.preventDefault();
  }

  _finishDrag(cancelled) {
    var drag = this._drag;
    if (!drag) return;
    drag.bar.removeEventListener("pointermove", drag.onMove);
    drag.bar.removeEventListener("pointerup", drag.onUp);
    drag.bar.removeEventListener("pointercancel", drag.onCancel);
    if (typeof drag.bar.releasePointerCapture === "function" &&
        drag.bar.hasPointerCapture && drag.bar.hasPointerCapture(drag.pointerId)) {
      drag.bar.releasePointerCapture(drag.pointerId);
    }
    drag.bar.classList.remove("dragging");
    if (cancelled) {
      drag.period.start = drag.originalStart;
      drag.period.end = drag.originalEnd;
    }
    this._draft[drag.day].sort(function (a, b) { return a.start - b.start; });
    this._drag = null;
    this._error = "";
    this._message = "";
    this._render();
  }

  _handleTimeChange(input) {
    var day = Number(input.dataset.day);
    var index = Number(input.dataset.index);
    var field = input.dataset.field;
    try {
      this._draft[day][index][field] = this._parseTime(input.value, field === "end");
      this._draft[day].sort(function (a, b) { return a.start - b.start; });
      this._error = "";
      this._message = "";
    } catch (error) {
      this._error = error.message || String(error);
    }
    this._render();
  }

  async _saveTemperatures() {
    var state = this._hass.states[this._config.entity];
    var unitUid = state && state.attributes ? state.attributes.unit_uid : null;
    var comfortInput = this.shadowRoot.querySelector('[data-temperature="comfort"]');
    var reducedInput = this.shadowRoot.querySelector('[data-temperature="reduced"]');
    var comfort = comfortInput ? Number(comfortInput.value) : NaN;
    var reduced = reducedInput ? Number(reducedInput.value) : NaN;

    if (!unitUid) {
      this._error = "Die Heizplan-Entität enthält keine unit_uid.";
      this._render();
      return;
    }
    if (!Number.isFinite(comfort) || !Number.isFinite(reduced) ||
        comfort < 8 || comfort > 28 || reduced < 8 || reduced > 28 ||
        comfort * 2 % 1 !== 0 || reduced * 2 % 1 !== 0) {
      this._error = "Temperaturen müssen zwischen 8 und 28 °C in 0,5-Grad-Schritten liegen.";
      return;
    }
    var comfortEntity = this._findPresetEntity(unitUid, "comfort");
    var reducedEntity = this._findPresetEntity(unitUid, "reduced");
    if (!comfortEntity || !reducedEntity) {
      this._error = "Die Temperatur-Entitäten wurden nicht gefunden. Bitte die Integration aktualisieren.";
      return;
    }

    try {
      this._busy = true;
      this._error = "";
      this._message = "";
      this._render();
      await this._hass.callService("number", "set_value", {
        entity_id: comfortEntity,
        value: comfort
      });
      await this._hass.callService("number", "set_value", {
        entity_id: reducedEntity,
        value: reduced
      });
      this._busy = false;
      this._message = "Komfort- und Absenktemperatur gespeichert.";
      this._render();
    } catch (error) {
      this._busy = false;
      this._error = error && error.message ? error.message : String(error);
      this._render();
    }
  }

  async _handleAction(button) {
    var action = button.dataset.action;
    var day = Number(button.dataset.day);
    var index = Number(button.dataset.index);
    this._error = "";
    this._message = "";
    if (action === "save-temperatures") {
      await this._saveTemperatures();
      return;
    }
    if (action === "preset-comfort" || action === "preset-reduced") {
      this._drawPreset = action === "preset-comfort" ? "comfort" : "reduced";
      this._render();
      return;
    }
    if (action === "edit") {
      var state = this._hass.states[this._config.entity];
      this._draft = this._makeDraft(this._scheduleFromState(state));
      this._editing = true;
      this._render();
      return;
    }
    if (action === "cancel") {
      this._editing = false;
      this._draft = null;
      this._render();
      return;
    }
    if (action === "add") {
      if (this._draft[day].length >= 8) this._error = DAY_NAMES[day] + ": maximal 8 Komfortzeiträume.";
      else {
        this._draft[day].push(this._defaultInterval(this._draft[day]));
        this._draft[day].sort(function (a, b) { return a.start - b.start; });
      }
      this._render();
      return;
    }
    if (action === "remove") {
      this._draft[day].splice(index, 1);
      this._render();
      return;
    }
    if (action === "save") await this._save();
  }

  async _save() {
    var state = this._hass.states[this._config.entity];
    var unitUid = state && state.attributes ? state.attributes.unit_uid : null;
    if (!unitUid) {
      this._error = "Die Heizplan-Entität enthält keine unit_uid. Bitte Integration aktualisieren.";
      this._render();
      return;
    }
    try {
      this._validateDraft();
      var entries = this._buildEntries();
      this._busy = true;
      this._render();
      await this._hass.callService(DOMAIN, "set_weekly_schedule", {
        unit_uid: String(unitUid),
        entries: entries
      });
      this._busy = false;
      this._editing = false;
      this._draft = null;
      this._message = "Heizplan erfolgreich an die FRITZ!Box übertragen.";
      this._render();
    } catch (error) {
      this._busy = false;
      this._error = error && error.message ? error.message : String(error);
      this._render();
    }
  }
}

if (!customElements.get("fritzbox-thermostat-schedule-card")) {
  customElements.define("fritzbox-thermostat-schedule-card", FritzboxThermostatScheduleCard);
}
window.customCards = window.customCards || [];
if (!window.customCards.some(function (card) { return card.type === "fritzbox-thermostat-schedule-card"; })) {
  window.customCards.push({
    type: "fritzbox-thermostat-schedule-card",
    name: "FRITZ!Box Wochenzeitplan",
    description: "Grafische Wochenübersicht und Editor für FRITZ!Box Thermostate.",
    preview: true
  });
}

if (!customElements.get("fritzbox-thermostat-schedule-card-editor")) {
  class FritzboxThermostatScheduleCardEditor extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._config = { entity: "" };
      this._hass = null;
      this._picker = null;
    }

    setConfig(config) {
      this._config = Object.assign({}, this._config, config || {});
      this._render();
    }

    set hass(hass) {
      this._hass = hass;
      // Do not recreate the picker on every Home Assistant state update.
      // Re-rendering its shadow DOM closes the entity dropdown while it is open.
      this._render();
    }

    _render() {
      if (!this.shadowRoot) return;

      if (!this._picker) {
        this.shadowRoot.innerHTML =
          '<div style="padding:8px 0;color:var(--primary-text-color)">Heizplan-Sensor auswählen</div>' +
          '<ha-entity-picker label="Heizplan-Entität" allow-custom-entity></ha-entity-picker>';
        this._picker = this.shadowRoot.querySelector("ha-entity-picker");
        this._picker.includeDomains = ["sensor"];
        this._picker.addEventListener("value-changed", (event) => {
          const value = event.detail && event.detail.value ? event.detail.value : "";
          if (value === (this._config.entity || "")) return;
          this._config = Object.assign({}, this._config, { entity: value });
          this.dispatchEvent(new CustomEvent("config-changed", {
            detail: { config: this._config },
            bubbles: true,
            composed: true
          }));
        });
      }

      if (this._hass && this._picker.hass !== this._hass) {
        this._picker.hass = this._hass;
      }
      const entity = this._config.entity || "";
      if (this._picker.value !== entity) {
        this._picker.value = entity;
      }
    }
  }
  customElements.define("fritzbox-thermostat-schedule-card-editor", FritzboxThermostatScheduleCardEditor);
}
