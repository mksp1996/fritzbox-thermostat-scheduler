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
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Bitte eine Heizplan-Sensor-Entität unter 'entity' angeben.");
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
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

  _timeline(intervals) {
    var self = this;
    var bars = intervals.map(function (period) {
      var left = (period.start / DAY_MINUTES) * 100;
      var width = ((period.end - period.start) / DAY_MINUTES) * 100;
      var label = self._formatTime(period.start, false) + "–" + self._formatTime(period.end, true);
      return '<div class="bar" style="left:' + left + "%;width:" + width + '%" title="' +
        self._escape(label) + '">' + (width > 13 ? self._escape(label) : "") + "</div>";
    }).join("");
    return '<div class="track">' + bars + "</div>";
  }

  _renderChart(draft) {
    var self = this;
    var rows = draft.map(function (intervals, day) {
      return '<div class="chart-row"><div class="day-name">' + DAY_NAMES[day] + "</div>" +
        self._timeline(intervals) + "</div>";
    }).join("");
    return '<div class="hours"><span>00</span><span>06</span><span>12</span><span>18</span><span>24 Uhr</span></div>' +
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
      ".temps{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 18px}.temp{padding:7px 10px;border-radius:9px;background:var(--secondary-background-color);font-size:.86rem}",
      ".temp strong{margin-left:5px;font-weight:600}.hours{display:grid;grid-template-columns:78px 1fr;color:var(--secondary-text-color);font-size:.72rem;margin-bottom:5px}",
      ".hours span{grid-column:2;display:flex;justify-content:space-between}.chart{display:grid;gap:9px}",
      ".chart-row{display:grid;grid-template-columns:78px 1fr;align-items:center;gap:8px}.day-name{font-size:.82rem}",
      ".track{position:relative;height:27px;border-radius:6px;overflow:hidden;background:repeating-linear-gradient(to right,transparent 0,transparent calc(25% - 1px),var(--divider-color) calc(25% - 1px),var(--divider-color) 25%),var(--secondary-background-color)}",
      ".bar{position:absolute;top:3px;bottom:3px;border-radius:4px;background:var(--warning-color,#e6a23c);color:#241b0b;font-size:.68rem;line-height:21px;text-align:center;white-space:nowrap;overflow:hidden;padding:0 2px;box-sizing:border-box}",
      ".legend{display:flex;gap:18px;margin:13px 0 4px 86px;color:var(--secondary-text-color);font-size:.75rem}.legend span{display:flex;align-items:center;gap:6px}",
      ".legend i{width:9px;height:9px;border-radius:3px;display:inline-block;background:var(--warning-color,#e6a23c)}.legend .reduced-dot{background:var(--secondary-background-color);border:1px solid var(--divider-color)}",
      ".actions{display:flex;justify-content:flex-end;gap:8px;margin-top:17px}button{border:0;border-radius:8px;padding:9px 13px;font:inherit;cursor:pointer}",
      "button:disabled{opacity:.55;cursor:wait}.primary{background:var(--primary-color);color:var(--text-primary-color,white)}.secondary{background:var(--secondary-background-color);color:var(--primary-text-color)}",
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

    var editor = "";
    if (this._editing) {
      editor = '<div class="editor"><div class="editor-note">Zeiten im 15-Minuten-Raster. 00:00 als Endzeit bedeutet Mitternacht.</div>' +
        this._renderEditor() + '</div><div class="actions"><button class="secondary" data-action="cancel"' +
        (this._busy ? " disabled" : "") + '>Abbrechen</button><button class="primary" data-action="save"' +
        (this._busy ? " disabled" : "") + ">" + (this._busy ? "Speichere …" : "Änderungen speichern") + "</button></div>";
    } else {
      editor = '<div class="actions"><button class="primary" data-action="edit">Zeiten bearbeiten</button></div>';
    }

    this.shadowRoot.innerHTML = "<style>" + styles + "</style>" +
      '<ha-card><div class="head"><div><h3>' + this._escape(name) + '</h3><div class="subtitle">Wochenzeitplan · 7 Tage</div></div>' +
      '<ha-icon icon="mdi:calendar-clock"></ha-icon></div><div class="temps"><div class="temp">Komfort<strong>' +
      this._escape(formatTemp(comfort)) + '</strong></div><div class="temp">Absenkung<strong>' +
      this._escape(formatTemp(reduced)) + "</strong></div></div>" + this._renderChart(source) + editor +
      (this._error ? '<div class="error" role="alert">' + this._escape(this._error) + "</div>" : "") +
      (this._message ? '<div class="notice" role="status">' + this._escape(this._message) + "</div>" : "") + "</ha-card>";

    this.shadowRoot.querySelectorAll("button[data-action]").forEach(function (button) {
      button.addEventListener("click", function (event) { self._handleAction(event.currentTarget); });
    });
    this.shadowRoot.querySelectorAll("input[data-field]").forEach(function (input) {
      input.addEventListener("change", function (event) { self._handleTimeChange(event.currentTarget); });
    });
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

  async _handleAction(button) {
    var action = button.dataset.action;
    var day = Number(button.dataset.day);
    var index = Number(button.dataset.index);
    this._error = "";
    this._message = "";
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
