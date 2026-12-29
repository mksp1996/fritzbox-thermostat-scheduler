const DOMAIN = "fritzbox_thermostat_scheduler";
const DAY_NAMES = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
const DAY_MINUTES = 1440;
const WEEK_MINUTES = 7 * DAY_MINUTES;

// Only HA states belonging to the official fritzbox integration are mapped
// by the backend registry lookup. Missing/disabled entities remain unknown.
function thermostatDisplayName(value) {
  return String(value || "").replace(/(?:[\s_-]+)heizplan\s*$/i, "").trim();
}

function officialAttributes(hass, attrs) {
  const links=attrs.official_entities || {};
  const raw=key=>hass?.states?.[links[key]];
  const state=key=>{const x=raw(key);return x && !["unknown","unavailable"].includes(x.state)?x:null;};
  const numeric=(value,unit)=>{
    if (value==null || value==="" || typeof value==="boolean") return null;
    const n=Number(value);
    return Number.isFinite(n)?unit==="°F"?(n-32)*5/9:n:null;
  };
  const n=key=>numeric(state(key)?.state,state(key)?.attributes?.unit_of_measurement);
  const flag=key=>state(key)?.state==="on"?true:state(key)?.state==="off"?false:null;
  const climate=state("climate"), ca=climate?.attributes||{};
  const time=Date.parse(state("next_time")?.state||"");
  const preset=ca.preset_mode;
  return {...attrs,
    official_entities:links, official_mapped:!!links.climate,
    connected:links.climate?Boolean(climate):null,
    comfort_temperature:n("comfort"), reduced_temperature:n("reduced"),
    current_temperature:numeric(ca.current_temperature,ca.temperature_unit||hass?.config?.unit_system?.temperature)??n("temperature"),
    set_point_temperature:climate?.state==="off"?null:numeric(ca.temperature,ca.temperature_unit||hass?.config?.unit_system?.temperature),
    device_model:null, battery_percent:attrs.is_group?null:n("battery"),
    battery_low:attrs.is_group?null:flag("battery_low"),
    next_change_time:Number.isFinite(time)?time/1000:null,
    next_change_temperature:n("next_temperature"),
    window_open_active:flag("window"),
    holiday_active:flag("holiday")??(climate?preset==="holiday":null),
    summer_active:flag("summer")??(climate?preset==="summer":null),
    boost_active:preset==="boost", official_preset:preset, official_hvac_mode:climate?.state,
    official_name:ca.friendly_name
  };
}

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
    this._undoStack = [];
    this._redoStack = [];
    this._activeTemplate = null;
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Bitte eine Heizplan-Sensor-Entität unter 'entity' angeben.");
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    // Preserve interactive controls while HA sends unrelated state updates.
    // Replacing shadowRoot.innerHTML while a native select is open closes its menu.
    var focused = this.shadowRoot && this.shadowRoot.activeElement;
    if (this._drag || (focused && focused.matches &&
        focused.matches("[data-temperature], [data-field], [data-template-name], [data-template-select], [data-copy-source]"))) return;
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

  _cloneDraft(draft) {
    return (draft || []).map(function (periods) {
      return periods.map(function (period) { return { start: period.start, end: period.end }; });
    });
  }

  _recordUndo() {
    if (!this._draft) return;
    this._undoStack.push(this._cloneDraft(this._draft));
    if (this._undoStack.length > 40) this._undoStack.shift();
    this._redoStack = [];
  }

  _undo() {
    if (!this._draft || !this._undoStack.length) return;
    this._redoStack.push(this._cloneDraft(this._draft));
    this._draft = this._undoStack.pop();
    this._error = "";
    this._message = "Letzte Änderung zurückgenommen.";
    this._render();
  }

  _redo() {
    if (!this._draft || !this._redoStack.length) return;
    this._undoStack.push(this._cloneDraft(this._draft));
    this._draft = this._redoStack.pop();
    this._error = "";
    this._message = "Änderung wiederhergestellt.";
    this._render();
  }

  _otherThermostatOptions() {
    if (!this._hass || !this._hass.states) return "";
    var current = this._config ? this._config.entity : "";
    return Object.keys(this._hass.states).filter((entityId) => {
      var candidate = this._hass.states[entityId];
      var attrs = candidate && candidate.attributes ? candidate.attributes : {};
      return entityId !== current && entityId.startsWith("sensor.") &&
        attrs.unit_uid && Array.isArray(attrs.weekly_schedule);
    }).sort().map((entityId) => {
      var candidate = this._hass.states[entityId];
      var label = candidate.attributes.friendly_name || entityId;
      return '<option value="' + this._escape(entityId) + '">' + this._escape(label) + '</option>';
    }).join("");
  }

  _exportBackup() {
    try {
      var draft = this._draft || this._makeDraft(this._scheduleFromState(this._hass.states[this._config.entity]));
      this._validateDraft(draft);
      var payload = {
        format: "fritzbox-thermostat-scheduler-backup",
        schema_version: 1,
        exported_at: new Date().toISOString(),
        source_entity: this._config.entity,
        days: this._cloneDraft(draft)
      };
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = "fritzbox-thermostat-plan.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      this._message = "Wochenplan-Backup wurde heruntergeladen.";
      this._error = "";
    } catch (error) {
      this._error = error && error.message ? error.message : String(error);
      this._message = "";
    }
    this._render();
  }

  _importBackup() {
    var picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".json,application/json";
    picker.style.display = "none";
    this.shadowRoot.appendChild(picker);
    picker.addEventListener("change", async () => {
      var file = picker.files && picker.files[0];
      if (!file) {
        picker.remove();
        return;
      }
      try {
        var payload = JSON.parse(await file.text());
        if (!payload || payload.format !== "fritzbox-thermostat-scheduler-backup" ||
            payload.schema_version !== 1 || !Array.isArray(payload.days) || payload.days.length !== 7) {
          throw new Error("Die Datei ist kein unterstütztes Wochenplan-Backup.");
        }
        var imported = this._cloneDraft(payload.days);
        var previous = this._draft;
        this._draft = imported;
        try {
          this._validateDraft();
        } catch (validationError) {
          this._draft = previous;
          throw validationError;
        }
        this._draft = previous;
        this._recordUndo();
        this._draft = imported;
        this._editing = true;
        this._message = "Backup geladen. Bitte den Wochenplan prüfen und speichern.";
        this._error = "";
      } catch (error) {
        this._error = error && error.message ? error.message : String(error);
        this._message = "";
      }
      picker.remove();
      this._render();
    });
    // The click occurs directly in the user's button action to open the native file chooser.
    picker.click();
  }

  _copyScheduleFromSelectedThermostat() {
    var picker = this.shadowRoot.querySelector("[data-copy-source]");
    var entityId = picker ? picker.value : "";
    var source = entityId && this._hass.states[entityId];
    if (!source || !source.attributes || !Array.isArray(source.attributes.weekly_schedule)) {
      this._error = "Bitte einen Quell-Thermostat mit verfügbarem Wochenplan auswählen.";
      this._render();
      return;
    }
    var imported = this._makeDraft(this._scheduleFromState(source));
    var previous = this._draft;
    this._draft = imported;
    try {
      this._validateDraft();
    } catch (error) {
      this._draft = previous;
      this._error = error.message || String(error);
      this._render();
      return;
    }
    this._draft = previous;
    this._recordUndo();
    this._draft = imported;
    this._message = "Wochenplan von " +
      (source.attributes.friendly_name || entityId) + " übernommen. Bitte prüfen und speichern.";
    this._error = "";
    this._render();
  }

  _validateDraft(draftToValidate) {
    var draft = draftToValidate || this._draft;
    if (!Array.isArray(draft) || draft.length !== 7) throw new Error("Der Wochenplan muss genau sieben Tage enthalten.");
    for (var day = 0; day < 7; day += 1) {
      var periods = draft[day].slice().sort(function (a, b) { return a.start - b.start; });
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
      var allWeekEmpty = this._draft.every(function (periods) {
        return periods.length === 0;
      });
      if (allWeekEmpty) return [];

      var allWeekComfort = this._draft.every(function (periods) {
        return periods.length === 1 && periods[0].start === 0 && periods[0].end === DAY_MINUTES;
      });
      return [{ time: 0, temperaturePreset: allWeekComfort ? "comfort" : "reduced" }];
    }
    if (transitions.length % 2 !== 0) throw new Error("Der Wochenplan ergibt eine ungerade Zahl von Schaltpunkten. Bitte Zeiten prüfen.");
    return transitions;
  }

  _dashboardEnabled() { return this._config?.dashboard === true; }

  _dashboardNow() {
    const options = {weekday:"short", hour:"2-digit", minute:"2-digit", hourCycle:"h23"};
    const timeZone = this._hass?.config?.time_zone;
    let parts;
    try {
      parts = new Intl.DateTimeFormat("en-US", {...options, ...(timeZone ? {timeZone} : {})}).formatToParts(new Date());
    } catch {
      parts = new Intl.DateTimeFormat("en-US", options).formatToParts(new Date());
    }
    const value = type => parts.find(part => part.type === type)?.value;
    return {day:["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].indexOf(value("weekday")), minute:(Number(value("hour")) % 24)*60 + Number(value("minute"))};
  }

  _dashboardChart(draft) {
    const now = this._dashboardNow();
    const state = this._hass.states[this._config.entity];
    const confirmed = this._makeDraft(this._scheduleFromState(state));
    const attrs = officialAttributes(this._hass,state.attributes || {});
    const temp = value => value == null ? "" : " " + Number(value).toLocaleString("de-DE") + " °C";
    const rows = draft.map((intervals, day) => {
      const today = now.day === day;
      const isDraft = !!this._activeTemplate || (this._editing && JSON.stringify(intervals) !== JSON.stringify(confirmed[day]));
      const active = today && !isDraft && intervals.some(period => period.start <= now.minute && now.minute < period.end);
      const note = isDraft ? "Entwurf" : active ? "Jetzt aktiv" : intervals.length ? intervals.length + " Fenster" : "Absenkung";
      const copyHandle = this._editing ? '<span class="copy-day-handle" aria-hidden="true">⠿</span>' : "";
      return '<div class="chart-row'+(today?' today':'')+'" data-day-row="'+day+'"><div class="day-name'+(this._editing?' day-copy-source':'')+'" data-copy-day="'+(this._editing?day:'')+'" title="'+(this._editing?'Tagesplan greifen und auf andere Wochentage ziehen':'')+'">'+copyHandle+'<span>'+DAY_NAMES[day]+'</span>'+(today?'<i class="today-dot"></i>':'')+'</div>'+this._timeline(intervals,day,{today,now:now.minute,active,isDraft})+'<span class="day-status'+(active?' active':'')+'">'+note+'</span></div>';
    }).join("");
    const ticks = [0,6,12,18,24].map(h => '<span>'+String(h).padStart(2,"0")+':00</span>').join("");
    return '<div class="hours"><div class="hours-spacer"></div><div class="hour-labels">'+ticks+'</div><div></div></div><div class="chart">'+rows+'</div><div class="legend"><span><i class="comfort-dot"></i>Komfort'+this._escape(temp(attrs.comfort_temperature))+'</span><span><i class="reduced-dot"></i>Absenkung'+this._escape(temp(attrs.reduced_temperature))+'</span><span><i class="draft-dot"></i>Entwurf</span><span><i class="active-dot"></i>Aktuelles Zeitfenster laut Plan</span><span><i class="now-dot"></i>Jetzt · '+this._formatTime(now.minute,false)+'</span></div>';
  }

  _timeline(intervals, dayIndex, options = {}) {
    var self = this;
    var bars = intervals.map(function (period, index) {
      var left = (period.start / DAY_MINUTES) * 100;
      var width = ((period.end - period.start) / DAY_MINUTES) * 100;
      var label = self._formatTime(period.start, false) + "–" + self._formatTime(period.end, true);
      var handles = self._editing
        ? '<span class="drag-handle start" data-drag-edge="start" title="Startzeit ziehen"></span>' +
          '<span class="drag-handle end" data-drag-edge="end" title="Endzeit ziehen"></span>'
        : "";
      return '<div class="bar' + (self._editing ? ' draggable' : '') + (options.isDraft ? ' draft' : '') + (options.active && period.start <= options.now && options.now < period.end ? ' active' : '') + '" data-day="' + dayIndex +
        '" data-index="' + index + '" style="left:' + left + "%;width:" + width + '%" title="' +
        self._escape(label) + '">' + handles + '<span class="bar-label">' +
        (width > 13 ? self._escape(label) : "") + "</span></div>";
    }).join("");
    const marker = options.today ? '<span class="now-marker" style="left:'+options.now/DAY_MINUTES*100+'%" title="Jetzt '+this._formatTime(options.now,false)+'"></span>' : "";
    return '<div class="track' + (this._editing ? ' draw-enabled' : '') + (this._dashboardEnabled() && this._drawPreset === "move" ? ' move-mode' : '') + '" data-day="' + dayIndex + '">' + bars + marker + "</div>";
  }

  _renderChart(draft) {
    if (this._dashboardEnabled()) return this._dashboardChart(draft);
    var self = this;
    var rows = draft.map(function (intervals, day) {
      var copyHandle = self._editing ? '<span class="copy-day-handle" aria-hidden="true">⠿</span>' : "";
      return '<div class="chart-row" data-day-row="' + day + '"><div class="day-name' +
        (self._editing ? ' day-copy-source' : '') + '" data-copy-day="' + (self._editing ? day : '') +
        '" title="' + (self._editing ? 'Tagesplan greifen und auf andere Wochentage ziehen' : '') + '">' +
        copyHandle + '<span>' + DAY_NAMES[day] + "</span></div>" + self._timeline(intervals, day) + "</div>";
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
    if (!state || (this._dashboardEnabled() && ["unknown","unavailable"].includes(state.state))) {
      this.shadowRoot.innerHTML = '<ha-card><div style="padding:18px;color:var(--primary-text-color)">Heizplan-Entität momentan nicht verfügbar: ' +
        this._escape(this._config.entity) + (this._draft ? '<p>Der Entwurf bleibt erhalten, bis die Verbindung wieder verfügbar ist.</p>' : '') + "</div></ha-card>";
      return;
    }
    var attributes = officialAttributes(this._hass,state.attributes || {});
    var schedule = this._scheduleFromState(state);
    var source = this._draft || this._makeDraft(schedule);
    var name = this._config.name || attributes.official_name || thermostatDisplayName(attributes.unit_name || attributes.friendly_name || state.state) || "Thermostat";
    var comfort = attributes.comfort_temperature;
    var reduced = attributes.reduced_temperature;
    var weeklyTemplates = Array.isArray(attributes.weekly_templates)
      ? attributes.weekly_templates.filter(function (item) {
          return item && item.uid && item.name && Array.isArray(item.weekly_schedule);
        })
      : [];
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
      ".chart-row{display:grid;grid-template-columns:78px minmax(0,1fr);align-items:center;gap:8px;border-radius:7px;padding:1px 3px;margin:0 -3px}.chart-row.copy-target{background:var(--primary-color);background:color-mix(in srgb,var(--primary-color) 13%,transparent);outline:1px dashed var(--primary-color)}.day-name{font-size:.82rem;display:flex;align-items:center;justify-content:flex-start;gap:5px}.day-name.day-copy-source{cursor:grab;touch-action:none;user-select:none}.day-name.day-copy-source:active{color:var(--primary-color)}.copy-day-handle{color:var(--secondary-text-color);font-size:1.1rem;line-height:1}",
      ".track{position:relative;height:27px;border-radius:6px;overflow:hidden;background:repeating-linear-gradient(to right,transparent 0,transparent calc(25% - 1px),var(--divider-color) calc(25% - 1px),var(--divider-color) 25%),var(--secondary-background-color)}.track.draw-enabled{cursor:crosshair;touch-action:none;user-select:none}",
      ".bar{position:absolute;top:3px;bottom:3px;border-radius:4px;background:var(--warning-color,#e6a23c);color:#241b0b;font-size:.68rem;line-height:21px;text-align:center;white-space:nowrap;overflow:hidden;padding:0 2px;box-sizing:border-box}",
      ".bar.draggable{cursor:grab;touch-action:none;user-select:none}.bar.dragging{z-index:8;cursor:grabbing;filter:brightness(.93)}.bar.drag-copy-preview{opacity:.7;outline:1px dashed var(--primary-color);pointer-events:none}.bar.drag-copy-preview .drag-handle{display:none}.bar.drag-invalid{background:var(--error-color)!important;color:white;outline:1px dashed var(--error-color)}.bar-label{pointer-events:none}.track.draw-enabled:active{cursor:crosshair}",
      ".drag-handle{position:absolute;top:0;bottom:0;width:10px;z-index:3;cursor:ew-resize;touch-action:none;background:rgba(0,0,0,.16)}.drag-handle.start{left:0;border-left:3px solid rgba(0,0,0,.4)}.drag-handle.end{right:0;border-right:3px solid rgba(0,0,0,.4)}",
      ".legend{display:flex;gap:18px;margin:13px 0 4px 86px;color:var(--secondary-text-color);font-size:.75rem}.legend span{display:flex;align-items:center;gap:6px}",
      ".legend i{width:9px;height:9px;border-radius:3px;display:inline-block;background:var(--warning-color,#e6a23c)}.legend .reduced-dot{background:var(--secondary-background-color);border:1px solid var(--divider-color)}",
      ".actions{display:flex;justify-content:flex-end;gap:8px;margin-top:17px}button{border:0;border-radius:8px;padding:9px 13px;font:inherit;cursor:pointer}",
      "button:disabled{opacity:.55;cursor:wait}.primary{background:var(--primary-color);color:var(--text-primary-color,white)}.secondary{background:var(--secondary-background-color);color:var(--primary-text-color)}",
      ".draw-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0 12px}.draw-label{font-size:.8rem;color:var(--secondary-text-color);margin-right:3px}.preset-button{border:1px solid var(--divider-color);background:var(--secondary-background-color);color:var(--primary-text-color);padding:7px 11px;border-radius:8px;font-size:.82rem}.preset-button.selected{border-color:var(--primary-color);box-shadow:inset 0 0 0 1px var(--primary-color);background:var(--primary-color);color:var(--text-primary-color,white)}",
      ".draw-preview{position:absolute;top:3px;bottom:3px;z-index:5;pointer-events:none;border-radius:4px;box-sizing:border-box}.draw-preview.comfort{background:var(--warning-color,#e6a23c);opacity:.85}.draw-preview.reduced{background:var(--secondary-background-color);border:2px dashed var(--primary-color);opacity:.95}",
      ".schedule-visual{display:block}.manual-editor{display:none}.edit-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}.edit-tools .tool-group{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.edit-tools button,.edit-tools select{min-height:36px;border:1px solid var(--divider-color);border-radius:8px;padding:7px 10px;background:var(--secondary-background-color);color:var(--primary-text-color);font:inherit;font-size:.82rem}.edit-tools button:disabled{opacity:.45}.edit-tools select{max-width:210px}.template-tools{display:flex;align-items:end;gap:8px;flex-wrap:wrap;margin:0 0 12px;padding:10px;border:1px solid var(--divider-color);border-radius:9px}.template-tools label,.template-editor-heading label{display:flex;flex-direction:column;gap:5px;color:var(--secondary-text-color);font-size:.78rem}.template-tools select{min-height:38px;min-width:220px;max-width:100%;border:1px solid var(--divider-color);border-radius:8px;padding:7px 10px;background:var(--secondary-background-color);color:var(--primary-text-color);font:inherit}.template-tools button{min-height:38px}.template-editor-heading{margin:8px 0 12px;padding:11px;border:1px solid var(--primary-color);border-radius:9px;font-size:.82rem}.template-editor-heading p{margin:0 0 9px;color:var(--secondary-text-color)}.template-editor-heading input{width:min(100%,360px)}.editor{margin-top:18px;border-top:1px solid var(--divider-color);padding-top:14px}.editor-note{color:var(--secondary-text-color);font-size:.8rem;margin-bottom:12px}",
      ".edit-day{display:grid;grid-template-columns:96px minmax(0,1fr);gap:7px 10px;padding:9px 0;border-bottom:1px solid var(--divider-color)}",
      ".edit-day h4{margin:6px 0 0;font-size:.88rem;font-weight:600}.period{grid-column:2;display:flex;align-items:center;gap:7px}",
      "input{width:105px;box-sizing:border-box;padding:7px 6px;border:1px solid var(--divider-color);border-radius:7px;background:var(--card-background-color);color:var(--primary-text-color);font:inherit}",
      ".to{color:var(--secondary-text-color);font-size:.82rem}.remove{background:transparent;color:var(--error-color);font-size:1.25rem;padding:2px 8px}",
      ".add{grid-column:2;justify-self:start;background:transparent;color:var(--primary-color);padding:5px 0;font-size:.82rem}",
      ".empty{grid-column:2;color:var(--secondary-text-color);font-size:.8rem;padding:4px 0}.notice{margin-top:10px;font-size:.82rem;color:var(--success-color,var(--primary-color))}",
      ".error{margin-top:10px;font-size:.82rem;color:var(--error-color)}.pad{padding:16px}",
      ".sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",
      "@media(max-width:760px){ha-card{padding:13px}ha-card.editing .schedule-visual{display:none}ha-card.editing .manual-editor{display:block}.edit-day{grid-template-columns:minmax(0,1fr);gap:8px}.edit-day h4{grid-column:1;margin:2px 0 0}.period{grid-column:1;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:8px;align-items:end}.period label{display:flex;flex-direction:column;gap:4px;min-width:0}.period label .sr-only{position:static;width:auto;height:auto;padding:0;margin:0;overflow:visible;clip:auto;white-space:normal;border:0;color:var(--secondary-text-color);font-size:.75rem}.period input{width:100%;min-width:0;padding:10px 7px;font-size:1rem}.period .to{display:none}.remove{align-self:end;min-height:40px}.add{grid-column:1;min-height:40px}.empty{grid-column:1}.chart-row,.hours{grid-template-columns:68px 1fr}.legend{margin-left:76px}}"
    ].join("");

    if (this._dashboardEnabled()) styles += `
      ha-card.dashboard{--week-teal:#087f72;--week-active:#159a62;--week-ink:#172a38;--week-muted:#607482;--week-line:#e1e8ec;--week-track:#f4f7f8;--week-surface:#fff;--week-selected:#e6f5ee;--primary-text-color:var(--week-ink);--secondary-text-color:var(--week-muted);--divider-color:var(--week-line);--secondary-background-color:var(--week-track);--card-background-color:var(--week-surface);--primary-color:var(--week-teal);--text-primary-color:#fff;box-sizing:border-box;padding:clamp(16px,2.4vw,32px);border:1px solid var(--week-line);border-radius:24px;background:var(--week-surface);color:var(--week-ink);box-shadow:0 3px 16px #163c4e07}
      ha-card.dashboard.dark{--week-ink:#edf5f6;--week-muted:#a3b8c2;--week-line:#354953;--week-track:#25353e;--week-surface:#18252e;--week-selected:#163c34;--week-teal:#65d9bf;--text-primary-color:#112b25;color-scheme:dark;box-shadow:0 3px 16px #0002}
      .dashboard h3{font-size:clamp(20px,2vw,25px);font-weight:750}.dashboard .subtitle{font-size:13px}.dashboard .head ha-icon{color:var(--week-teal)}
      .dashboard .hours,.dashboard .chart-row{grid-template-columns:125px minmax(0,1fr) 120px;gap:12px}.dashboard .hours{margin-top:22px;font-size:12px}.dashboard .chart{gap:0}
      .dashboard .chart-row{border-top:1px solid var(--week-line);border-radius:9px;padding:8px 0;margin:0}.dashboard .chart-row.today{background:var(--week-track)}
      .dashboard .day-name{font-weight:700;font-size:14px;padding-left:8px}.dashboard .today .day-name,.dashboard .day-status.active{color:var(--week-teal);font-weight:700}
      .today-dot{width:7px;height:7px;flex:none;border-radius:50%;background:var(--week-teal)}
      .dashboard .day-status{color:var(--week-muted);font-size:12px;overflow-wrap:anywhere}
      .dashboard .track{height:48px;border:1px solid var(--week-line);border-radius:9px;box-sizing:border-box}
      .dashboard .bar{background:#087f72;color:#fff;font-weight:700;font-size:12px;line-height:40px;border-radius:6px;display:grid;place-items:center}
      .dashboard .bar.active{background:#159a62;outline:1px solid #fff9;outline-offset:-2px}.dashboard .bar.draft{border:2px dashed #ffc877}
      .dashboard .bar-label{overflow:hidden;max-width:100%;text-overflow:clip}.dashboard .drag-handle{width:12px;border:0;background:#ffffff25}
      .dashboard .drag-handle:after{content:"";position:absolute;top:7px;left:4px;width:3px;height:13px;border-left:1px solid white;border-right:1px solid white}
      .dashboard .legend{margin:18px 0 22px;gap:10px 18px;flex-wrap:wrap;font-size:12px}.dashboard .legend i{width:14px;height:9px;background:#087f72}
      .dashboard .legend .reduced-dot{background:var(--week-track)}.dashboard .legend .draft-dot{border:1px dashed #ffc877}.dashboard .legend .active-dot{background:#159a62}.dashboard .legend .now-dot{width:2px;height:14px;background:#e87945}
      .now-marker{position:absolute;inset-block:0;width:2px;background:#e87945;pointer-events:none;z-index:10}
      .dashboard .draw-tools{margin:20px 0 8px;gap:8px}.dashboard .draw-label{font-size:13px}.dashboard .preset-button{min-height:44px;font-size:13px;padding:9px 13px;background:var(--week-surface);font-weight:650;color:var(--week-ink)}.dashboard .preset-button.selected{color:var(--week-teal);background:var(--week-selected);border-color:var(--week-teal)}
      .dashboard .track.move-mode{cursor:default}.dashboard .track.move-mode .bar{cursor:grab}.dashboard .draw-preview.comfort{background:#087f72}
      .dashboard .tool-hint{margin:8px 0 0;color:var(--week-muted);font-size:12px}.dashboard .actions{padding-top:16px;border-top:1px solid var(--week-line)}.dashboard .actions button{min-height:44px;font-weight:700}
      .dashboard button:focus-visible,.dashboard select:focus-visible,.dashboard input:focus-visible{outline:2px solid var(--week-teal);outline-offset:2px}
      @media(max-width:900px){.dashboard .hours,.dashboard .chart-row{grid-template-columns:90px minmax(0,1fr) 85px;gap:8px}.dashboard .day-name{font-size:12px}.dashboard .day-status{font-size:11px}}
      @media(max-width:520px){ha-card.dashboard{padding:12px;border-radius:16px}.dashboard .hours,.dashboard .chart-row{grid-template-columns:72px minmax(0,1fr) 0;gap:5px}.dashboard .chart-row{padding:6px 0}.dashboard .track{height:34px}.dashboard .day-name{padding-left:0;font-size:10px}.dashboard .day-status{display:none}.dashboard .bar-label{display:none}.dashboard .hours{font-size:9px}.dashboard .legend{gap:7px 10px;font-size:10px}.dashboard .template-tools select{min-width:0;width:100%}.dashboard .template-tools label{width:100%}}
    `;

    var templateTools = "";
    if (!this._editing && weeklyTemplates.length) {
      var templateOptions = weeklyTemplates.map(function (item) {
        return '<option value="' + self._escape(item.uid) + '">' +
          self._escape(item.name) + '</option>';
      }).join("");
      templateTools = '<div class="template-tools"><label>FRITZ!Box-Zeitplanvorlage' +
        '<select data-template-select><option value="">Vorlage auswählen …</option>' +
        templateOptions + '</select></label><button class="secondary" data-action="edit-template"' +
        '>Vorlage bearbeiten</button></div>';
    }

    var drawControls = "";
    var editor = "";
    if (this._editing) {
      drawControls = '<div class="draw-tools"><span class="draw-label">Einzeichnen:</span>' +
        '<button class="preset-button' + (this._drawPreset === "comfort" ? ' selected' : '') +
        '" data-action="preset-comfort">Komfort ' + this._escape(formatTemp(comfort)) + '</button>' +
        '<button class="preset-button' + (this._drawPreset === "reduced" ? ' selected' : '') +
        '" data-action="preset-reduced">Absenkung ' + this._escape(formatTemp(reduced)) + '</button></div>';
      if (this._dashboardEnabled()) {
        drawControls = drawControls.replace('<span class="draw-label">Einzeichnen:</span>', '<span class="draw-label">Bearbeiten:</span><button class="preset-button'+(this._drawPreset==="move"?' selected':'')+'" data-action="preset-move">Verschieben / Größe</button>');
        drawControls += '<p class="tool-hint">'+(this._drawPreset==="move"?'Block ziehen oder Kante greifen, um Anfang und Ende zu ändern.':'Zeitbereich über einen oder mehrere Tage ziehen. Änderungen bleiben bis zum Speichern ein Entwurf.')+'</p>';
      }
      var sourceOptions = this._otherThermostatOptions();
      var editTools = '<div class="edit-tools">' +
        '<div class="tool-group"><button data-action="undo"' + (this._undoStack.length ? "" : " disabled") + '>↶ Rückgängig</button>' +
        '<button data-action="redo"' + (this._redoStack.length ? "" : " disabled") + '>↷ Wiederholen</button></div>' +
        '<div class="tool-group"><select data-copy-source aria-label="Quell-Thermostat">' +
        (sourceOptions || '<option value="">Keine weiteren Thermostate gefunden</option>') +
        '</select><button data-action="copy-schedule"' + (sourceOptions ? "" : " disabled") + '>Wochenplan übernehmen</button></div>' +
        '<div class="tool-group"><button data-action="export-backup">Backup exportieren</button>' +
        '<button data-action="import-backup">Backup importieren</button></div></div>';
      var templateEditorHeading = this._activeTemplate
        ? '<div class="template-editor-heading"><p>Du bearbeitest eine gespeicherte FRITZ!Box-Vorlage. Änderungen werden in der Vorlage gespeichert, nicht direkt im aktiven Thermostat-Zeitplan.</p>' +
          '<label>Vorlagenname<input data-template-name maxlength="39" value="' +
          this._escape(this._templateNameDraft || this._activeTemplate.name) + '"></label></div>'
        : "";
      editor = templateEditorHeading + editTools + '<div class="manual-editor"><div class="editor-note">Zeiten direkt eingeben. Auf Smartphones wird diese Eingabeansicht automatisch verwendet.</div>' +
        '<div class="editor">' + this._renderEditor() + '</div></div><div class="actions"><button class="secondary" data-action="cancel"' +
        (this._busy ? " disabled" : "") + '>Abbrechen</button><button class="primary" data-action="save"' +
        (this._busy ? " disabled" : "") + ">" + (this._busy ? "Speichere …" :
          (this._activeTemplate ? "Vorlage speichern" : "Änderungen speichern")) + "</button></div>";
    } else {
      editor = '<div class="actions"><button class="primary" data-action="edit">Zeiten bearbeiten</button></div>';
    }

    const dashboard = this._dashboardEnabled();
    const dark = this._hass.themes?.darkMode ?? (typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const cardClass = (this._editing ? "editing " : "") + (dashboard ? "dashboard " + (dark ? "dark" : "") : "");
    this.shadowRoot.innerHTML = "<style>" + styles + "</style>" +
      '<ha-card class="'+cardClass+'"><div class="head"><div><h3>' + this._escape(dashboard?"Wochenprogramm":name) + '</h3><div class="subtitle">'+(dashboard?this._escape(name)+' · Zeitfenster im 15-Minuten-Raster bearbeiten':'Wochenzeitplan · 7 Tage')+'</div></div>' +
      '<ha-icon icon="mdi:calendar-clock"></ha-icon></div><div class="temps"><div class="temp">Komfort<strong>' +
      this._escape(formatTemp(comfort)) + '</strong></div><div class="temp">Absenkung<strong>' +
      this._escape(formatTemp(reduced)) + "</strong></div></div>" +
      '<div class="temperature-editor"><label class="temperature-field">Komfort °C <input class="temperature-input" type="number" min="8" max="28" step="0.5" data-temperature="comfort" value="' +
      this._escape(comfort === undefined || comfort === null ? "" : Number(comfort).toFixed(1)) + '"></label>' +
      '<label class="temperature-field">Absenkung °C <input class="temperature-input" type="number" min="8" max="28" step="0.5" data-temperature="reduced" value="' +
      this._escape(reduced === undefined || reduced === null ? "" : Number(reduced).toFixed(1)) + '"></label>' +
      '<button class="temperature-save" data-action="save-temperatures"' + (this._busy ? " disabled" : "") + '>Temperaturen speichern</button></div>' +
      templateTools + '<div class="schedule-visual">' + drawControls + this._renderChart(source) + '</div>' + editor +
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
    this.shadowRoot.querySelectorAll(".day-copy-source[data-copy-day]").forEach(function (handle) {
      handle.addEventListener("pointerdown", function (event) { self._beginCopyDay(event); });
    });
  }

  _attachPointerTracking(drag, moveHandler, finishHandler) {
    drag.onMove = moveHandler;
    drag.onUp = (event) => {
      if (event.pointerId === drag.pointerId) finishHandler(false);
    };
    drag.onCancel = (event) => {
      if (event.pointerId === drag.pointerId) finishHandler(true);
    };
    document.addEventListener("pointermove", drag.onMove, true);
    document.addEventListener("pointerup", drag.onUp, true);
    document.addEventListener("pointercancel", drag.onCancel, true);
  }

  _detachPointerTracking(drag) {
    document.removeEventListener("pointermove", drag.onMove, true);
    document.removeEventListener("pointerup", drag.onUp, true);
    document.removeEventListener("pointercancel", drag.onCancel, true);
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
    this._attachPointerTracking(
      drag,
      (moveEvent) => this._moveCopyDay(moveEvent),
      (cancelled) => this._finishCopyDay(cancelled)
    );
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
    this._detachPointerTracking(drag);
    this.shadowRoot.querySelectorAll(".chart-row.copy-target").forEach(function (row) {
      row.classList.remove("copy-target");
    });
    if (!cancelled && drag.targetDay !== drag.sourceDay) {
      this._recordUndo();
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

    if (this._dashboardEnabled() && this._drawPreset === "move") return;
    var track = trackOverride || event.currentTarget;
    var day = Number(track.dataset.day);
    var startMinute = this._snapMinute(event.clientX, track);
    startMinute = Math.min(startMinute, DAY_MINUTES - 15);

    var drag = {
      kind: "draw",
      track: track,
      day: day,
      startDay: day,
      currentDay: day,
      preset: this._drawPreset,
      pointerId: event.pointerId,
      startMinute: startMinute,
      currentMinute: startMinute,
      previews: []
    };
    this._drag = drag;
    this._attachPointerTracking(
      drag,
      (moveEvent) => this._moveDraw(moveEvent),
      (cancelled) => this._finishDraw(cancelled)
    );
    this._updateDrawPreview(drag);
    event.preventDefault();
    event.stopPropagation();
  }

  _updateDrawPreview(drag) {
    (drag.previews || []).forEach(function (preview) { preview.remove(); });
    drag.previews = [];

    var start = Math.min(drag.startMinute, drag.currentMinute);
    var end = Math.max(drag.startMinute, drag.currentMinute);
    var lowDay = Math.min(drag.startDay, drag.currentDay);
    var highDay = Math.max(drag.startDay, drag.currentDay);
    var width = Math.max(15, end - start);
    var leftPercent = (start / DAY_MINUTES) * 100;
    var widthPercent = (width / DAY_MINUTES) * 100;

    for (var day = lowDay; day <= highDay; day += 1) {
      var track = this.shadowRoot.querySelector('.track[data-day="' + day + '"]');
      if (!track) continue;
      var preview = document.createElement("div");
      preview.className = "draw-preview " + drag.preset;
      preview.style.left = leftPercent + "%";
      preview.style.width = widthPercent + "%";
      track.appendChild(preview);
      drag.previews.push(preview);
    }

    var rows = Array.from(this.shadowRoot.querySelectorAll(".chart-row[data-day-row]"));
    rows.forEach(function (row) {
      var day = Number(row.dataset.dayRow);
      row.classList.toggle("copy-target", day >= lowDay && day <= highDay);
    });
  }

  _moveDraw(event) {
    var drag = this._drag;
    if (!drag || drag.kind !== "draw" || event.pointerId !== drag.pointerId) return;
    drag.currentMinute = this._snapMinute(event.clientX, drag.track);
    drag.currentDay = this._dayAtClientY(event.clientY, drag.startDay);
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

    this._detachPointerTracking(drag);
    (drag.previews || []).forEach(function (preview) { preview.remove(); });
    this.shadowRoot.querySelectorAll(".chart-row.copy-target").forEach(function (row) {
      row.classList.remove("copy-target");
    });
    this._drag = null;

    if (!cancelled) {
      var start = Math.min(drag.startMinute, drag.currentMinute);
      var end = Math.max(drag.startMinute, drag.currentMinute);
      var lowDay = Math.min(drag.startDay, drag.currentDay);
      var highDay = Math.max(drag.startDay, drag.currentDay);

      if (end - start < 15) {
        this._error = "Bitte mindestens 15 Minuten weit ziehen.";
      } else {
        var updates = [];
        var invalidDay = -1;
        for (var day = lowDay; day <= highDay; day += 1) {
          var updated = drag.preset === "comfort"
            ? this._mergeComfortPeriods(this._draft[day].concat([{ start: start, end: end }]))
            : this._subtractReducedPeriod(this._draft[day], start, end);
          if (updated.length > 8) {
            invalidDay = day;
            break;
          }
          updates.push({ day: day, periods: updated });
        }

        if (invalidDay !== -1) {
          this._error = DAY_NAMES[invalidDay] + ": maximal 8 Komfortzeiträume.";
          this._message = "";
        } else {
          this._recordUndo();
          updates.forEach((update) => { this._draft[update.day] = update.periods; });
          this._error = "";
          var rangeLabel = lowDay === highDay
            ? DAY_NAMES[lowDay]
            : DAY_NAMES[lowDay] + " bis " + DAY_NAMES[highDay];
          this._message = (drag.preset === "comfort" ? "Komfortzeit" : "Absenkzeit") +
            " für " + rangeLabel + " eingezeichnet.";
        }
      }
    }
    this._render();
  }

  _beginDrag(event) {
    if (!this._editing || this._busy || this._drag || (event.button !== undefined && event.button !== 0)) return;
    var bar = event.currentTarget;
    var edge = event.target.closest("[data-drag-edge]");
    if (!edge && !(this._dashboardEnabled() && this._drawPreset === "move")) {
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
      bar: bar, day: day, targetDay: day, index: index, period: period, mode: mode,
      sourceTrack: track, pointerId: event.pointerId, startX: event.clientX,
      trackWidth: track.getBoundingClientRect().width,
      originalStart: period.start, originalEnd: period.end,
      currentStart: period.start, currentEnd: period.end, valid: true,
      previewBars: [], previousEnd: previousEnd, nextStart: nextStart
    };
    if (!drag.trackWidth) return;

    this._drag = drag;
    bar.classList.add("dragging");
    this._attachPointerTracking(
      drag,
      (moveEvent) => this._moveDrag(moveEvent),
      (cancelled) => this._finishDrag(cancelled)
    );
    event.preventDefault();
    event.stopPropagation();
  }

  _dayAtClientY(clientY, fallbackDay) {
    var rows = Array.from(this.shadowRoot.querySelectorAll(".chart-row[data-day-row]"));
    if (!rows.length) return fallbackDay;
    var nearest = rows.reduce(function (best, row) {
      var rect = row.getBoundingClientRect();
      var center = rect.top + rect.height / 2;
      var distance = Math.abs(clientY - center);
      return !best || distance < best.distance
        ? { day: Number(row.dataset.dayRow), distance: distance }
        : best;
    }, null);
    return nearest ? nearest.day : fallbackDay;
  }

  _clearDragPreviews(drag) {
    (drag.previewBars || []).forEach(function (preview) { preview.remove(); });
    drag.previewBars = [];
    this.shadowRoot.querySelectorAll(".chart-row.copy-target").forEach(function (row) {
      row.classList.remove("copy-target");
    });
  }

  _updateDragPreview(drag, start, end, targetDay, valid) {
    this._clearDragPreviews(drag);
    var left = (start / DAY_MINUTES) * 100;
    var width = ((end - start) / DAY_MINUTES) * 100;
    var label = this._formatTime(start, false) + "–" + this._formatTime(end, true);

    drag.bar.style.left = left + "%";
    drag.bar.style.width = width + "%";
    drag.bar.title = label;
    drag.bar.classList.toggle("drag-invalid", !valid);
    var labelElement = drag.bar.querySelector(".bar-label");
    if (labelElement) labelElement.textContent = width > 13 ? label : "";

    if (drag.mode !== "move" || targetDay === drag.day) return;

    var low = Math.min(drag.day, targetDay);
    var high = Math.max(drag.day, targetDay);
    var rows = Array.from(this.shadowRoot.querySelectorAll(".chart-row[data-day-row]"));
    rows.forEach(function (row) {
      var day = Number(row.dataset.dayRow);
      if (day !== drag.day && day >= low && day <= high) row.classList.add("copy-target");
    });

    for (var dayIndex = low; dayIndex <= high; dayIndex += 1) {
      if (dayIndex === drag.day) continue;
      var track = this.shadowRoot.querySelector('.track[data-day="' + dayIndex + '"]');
      if (!track) continue;
      var preview = drag.bar.cloneNode(true);
      preview.classList.remove("dragging");
      preview.classList.add("drag-copy-preview");
      preview.classList.toggle("drag-invalid", !valid);
      preview.querySelectorAll(".drag-handle").forEach(function (handle) { handle.remove(); });
      preview.style.left = left + "%";
      preview.style.width = width + "%";
      preview.title = DAY_NAMES[dayIndex] + " " + label;
      var previewLabel = preview.querySelector(".bar-label");
      if (previewLabel) previewLabel.textContent = width > 13 ? label : "";
      track.appendChild(preview);
      drag.previewBars.push(preview);
    }
  }

  _moveDrag(event) {
    var drag = this._drag;
    if (!drag || event.pointerId !== drag.pointerId) return;

    var deltaSteps = Math.round(((event.clientX - drag.startX) / drag.trackWidth * DAY_MINUTES) / 15);
    var delta = deltaSteps * 15;
    var duration = drag.originalEnd - drag.originalStart;
    var clamp = function (value, min, max) { return Math.max(min, Math.min(max, value)); };
    var targetDay = drag.mode === "move"
      ? this._dayAtClientY(event.clientY, drag.day)
      : drag.day;

    var start = drag.originalStart;
    var end = drag.originalEnd;
    var valid = true;
    var invalidReason = "";

    if (drag.mode === "start") {
      start = clamp(drag.originalStart + delta, drag.previousEnd, drag.originalEnd - 15);
    } else if (drag.mode === "end") {
      end = clamp(drag.originalEnd + delta, drag.originalStart + 15, drag.nextStart);
    } else {
      // Horizontal movement changes the time on the source day and on every copied day.
      start = clamp(drag.originalStart + delta, drag.previousEnd, drag.nextStart - duration);
      end = start + duration;

      var low = Math.min(drag.day, targetDay);
      var high = Math.max(drag.day, targetDay);
      for (var dayIndex = low; dayIndex <= high; dayIndex += 1) {
        if (dayIndex === drag.day) continue;
        var targetPeriods = this._draft[dayIndex] || [];
        if (targetPeriods.length >= 8) {
          valid = false;
          invalidReason = DAY_NAMES[dayIndex] + ": maximal 8 Komfortzeiträume.";
          break;
        }
        if (targetPeriods.some(function (period) {
          return start < period.end && end > period.start;
        })) {
          valid = false;
          invalidReason = "Der Zeitraum überschneidet sich am " + DAY_NAMES[dayIndex] +
            " mit einem vorhandenen Komfortzeitraum.";
          break;
        }
      }
    }

    drag.targetDay = targetDay;
    drag.currentStart = start;
    drag.currentEnd = end;
    drag.valid = valid;
    drag.invalidReason = invalidReason;
    this._updateDragPreview(drag, start, end, targetDay, valid);
    event.preventDefault();
  }

  _finishDrag(cancelled) {
    var drag = this._drag;
    if (!drag) return;
    this._detachPointerTracking(drag);
    this._clearDragPreviews(drag);
    drag.bar.classList.remove("dragging", "drag-invalid");

    if (!cancelled && drag.valid !== false) {
      var start = drag.currentStart === undefined ? drag.originalStart : drag.currentStart;
      var end = drag.currentEnd === undefined ? drag.originalEnd : drag.currentEnd;
      if (start !== drag.originalStart || end !== drag.originalEnd ||
          (drag.mode === "move" && drag.targetDay !== drag.day)) this._recordUndo();
      drag.period.start = start;
      drag.period.end = end;

      if (drag.mode === "move" && drag.targetDay !== drag.day) {
        var low = Math.min(drag.day, drag.targetDay);
        var high = Math.max(drag.day, drag.targetDay);
        var copiedDays = [];
        for (var dayIndex = low; dayIndex <= high; dayIndex += 1) {
          if (dayIndex === drag.day) continue;
          this._draft[dayIndex].push({ start: start, end: end });
          this._draft[dayIndex].sort(function (a, b) { return a.start - b.start; });
          copiedDays.push(DAY_NAMES[dayIndex]);
        }
        this._message = "Zeitraum zusätzlich auf " + copiedDays.join(", ") + " übertragen.";
      }
      this._draft[drag.day].sort(function (a, b) { return a.start - b.start; });
      this._error = "";
      if (drag.mode === "move" && drag.targetDay === drag.day &&
          (start !== drag.originalStart || end !== drag.originalEnd)) {
        this._message = "";
      }
    } else if (!cancelled && drag.valid === false) {
      this._error = drag.invalidReason || "Der Zeitraum kann an dieser Position nicht abgelegt werden.";
      this._message = "";
    } else {
      this._error = "";
      this._message = "";
    }

    this._drag = null;
    this._render();
  }

  _handleTimeChange(input) {
    var day = Number(input.dataset.day);
    var index = Number(input.dataset.index);
    var field = input.dataset.field;
    try {
      var parsed = this._parseTime(input.value, field === "end");
      if (this._draft[day][index][field] !== parsed) this._recordUndo();
      this._draft[day][index][field] = parsed;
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
    if (action === "undo") { this._undo(); return; }
    if (action === "redo") { this._redo(); return; }
    if (action === "copy-schedule") { this._copyScheduleFromSelectedThermostat(); return; }
    if (action === "export-backup") { this._exportBackup(); return; }
    if (action === "import-backup") { this._importBackup(); return; }
    if (action === "save-temperatures") {
      await this._saveTemperatures();
      return;
    }
    if (action === "edit-template") {
      var templateSelect = this.shadowRoot.querySelector("[data-template-select]");
      var templateUid = templateSelect ? templateSelect.value : "";
      var templateState = this._hass.states[this._config.entity];
      var templates = templateState && templateState.attributes
        ? templateState.attributes.weekly_templates || []
        : [];
      var selectedTemplate = templates.find(function (item) {
        return item && String(item.uid) === String(templateUid);
      });
      if (!selectedTemplate) {
        this._error = "Bitte eine FRITZ!Box-Zeitplanvorlage auswählen.";
        this._render();
        return;
      }
      this._activeTemplate = {
        uid: String(selectedTemplate.uid),
        name: String(selectedTemplate.name || ""),
        timer_mode: String(selectedTemplate.timer_mode || "weekly")
      };
      this._templateNameDraft = this._activeTemplate.name;
      this._draft = this._makeDraft(selectedTemplate.weekly_schedule || []);
      this._undoStack = [];
      this._redoStack = [];
      this._editing = true;
      this._message = "Vorlage geladen. Änderungen werden erst nach dem Speichern in der FRITZ!Box übernommen.";
      this._error = "";
      this._render();
      return;
    }
    if (action === "preset-comfort" || action === "preset-reduced" || (action === "preset-move" && this._dashboardEnabled())) {
      this._drawPreset = action.slice("preset-".length);
      this._render();
      return;
    }
    if (action === "edit") {
      var state = this._hass.states[this._config.entity];
      this._draft = this._makeDraft(this._scheduleFromState(state));
      this._undoStack = [];
      this._redoStack = [];
      this._editing = true;
      if (this._dashboardEnabled()) this._drawPreset = "move";
      this._render();
      return;
    }
    if (action === "cancel") {
      this._editing = false;
      this._draft = null;
      this._activeTemplate = null;
      this._templateNameDraft = "";
      this._undoStack = [];
      this._redoStack = [];
      this._render();
      return;
    }
    if (action === "add") {
      if (this._draft[day].length >= 8) this._error = DAY_NAMES[day] + ": maximal 8 Komfortzeiträume.";
      else {
        this._recordUndo();
        this._draft[day].push(this._defaultInterval(this._draft[day]));
        this._draft[day].sort(function (a, b) { return a.start - b.start; });
      }
      this._render();
      return;
    }
    if (action === "remove") {
      this._recordUndo();
      this._draft[day].splice(index, 1);
      this._render();
      return;
    }
    if (action === "save") await this._save();
  }

  async _saveTemplate() {
    var state = this._hass.states[this._config.entity];
    var unitUid = state && state.attributes ? state.attributes.unit_uid : null;
    var nameInput = this.shadowRoot.querySelector("[data-template-name]");
    var templateName = nameInput ? nameInput.value.trim() : String(this._templateNameDraft || "");
    if (!unitUid || !this._activeTemplate) {
      this._error = "Thermostat oder FRITZ!Box-Vorlage wurde nicht gefunden.";
      this._render();
      return;
    }
    if (!templateName || new TextEncoder().encode(templateName).length > 79) {
      this._error = "Der Vorlagenname muss 1 bis 79 UTF-8-Bytes lang sein.";
      return;
    }
    this._templateNameDraft = templateName;
    try {
      this._validateDraft();
      var entries = this._buildEntries();
      this._busy = true;
      this._error = "";
      this._message = "";
      this._render();
      await this._hass.callService(DOMAIN, "set_weekly_template", {
        unit_uid: String(unitUid),
        template_uid: this._activeTemplate.uid,
        name: templateName,
        entries: entries
      });
      this._busy = false;
      this._editing = false;
      this._draft = null;
      this._activeTemplate = null;
      this._templateNameDraft = "";
      this._undoStack = [];
      this._redoStack = [];
      this._message = 'FRITZ!Box-Vorlage "' + templateName + '" wurde gespeichert.';
      this._render();
    } catch (error) {
      this._busy = false;
      this._error = error && error.message ? error.message : String(error);
      this._render();
    }
  }

  async _save() {
    if (this._activeTemplate) {
      await this._saveTemplate();
      return;
    }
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
      this._activeTemplate = null;
      this._templateNameDraft = "";
      this._undoStack = [];
      this._redoStack = [];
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



/**
 * The fixed dashboard has its own custom element and markup. Do not instantiate
 * the public Lovelace card by its tag: a cached older Lovelace resource can
 * already own that tag and would silently render the old orange design.
 */
class FritzboxFixedWeekCard extends FritzboxThermostatScheduleCard {
  constructor() {
    super();
    this._drawPreset = "move";
    this._baseline = null;
    this._baselineKey = "";
    this._templateBaseName = "";
    this._temperatureEdits = {};
    this._detailsOpen = new Set();
  }

  _dashboardEnabled() { return true; }

  set hass(hass) {
    this._hass = hass;
    const active = this.shadowRoot?.activeElement;
    if (this._drag || (active?.matches?.("input,select") && !this._busy)) return;
    this._render();
  }

  _stateForWeek() {
    const state = this._hass?.states?.[this._config?.entity];
    return state && !["unknown","unavailable"].includes(state.state) &&
      Array.isArray(state.attributes?.weekly_schedule) && state.attributes?.unit_uid ? state : null;
  }

  _daysChanged() {
    if (!this._draft || !this._baseline) return [];
    return this._draft.flatMap((day,index) => JSON.stringify(day) !== JSON.stringify(this._baseline[index]) ? [index] : []);
  }

  _hasUnsavedChanges() {
    return this._daysChanged().length > 0 ||
      (!!this._activeTemplate && this._templateNameDraft !== this._templateBaseName) ||
      Object.keys(this._temperatureEdits || {}).length > 0;
  }

  _syncDashboard(state) {
    const key = this._config.entity + ":" + (this._activeTemplate?.uid || "");
    const confirmed = this._makeDraft(this._scheduleFromState(state));
    if (this._activeTemplate) {
      // The base card has already loaded the selected template into the draft.
      if (key !== this._baselineKey || !this._baseline) {
        this._baseline = this._cloneDraft(this._draft);
        this._templateBaseName = this._activeTemplate.name;
        this._baselineKey = key;
      }
    } else if (!this._draft || key !== this._baselineKey ||
      (!this._busy && !this._daysChanged().length)) {
      if (!this._baseline || JSON.stringify(this._baseline) !== JSON.stringify(confirmed)) {
        this._undoStack = [];
        this._redoStack = [];
      }
      this._draft = this._cloneDraft(confirmed);
      this._baseline = this._cloneDraft(confirmed);
      this._baselineKey = key;
      this._templateBaseName = "";
    }
    // Editing is always available on the fixed dashboard, but nothing is
    // transmitted until the user presses the save button.
    this._editing = true;
    return confirmed;
  }

  _chartDashboard(confirmed, attrs) {
    const now = this._dashboardNow();
    const changed = this._daysChanged();
    const temperature = value => value == null ? "" : " " + Number(value).toLocaleString("de-DE") + " °C";
    return '<div class="hours"><span></span><div class="hour-labels">'+[0,6,12,18,24].map(h=>'<span style="left:'+h/24*100+'%">'+String(h).padStart(2,"0")+':00</span>').join("")+'</div><span></span></div>'+
      '<div class="chart">'+this._draft.map((intervals,day)=>{
        const today = now.day === day;
        const dirty = changed.includes(day);
        const active = !this._activeTemplate && today && !dirty && confirmed[day].some(p=>p.start<=now.minute && now.minute<p.end);
        const note = dirty?"Entwurf":active?"Jetzt aktiv":intervals.length?intervals.length+" Fenster":"Absenkung";
        return '<div class="chart-row'+(today?' today':'')+'" data-day-row="'+day+'"><div class="day-name day-copy-source" data-copy-day="'+day+'" title="Tagesplan greifen und auf andere Wochentage ziehen"><span class="long-day">'+DAY_NAMES[day]+'</span><span class="short-day">'+DAY_NAMES[day].slice(0,2)+'</span>'+(today?'<i class="today-dot"></i>':'')+'</div>'+
          this._timeline(intervals,day,{today,now:now.minute,active,isDraft:dirty})+
          '<span class="day-status'+(active?' active':'')+'">'+note+'</span></div>';
      }).join("")+'</div>'+
      '<div class="legend"><span><i class="comfort-dot"></i>Komfort'+this._escape(temperature(attrs.comfort_temperature))+'</span><span><i class="reduced-dot"></i>Absenkung'+this._escape(temperature(attrs.reduced_temperature))+'</span><span><i class="draft-dot"></i>Entwurf</span><span><i class="active-dot"></i>Aktuelles Zeitfenster laut Plan</span><span><i class="now-dot"></i>Jetzt · '+this._formatTime(now.minute,false)+'</span></div>';
  }

  _dashboardStyles() {
    return `
      :host{display:block;width:100%;font-family:Inter,Roboto,"Segoe UI",sans-serif;font-size:14px;min-width:0}
      *{box-sizing:border-box}
      .dashboard{--ink:#172a38;--muted:#607482;--line:#e1e8ec;--track:#f4f6f7;--surface:#fff;--teal:#087f72;--selected:#e6f5ee;--active:#159a62;--error:#ac3935;--button-text:#fff;--shadow:0 2px 10px #163c4e08;color:var(--ink);display:grid;gap:14px}
      .dashboard.dark{--ink:#edf5f6;--muted:#a3b8c2;--line:#354953;--track:#25353e;--surface:#18252e;--teal:#65d9bf;--selected:#163c34;--active:#159a62;--error:#ffaaa0;--button-text:#122820;--shadow:0 2px 10px #0002;color-scheme:dark}
      .week-card,.extra-card{background:var(--surface);border:1px solid var(--line);border-radius:24px;padding:clamp(16px,2.4vw,30px);box-shadow:var(--shadow);min-width:0}
      .week-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:25px;flex-wrap:wrap}
      h2,h3,p{margin:0}h2{font-size:clamp(20px,2vw,24px);font-weight:750;line-height:1.2;letter-spacing:-.3px}h3{font-size:16px;font-weight:720;line-height:1.3}
      .muted,.subtitle{color:var(--muted);font-size:13px;line-height:1.45;margin-top:5px}
      ::slotted(label){min-width:0}
      button,select,input{font:inherit;color:var(--ink);border:1px solid var(--line);background:var(--surface);border-radius:10px;min-height:40px;padding:8px 12px}
      button{cursor:pointer;font-weight:650}button:hover:not(:disabled){background:var(--track)}button:disabled,select:disabled,input:disabled{opacity:.52;cursor:not-allowed}button:focus-visible,select:focus-visible,input:focus-visible,.bar:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
      .tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .tools .caption{color:var(--muted);font-size:13px;margin-right:3px}
      .tool{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:43px;padding:8px 13px;font-size:13px}
      .tool ha-icon{--mdc-icon-size:18px}
      .tool.selected{border-color:var(--teal);background:var(--selected);color:var(--teal);box-shadow:inset 0 0 0 1px var(--teal)}
      .hint{color:var(--muted);font-size:13px;line-height:1.45;margin:10px 0 0}
      .hours,.chart-row{display:grid;grid-template-columns:125px minmax(0,1fr) 115px;gap:10px;align-items:center}
      .hours{margin:22px 0 8px;color:var(--muted);font-size:12px}
      .hour-labels{position:relative;height:19px;min-width:0}
      .hour-labels span{position:absolute;transform:translateX(-50%);white-space:nowrap}.hour-labels span:first-child{transform:none}.hour-labels span:last-child{transform:translateX(-100%)}
      .chart-row{border-top:1px solid var(--line);padding:9px 0;border-radius:10px;min-width:0}
      .chart-row.today{background:var(--track)}.chart-row.copy-target{background:var(--selected);outline:1px dashed var(--teal)}
      .day-name{display:flex;align-items:center;gap:6px;padding:8px;font-size:14px;font-weight:720;min-width:0;cursor:grab;user-select:none;touch-action:none}
      .today .day-name{color:var(--teal)}.today-dot{width:7px;height:7px;background:var(--teal);border-radius:50%;flex:none}
      .short-day{display:none}.day-status{font-size:12px;color:var(--muted);overflow-wrap:anywhere;padding-right:3px}.day-status.active{color:var(--teal);font-weight:750}
      .track{position:relative;height:44px;background:repeating-linear-gradient(to right,transparent 0,transparent calc(25% - 1px),var(--line) calc(25% - 1px),var(--line) 25%),var(--track);border:1px solid var(--line);border-radius:9px;overflow:hidden;touch-action:none;user-select:none}
      .track.draw-enabled{cursor:crosshair}.track.move-mode{cursor:default}
      .bar{position:absolute;top:3px;bottom:3px;border-radius:6px;background:#087f72;color:#fff;display:flex;align-items:center;justify-content:center;min-width:0;font-size:11px;font-weight:750;overflow:hidden;text-align:center;white-space:nowrap;touch-action:none;user-select:none;cursor:crosshair}
      .move-mode .bar{cursor:grab}
      .bar.active{background:#159a62;outline:1px solid #fff9;outline-offset:-2px;box-shadow:0 0 0 1px #159a62}
      .bar.draft{border:2px dashed #ffc877}.bar.dragging{z-index:8;cursor:grabbing}.bar.drag-invalid{background:var(--error)!important;color:white}.bar.drag-copy-preview{opacity:.72;pointer-events:none}
      .bar-label{pointer-events:none;overflow:hidden;max-width:76%}
      .drag-handle{position:absolute;top:0;bottom:0;width:min(14px,34%);background:#ffffff28;border-radius:3px;cursor:ew-resize;z-index:3;touch-action:none}
      .drag-handle.start{left:0}.drag-handle.end{right:0}.drag-handle:after{content:"";position:absolute;top:5px;left:50%;transform:translateX(-50%);width:3px;height:12px;border-left:1px solid #fffd;border-right:1px solid #fffd}
      .track:not(.move-mode) .drag-handle,.drag-copy-preview .drag-handle{display:none}
      .draw-preview{position:absolute;top:3px;bottom:3px;z-index:5;pointer-events:none;border-radius:5px;box-sizing:border-box}
      .draw-preview.comfort{background:#087f72;opacity:.8}.draw-preview.reduced{background:var(--track);border:2px dashed var(--teal);opacity:.95}
      .now-marker{position:absolute;inset-block:0;width:2px;background:#e87945;pointer-events:none;z-index:10}
      .legend{display:flex;gap:8px 16px;flex-wrap:wrap;align-items:center;font-size:12px;color:var(--muted);margin:16px 0 21px}
      .legend span{display:inline-flex;align-items:center;gap:6px}.legend i{width:14px;height:9px;border-radius:3px;background:#087f72;flex:none}
      .legend .reduced-dot{background:var(--track);border:1px solid var(--line)}.legend .draft-dot{border:1px dashed #ffc877}.legend .active-dot{background:#159a62}.legend .now-dot{width:2px;height:14px;background:#e87945}
      .week-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--line);padding-top:17px}
      .week-footer strong{font-size:15px}.footer-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .primary{background:var(--teal);color:var(--button-text);border-color:var(--teal);min-height:45px;padding:10px 15px}
      .primary:hover:not(:disabled){background:var(--teal);filter:brightness(.93)}.primary:disabled{opacity:.55}
      .status{color:var(--teal);font-size:13px;line-height:1.45;margin-top:10px}.error{color:var(--error);font-size:13px;line-height:1.45;margin-top:10px}
      .extras{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
      .extra-card{border-radius:17px;padding:18px}
      summary{font-weight:700;cursor:pointer;font-size:15px;line-height:1.4}details>div{margin-top:12px}
      .temperature-editor,.extra-tools,.template-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:end}
      .temperature-editor label,.template-tools label{display:flex;flex-direction:column;gap:5px;color:var(--muted);font-size:12px;min-width:0}
      .temperature-input{width:100px}.template-tools select,.template-tools input,.extra-tools select{max-width:100%;min-width:0}
      .manual{grid-column:1/-1}.edit-day{display:grid;grid-template-columns:105px minmax(0,1fr);gap:7px;padding:10px 0;border-bottom:1px solid var(--line)}
      .edit-day h4{margin:6px 0 0;font-size:13px}.period{grid-column:2;display:flex;gap:7px;align-items:center;flex-wrap:wrap}.period input{width:110px}.empty,.add{grid-column:2}.empty,.to{color:var(--muted);font-size:12px}.add{justify-self:start;color:var(--teal)}.remove{color:var(--error)}
      .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
      .template-banner{display:flex;gap:10px;align-items:end;flex-wrap:wrap;padding:12px 0;margin-top:5px}.template-banner label{display:flex;flex-direction:column;gap:4px;color:var(--muted);font-size:12px}
      @media(min-width:1500px){.hours,.chart-row{grid-template-columns:150px minmax(0,1fr) 135px;gap:13px}.track{height:50px}.chart-row{padding:10px 0}}
      @media(max-width:850px){.hours,.chart-row{grid-template-columns:90px minmax(0,1fr) 85px;gap:7px}.day-name{font-size:12px}.day-status{font-size:11px}.extras{grid-template-columns:1fr}}
      @media(max-width:600px){.week-card{padding:13px;border-radius:16px}.week-header{gap:12px;margin-bottom:15px;flex-direction:column}.tools{gap:5px}.tools .caption{width:100%}.tool{padding:7px 8px;font-size:11px;min-height:39px}.tool ha-icon{--mdc-icon-size:15px}.hours,.chart-row{grid-template-columns:34px minmax(0,1fr) 53px;gap:5px}.chart-row{padding:6px 0}.day-name{padding:4px 0;font-size:12px}.long-day{display:none}.short-day{display:block}.day-status{font-size:9px;padding:0}.track{height:34px;touch-action:pan-y}.bar{touch-action:pan-y}.bar-label{display:none}.legend{gap:7px 10px;font-size:10px}.hours{font-size:9px}.week-footer{flex-direction:column;align-items:stretch}.footer-actions button{flex:1}.edit-day{display:block}.period{flex-wrap:nowrap;margin:5px 0}.period label{min-width:0;flex:1}.period input{width:100%;min-width:0}.period .to{display:none}.add{margin-top:8px}.hint{font-size:12px}.temperature-editor label{flex:1 1 80px}}
      @media(max-width:360px){.hours,.chart-row{grid-template-columns:24px minmax(0,1fr) 45px}.today-dot{width:4px;height:4px}.day-name{gap:2px}.tool{font-size:10px;padding:6px}}
    `;
  }

  _render() {
    if (!this.shadowRoot || !this._config || !this._hass || this._drag) return;
    const root = this.shadowRoot;
    root.querySelectorAll("details[data-extra]").forEach(el=>{
      if (el.open) this._detailsOpen.add(el.dataset.extra); else this._detailsOpen.delete(el.dataset.extra);
    });
    const dark = this._hass.themes?.darkMode ?? (typeof window.matchMedia==="function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const state = this._stateForWeek();
    const shell = '<style>'+this._dashboardStyles()+'</style><div class="dashboard'+(dark?' dark':'')+'">';
    const heading = '<div class="week-header"><div><h2>Wochenprogramm</h2><p class="subtitle">Zeitfenster im 15-Minuten-Raster bearbeiten</p></div><slot name="thermostat"></slot></div>';
    if (!state) {
      root.innerHTML=shell+'<section class="week-card">'+heading+'<p class="muted" role="status">Heizplan momentan nicht verfügbar.'+(this._hasUnsavedChanges()?' Der Entwurf bleibt erhalten.':'')+'</p></section></div>';
      return;
    }
    const attrs = officialAttributes(this._hass,state.attributes || {});
    const confirmed = this._syncDashboard(state);
    const days = this._daysChanged();
    const dirty = days.length>0 || (!!this._activeTemplate && this._templateNameDraft!==this._templateBaseName);
    let valid=true;
    try{this._validateDraft();}catch{valid=false;}
    const disabled = this._busy ? " disabled" : "";
    const format = v=>v==null?"":Number(v).toLocaleString("de-DE")+" °C";
    const tools = [["move","cursor-move","Verschieben / Größe"],["comfort","pencil","Komfort "+format(attrs.comfort_temperature)],["reduced","eraser","Absenkung "+format(attrs.reduced_temperature)]];
    const hint = this._drawPreset==="move"?"Block ziehen · linke oder rechte Kante greifen, um Anfang oder Ende zu ändern.":this._drawPreset==="comfort"?"Zeitbereich über einen oder mehrere Tage ziehen, um Komfortzeiten einzuzeichnen.":"Zeitbereich über einen oder mehrere Tage ziehen, um Komfortzeiten zu entfernen.";
    const toolbar = '<div class="tools"><span class="caption">Bearbeiten:</span>'+tools.map(([key,icon,label])=>'<button class="tool'+(this._drawPreset===key?' selected':'')+'" data-action="preset-'+key+'" aria-pressed="'+(this._drawPreset===key)+'"'+disabled+'><ha-icon icon="mdi:'+icon+'"></ha-icon>'+this._escape(label)+'</button>').join("")+'</div><p class="hint">'+hint+'</p>';
    const templateBanner = this._activeTemplate?'<div class="template-banner"><label>Vorlagenname<input data-template-name value="'+this._escape(this._templateNameDraft)+'" maxlength="39"'+disabled+'></label><p class="muted">Du bearbeitest eine Vorlage, nicht den aktiven Thermostat-Zeitplan.</p></div>':"";
    const status = (this._error?'<p class="error" role="alert">'+this._escape(this._error)+'</p>':"")+(this._message?'<p class="status" role="status">'+this._escape(this._message)+'</p>':"");
    const footer = '<div class="week-footer"><div><strong data-day-count>'+days.length+' '+(days.length===1?"Tag geändert":"Tage geändert")+'</strong><p class="muted">Änderungen werden erst beim Speichern übertragen.</p></div><div class="footer-actions">'+(dirty||this._activeTemplate?'<button data-action="cancel"'+disabled+'>Verwerfen'+(this._activeTemplate?" / Vorlage schließen":"")+'</button>':"")+'<button class="primary" data-action="save"'+(!dirty||!valid||this._busy?' disabled':'')+'>'+(this._busy?'Speichere …':this._activeTemplate?'Vorlage speichern':'Alle Änderungen speichern')+'</button></div></div>';
    const open = key=>this._detailsOpen.has(key)?" open":"";
    const tempInput = (key,value)=>'<input class="temperature-input" type="number" min="8" max="28" step="0.5" data-temperature="'+key+'" value="'+this._escape(this._temperatureEdits[key]??(value==null?"":Number(value).toFixed(1)))+'"'+disabled+'>';
    const temperature = '<details class="extra-card" data-extra="temperature"'+open("temperature")+'><summary>Komfort- und Absenktemperatur</summary><div class="temperature-editor"><label>Komfort °C'+tempInput("comfort",attrs.comfort_temperature)+'</label><label>Absenkung °C'+tempInput("reduced",attrs.reduced_temperature)+'</label><button data-action="save-temperatures"'+disabled+'>Temperaturen speichern</button><button data-action="reset-temperatures"'+disabled+'>Verwerfen</button></div></details>';
    const templateOptions=(attrs.weekly_templates||[]).filter(t=>t?.uid&&t.name&&Array.isArray(t.weekly_schedule)).map(t=>'<option value="'+this._escape(t.uid)+'">'+this._escape(t.name)+'</option>').join("");
    const otherOptions=this._otherThermostatOptions();
    const more = '<details class="extra-card" data-extra="more"'+open("more")+'><summary>Vorlagen, Kopieren und Backup</summary><div class="extra-tools"><button data-action="undo"'+(!this._undoStack.length||this._busy?" disabled":"")+'>↶ Rückgängig</button><button data-action="redo"'+(!this._redoStack.length||this._busy?" disabled":"")+'>↷ Wiederholen</button><button data-action="export-backup"'+disabled+'>Backup exportieren</button><button data-action="import-backup"'+disabled+'>Backup importieren</button></div><div class="template-tools"><label>Anderen Thermostat übernehmen<select data-copy-source'+disabled+'>'+(otherOptions||'<option value="">Keine weiteren Thermostate</option>')+'</select></label><button data-action="copy-schedule"'+(!otherOptions||this._busy?" disabled":"")+'>Übernehmen</button></div>'+(templateOptions?'<div class="template-tools"><label>FRITZ!Box-Zeitplanvorlage<select data-template-select'+disabled+'><option value="">Vorlage auswählen …</option>'+templateOptions+'</select></label><button data-action="edit-template"'+disabled+'>Vorlage bearbeiten</button></div>':'')+'</details>';
    const manual='<details class="extra-card manual" data-extra="manual"'+open("manual")+'><summary>Uhrzeiten genau eingeben</summary><div class="editor">'+this._renderEditor()+'</div></details>';
    root.innerHTML=shell+'<section class="week-card">'+heading+templateBanner+toolbar+this._chartDashboard(confirmed,attrs)+footer+status+'</section><div class="extras">'+temperature+more+manual+'</div></div>';
    root.querySelectorAll("button[data-action]").forEach(button=>{
      if(this._busy)button.disabled=true;
      button.addEventListener("click",event=>this._handleAction(event.currentTarget));
    });
    root.querySelectorAll("input[data-field]").forEach(input=>{
      input.disabled=this._busy;
      input.addEventListener("change",event=>this._handleTimeChange(event.currentTarget));
    });
    root.querySelectorAll("input[data-temperature]").forEach(input=>input.addEventListener("input",()=>{this._temperatureEdits[input.dataset.temperature]=input.value;}));
    root.querySelector("[data-template-name]")?.addEventListener("input",event=>{
      this._templateNameDraft=event.currentTarget.value;
      const save=root.querySelector("[data-action=save]");
      if(save)save.disabled=this._busy||!valid||!(this._daysChanged().length||this._templateNameDraft!==this._templateBaseName);
    });
    root.querySelectorAll(".bar.draggable").forEach(bar=>bar.addEventListener("pointerdown",event=>this._beginDrag(event)));
    root.querySelectorAll(".track").forEach(track=>track.addEventListener("pointerdown",event=>this._beginDraw(event)));
    root.querySelectorAll(".day-copy-source").forEach(handle=>handle.addEventListener("pointerdown",event=>this._beginCopyDay(event)));
  }

  openTemplate(uid) {
    const state=this._stateForWeek();
    if (!state || this._busy || this._drag || this._hasUnsavedChanges()) return false;
    const template=(state.attributes.weekly_templates||[]).find(item=>String(item?.uid)===String(uid));
    if (!template || !Array.isArray(template.weekly_schedule)) return false;
    const select=this.shadowRoot.querySelector("[data-template-select]");
    if (!select) return false;
    select.value=String(uid);
    if (select.value!==String(uid)) return false;
    this._baselineKey="";
    this._handleAction({dataset:{action:"edit-template"}});
    return true;
  }

  async _handleAction(button) {
    if (this._busy || !this._stateForWeek()) return;
    const action=button.dataset.action;
    if(action==="edit-template" && (this._daysChanged().length ||
      (this._activeTemplate && this._templateNameDraft!==this._templateBaseName))){
      this._error="Bitte den aktuellen Wochenentwurf zuerst speichern oder verwerfen.";
      this._render();return;
    }
    if(action==="save" && !this._daysChanged().length &&
      !(this._activeTemplate && this._templateNameDraft!==this._templateBaseName)) return;
    if(action==="save" && this._activeTemplate) {
      const template=(this._stateForWeek().attributes.weekly_templates||[]).find(item=>String(item?.uid)===this._activeTemplate.uid);
      if(!template || String(template.name||"")!==this._templateBaseName ||
          String(template.timer_mode||"weekly")!==this._activeTemplate.timer_mode ||
          JSON.stringify(this._makeDraft(template.weekly_schedule||[]))!==JSON.stringify(this._baseline)){
        this._error="Die gespeicherte Vorlage wurde zwischenzeitlich geändert oder entfernt. Bitte den Entwurf verwerfen und die Vorlage erneut öffnen.";
        this._render();return;
      }
    }
    if(action==="save" && !this._activeTemplate) {
      const current=this._makeDraft(this._scheduleFromState(this._stateForWeek()));
      if(JSON.stringify(current)!==JSON.stringify(this._baseline)){
        this._error="Der gespeicherte Wochenplan wurde zwischenzeitlich geändert. Bitte den Entwurf verwerfen und neu bearbeiten.";
        this._render();return;
      }
    }
    if(action==="cancel") {
      this._baseline=null;
      this._baselineKey="";
      this._drawPreset="move";
    }
    if(action==="reset-temperatures"){ this._temperatureEdits={};this._render();return; }
    if(action==="save-temperatures") {
      const inputs=[...this.shadowRoot.querySelectorAll("input[data-temperature]")];
      if(inputs.some(input=>input.value.trim()==="")){
        this._error="Bitte beide Temperaturen eingeben.";
        this._render();return;
      }
    }
    await super._handleAction(button);
    if(action==="save-temperatures" && !this._error){this._temperatureEdits={};this._render();}
    else if(action==="save-temperatures" && this._error)this._render();
  }
}

if (!customElements.get("fritzbox-thermostat-fixed-week-card")) {
  customElements.define("fritzbox-thermostat-fixed-week-card",FritzboxFixedWeekCard);
}

// The following helpers use only confirmed plan data. They do not infer valve
// position, energy use or a running heater from a target temperature.
function dashboardWeekly(entries) {
  if (!Array.isArray(entries)) return null;
  const times = new Set(), result = [];
  for (const entry of entries) {
    const time = entry?.time;
    const preset = String(entry?.preset || entry?.temperaturePreset || "").toLowerCase();
    if (!Number.isInteger(time) || time < 0 || time >= WEEK_MINUTES || times.has(time) ||
        !["comfort","reduced"].includes(preset)) return null;
    times.add(time);
    result.push({time,preset});
  }
  return result.sort((a,b)=>a.time-b.time);
}

function dashboardPlan(entries, timerMode, now) {
  if (timerMode !== "weekly") return {mode:timerMode==="disabled"?"disabled":"unknown", active:null, next:null, days:null};
  const schedule = dashboardWeekly(entries);
  if (!schedule?.length) return {mode:"unknown",active:null,next:null,days:null};
  const minute = now.day*DAY_MINUTES+now.minute;
  const active = schedule.filter(point=>point.time<=minute).at(-1)?.preset || schedule.at(-1).preset;
  const next = schedule.map((point,index)=>({
    ...point, change:point.preset!==schedule[(index+schedule.length-1)%schedule.length].preset,
    distance:(point.time-minute+WEEK_MINUTES)%WEEK_MINUTES || WEEK_MINUTES
  })).filter(point=>point.change).sort((a,b)=>a.distance-b.distance)[0] || null;
  const days = Array.from({length:7},(_,day)=>{
    const intervals=FritzboxThermostatScheduleCard.prototype._intervalsForDay(schedule,day);
    return {intervals,minutes:intervals.reduce((sum,p)=>sum+p.end-p.start,0)};
  });
  return {mode:"weekly",active,next,days};
}

const dashboardNumber = value => typeof value==="number" && Number.isFinite(value) ? value : null;
const dashboardTemp = value => dashboardNumber(value)===null ? "–" : value.toLocaleString("de-DE",{minimumFractionDigits:1,maximumFractionDigits:1})+" °C";
const dashboardDuration = minutes => Math.floor(minutes/60)+" h "+String(minutes%60).padStart(2,"0")+" min";
const dashboardHours = minutes => (minutes/60).toLocaleString("de-DE",{maximumFractionDigits:2})+" h";

function dashboardStatus(attrs, available, plan) {
  if (!attrs.official_mapped) return {text:"FRITZ!SmartHome nicht zugeordnet",tone:"off",icon:"link-off"};
  if (!available && attrs.connected!==true) return {text:"Nicht verfügbar",tone:"off",icon:"alert-circle-outline"};
  if (attrs.connected===false) return {text:"Nicht verbunden",tone:"off",icon:"wifi-off"};
  if (attrs.window_open_active===true) return {text:"Fenster-offen-Modus",tone:"neutral",icon:"window-open-variant"};
  if (attrs.boost_active===true) return {text:"Boost aktiv",tone:"warm",icon:"flash"};
  if (attrs.holiday_active===true) return {text:"Urlaubsmodus",tone:"neutral",icon:"palm-tree"};
  if (attrs.summer_active===true) return {text:"Sommermodus",tone:"neutral",icon:"white-balance-sunny"};
  if (attrs.official_hvac_mode==="off") return {text:"Aus",tone:"neutral",icon:"power"};
  if (attrs.official_preset==="comfort") return {text:"Komfort (FRITZ!SmartHome)",tone:"warm",icon:"white-balance-sunny"};
  if (attrs.official_preset==="eco") return {text:"Absenkung (FRITZ!SmartHome)",tone:"neutral",icon:"weather-night"};
  if (plan.mode==="disabled") return {text:"Wochenplan deaktiviert",tone:"neutral",icon:"calendar-remove"};
  if (plan.active==="comfort") return {text:"Komfort laut Plan",tone:"warm",icon:"white-balance-sunny"};
  if (plan.active==="reduced") return {text:"Absenkung laut Plan",tone:"neutral",icon:"weather-night"};
  return {text:"Status unbekannt",tone:"neutral",icon:"help-circle-outline"};
}

// Use only the backend's official climate mapping, and only the HA entity's
// supported modes, target limits and raw (HA unit-system) temperature values.
function thermostatControl(hass, scheduleId) {
  const schedule=hass?.states?.[scheduleId];
  const attrs=schedule?.attributes || {};
  const id=attrs.official_entities?.climate;
  const climate=typeof id==="string" && id.startsWith("climate.") ? hass.states[id] : null;
  const a=climate?.attributes || {};
  const mode=climate?.state;
  const live=mode==="heat" || mode==="off";
  const official=officialAttributes(hass,attrs);
  const locked=official.holiday_active===true || official.summer_active===true;
  const modes=Array.isArray(a.hvac_modes)?a.hvac_modes:[];
  const canPower=live && !locked && modes.includes("heat") && modes.includes("off");
  const raw=dashboardNumber(a.temperature);
  const min=dashboardNumber(a.min_temp), max=dashboardNumber(a.max_temp);
  const unit=a.temperature_unit || hass?.config?.unit_system?.temperature;
  const step=dashboardNumber(a.target_temp_step)>0 ? a.target_temp_step : unit==="°F"?1:0.5;
  const canTemp=live && mode==="heat" && !locked && (Number(a.supported_features)&1)!==0 &&
    raw!==null && min!==null && max!==null && min<=raw && raw<=max;
  return {id,mode,canPower,canTemp,raw,min,max,step,locked};
}

function thermostatTarget(control,direction) {
  if (!control.canTemp || ![-1,1].includes(direction)) return null;
  const value=Number(Math.min(control.max,Math.max(control.min,control.raw+direction*control.step)).toFixed(3));
  return Math.abs(value-control.raw)>1e-6?value:null;
}

// Fixed Home Assistant sidebar page; all four views share the same selection.
// The established weekly editor stays mounted while navigating, and a draft
// must be saved or discarded before a different view/device is opened.
class FritzboxThermostatSchedulePanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({mode:"open"});
    this._entity = "";
    this._view = "overview";
    this._controlRequests = new Map();
  }

  connectedCallback() {
    this._render();
    if (this._clockTimer == null) {
      this._clockTimer = setInterval(() => {
        if (!this._hass) return;
        const now = this._now();
        const key = now.day + ":" + now.minute;
        if (key !== this._clockKey) {
          this._clockKey = key;
          this._render();
        }
      }, 15000);
    }
  }

  disconnectedCallback() {
    clearInterval(this._clockTimer);
    this._clockTimer = null;
    for (const request of this._controlRequests?.values() || []) clearTimeout(request.timer);
    this._controlRequests?.clear();
    const card = this._card;
    if (card?._drag) {
      if (card._drag.kind === "draw") card._finishDraw(true);
      else if (card._drag.kind === "copy-day") card._finishCopyDay(true);
      else card._finishDrag(true);
    }
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  set narrow(value) {
    this._narrow = value;
    this._render();
  }

  _escape(value) { return FritzboxThermostatScheduleCard.prototype._escape(value); }
  _now() { return FritzboxThermostatScheduleCard.prototype._dashboardNow.call(this); }

  _availableSchedules() {
    const states = this._hass?.states || {};
    return Object.entries(states).filter(([id,state]) => {
      const attr = state?.attributes || {};
      return id.startsWith("sensor.") && !!attr.unit_uid && !attr.template_uid &&
        Array.isArray(attr.weekly_schedule) && Object.hasOwn(attr,"weekly_templates");
    }).map(([id,state]) => ({
      id,
      name: thermostatDisplayName(this._hass.states[state.attributes.official_entities?.climate]?.attributes?.friendly_name) || thermostatDisplayName(state.attributes.unit_name || state.attributes.friendly_name || state.state || id),
      available: !["unknown","unavailable"].includes(state.state)
    })).sort((a,b) => a.name.localeCompare(b.name,"de") || a.id.localeCompare(b.id));
  }

  _room(item, now=this._now()) {
    const attrs=officialAttributes(this._hass,this._hass.states[item.id]?.attributes || {});
    const live=attrs.connected===true;
    const plan=item.available ? dashboardPlan(attrs.weekly_schedule,attrs.timer_mode,now) : dashboardPlan(null,null,now);
    return {...item,name:thermostatDisplayName(attrs.official_name)||item.name,attrs,live,plan,status:dashboardStatus(attrs,item.available,plan)};
  }

  _guardNavigation() {
    if (this._card?._busy || this._card?._hasUnsavedChanges?.() || this._card?._drag) {
      this._message.textContent = "Bitte die aktuelle Bearbeitung erst speichern oder abbrechen.";
      if (this._select) this._select.value = this._entity;
      return false;
    }
    return true;
  }

  _selectEntity(entity) {
    if (entity === this._entity) return true;
    if (!this._guardNavigation()) return false;
    const option = this._availableSchedules().find(item => item.id === entity && item.available);
    if (!option) { if (this._select) this._select.value = this._entity; return false; }
    this._entity = entity;
    this._message.textContent = "";
    this._render();
    return true;
  }

  _setView(view) {
    if (!["overview","week","profiles","stats"].includes(view) || view===this._view) return;
    if (!this._guardNavigation()) return;
    if (this._view==="week" && this._card?._activeTemplate && this._card._stateForWeek()) {
      this._card._handleAction({dataset:{action:"cancel"}});
    }
    this._view=view;
    this._message.textContent="";
    this._render();
  }

  _openWeek(entity, templateUid=null, showTemperatures=false) {
    if (!this._guardNavigation()) return;
    if (!this._selectEntity(entity)) return;
    this._view="week";
    this._message.textContent="";
    this._render();
    if (templateUid!==null) {
      if (!this._card?.openTemplate?.(templateUid)) this._message.textContent="Die Vorlage ist nicht mehr verfügbar.";
    } else if (this._card?._activeTemplate) {
      this._card._handleAction({dataset:{action:"cancel"}});
    }
    if (showTemperatures) {
      this._card._detailsOpen.add("temperature");
      const details=this._card.shadowRoot.querySelector('[data-extra="temperature"]');
      if (details) { details.open=true; details.scrollIntoView({block:"nearest"}); }
    }
  }

  _nextChange(room) {
    const {attrs,plan,live}=room;
    if (!live) return {time:"–",detail:"Keine aktuellen Daten"};
    // FRITZ!Box's own future change timestamp takes precedence over a plan
    // calculation, since special modes or manual changes can alter it.
    const stamp=dashboardNumber(attrs.next_change_time);
    if (stamp!==null && stamp*1000>Date.now() && stamp*1000<8.64e15) {
      let formatted;
      try {
        formatted=new Intl.DateTimeFormat("de-DE",{weekday:"short",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",timeZone:this._hass.config?.time_zone}).format(new Date(stamp*1000));
      } catch {
        formatted=new Intl.DateTimeFormat("de-DE",{weekday:"short",hour:"2-digit",minute:"2-digit"}).format(new Date(stamp*1000));
      }
      return {time:formatted,detail:"FRITZ!SmartHome"+(dashboardNumber(attrs.next_change_temperature)!==null?" · "+dashboardTemp(attrs.next_change_temperature):"")};
    }
    const next=plan.next;
    if (!next) return {time:plan.mode==="weekly"?"Keine Umschaltung":"–",detail:plan.mode==="disabled"?"Wochenplan deaktiviert":"Laut Wochenplan"};
    const day=Math.floor(next.time/DAY_MINUTES), minute=next.time%DAY_MINUTES;
    const time=String(Math.floor(minute/60)).padStart(2,"0")+":"+String(minute%60).padStart(2,"0");
    return {time:DAY_NAMES[day].slice(0,2)+" "+time,detail:"Laut Wochenplan · "+(next.preset==="comfort"?"Komfort":"Absenkung")};
  }

  _miniTrack(intervals, now=null) {
    const bars=intervals.map(p=>'<i style="left:'+p.start/DAY_MINUTES*100+'%;width:'+(p.end-p.start)/DAY_MINUTES*100+'%"></i>').join("");
    return '<div class="mini-track" aria-hidden="true">'+bars+(now===null?"":'<b style="left:'+now/DAY_MINUTES*100+'%"></b>')+'</div>';
  }

  _controlFeedback(control) {
    const request=this._controlRequests?.get(control.id);
    if (!request) return null;
    if (request.pending && request.accepted) {
      const confirmed=request.mode ? control.mode===request.mode :
        control.raw!==null && Math.abs(control.raw-request.temperature)<Math.max(0.01,control.step/2);
      if (confirmed) {
        clearTimeout(request.timer);
        this._controlRequests.delete(control.id);
        return null;
      }
    }
    return request;
  }

  _roomControls(room) {
    const e=value=>this._escape(value);
    const control=thermostatControl(this._hass,room.id);
    const feedback=this._controlFeedback(control);
    const busy=feedback?.pending===true;
    const power=control.mode==="heat"?"Ausschalten":control.mode==="off"?"Einschalten":"Ein / Aus";
    const button=(action,label,icon,disabled,extra="")=>'<button type="button" class="'+extra+'" data-control="'+action+'" data-room="'+e(room.id)+'" aria-label="'+e(room.name+": "+label)+'" title="'+e(label)+'"'+(disabled||busy?' disabled':'')+'><ha-icon icon="mdi:'+icon+'"></ha-icon>'+(action==="power"?e(power):"")+'</button>';
    return '<div class="room-controls" aria-label="'+e(room.name+": Direktsteuerung")+'">'+
      button("power",power,"power",!control.canPower,"power-button"+(control.mode==="heat"?" heating":""))+
      '<div class="temp-controls">'+button("down","Solltemperatur senken","minus",thermostatTarget(control,-1)===null)+
      button("up","Solltemperatur erhöhen","plus",thermostatTarget(control,1)===null)+'</div></div>'+
      (feedback?'<p class="control-feedback'+(feedback.pending?' pending':'')+'" role="status">'+e(feedback.text)+'</p>':
        control.locked?'<p class="control-feedback">Im Sommer- oder Urlaubsmodus gesperrt.</p>':"");
  }

  async _handleRoomControl(scheduleId,action) {
    // Re-check the current mapping and state, never trust a button's data alone.
    if (!this._availableSchedules().some(room=>room.id===scheduleId)) return;
    const control=thermostatControl(this._hass,scheduleId);
    this._controlRequests ||= new Map();
    if (!control.id || this._controlFeedback(control)?.pending) return;
    let service,data,expected;
    if (action==="power" && control.canPower) {
      const mode=control.mode==="heat"?"off":"heat";
      service="set_hvac_mode";data={entity_id:control.id,hvac_mode:mode};expected={mode};
    } else if (action==="down" || action==="up") {
      const temperature=thermostatTarget(control,action==="up"?1:-1);
      if (temperature===null) return;
      service="set_temperature";data={entity_id:control.id,temperature};expected={temperature};
    } else return;
    const previous=this._controlRequests.get(control.id);
    if (previous?.timer!=null) clearTimeout(previous.timer);
    const request={...expected,pending:true,accepted:false,text:"Wird übertragen …"};
    this._controlRequests.set(control.id,request);
    this._render();
    try {
      await this._hass.callService("climate",service,data);
      if (this._controlRequests.get(control.id)!==request) return;
      request.accepted=true;
      request.text="Warte auf Bestätigung …";
      // Service acceptance is not a confirmed thermostat state.
      request.timer=setTimeout(()=>{
        if (this._controlRequests.get(control.id)!==request) return;
        request.pending=false;
        request.text="Noch nicht bestätigt. Bitte Status prüfen.";
        this._render();
      },20000);
      this._controlFeedback(thermostatControl(this._hass,scheduleId));
    } catch (error) {
      if (this._controlRequests.get(control.id)!==request) return;
      request.pending=false;
      request.text="Steuerung fehlgeschlagen: "+(error?.message || String(error));
    }
    this._render();
  }

  _overview(rooms) {
    const e=value=>this._escape(value), now=this._now();
    const available=rooms.filter(room=>room.live).length;
    const batteries=rooms.filter(room=>room.live && (room.attrs.battery_low===true || (dashboardNumber(room.attrs.battery_percent)!==null && room.attrs.battery_percent<=20))).length;
    const comfort=rooms.filter(room=>room.live && room.plan.active==="comfort").length;
    const cards=rooms.map(room=>{
      const a=room.attrs, status=room.status, current=room.live?dashboardNumber(a.current_temperature):null, target=room.live?dashboardNumber(a.set_point_temperature):null;
      const battery=room.live?dashboardNumber(a.battery_percent):null, low=room.live&&(a.battery_low===true||(battery!==null&&battery<=20));
      const next=this._nextChange(room);
      const batteryText=a.is_group?"Gruppe":battery===null?(low?"Niedrig":"–"):battery.toLocaleString("de-DE")+" %";
      const times=room.plan.days?.[now.day]?.intervals;
      return '<article class="room-card'+(!room.live?' offline':'')+'"><div class="room-top"><span class="room-icon"><ha-icon icon="mdi:'+(a.is_group?'radiator':'home-thermometer-outline')+'"></ha-icon></span><div class="room-title"><h3>'+e(room.name)+'</h3>'+(a.device_model?'<p>'+e(a.device_model)+'</p>':'')+'</div><span class="connection'+(room.live?' online':'')+'" title="'+(room.live?"Daten verfügbar":"Nicht verfügbar")+'"></span></div>'+
        '<div class="reading-grid"><div><span class="small-label">Isttemperatur</span><strong class="reading">'+e(dashboardTemp(current))+'</strong></div><div><span class="small-label">Solltemperatur</span><strong class="target">'+e(dashboardTemp(target))+'</strong></div></div>'+
        '<div class="room-status '+status.tone+'"><ha-icon icon="mdi:'+status.icon+'"></ha-icon>'+e(status.text)+'</div>'+
        (a.official_hvac_mode==="off"?'<p class="comparison">Heizung ausgeschaltet</p>':current!==null&&target!==null?'<p class="comparison">'+(current<target?'Isttemperatur unter Soll':current>target?'Isttemperatur über Soll':'Solltemperatur erreicht')+'</p>':'<p class="comparison">Keine vollständigen Temperaturdaten</p>')+
        this._roomControls(room)+
        '<div class="room-metrics"><div><span class="small-label"><ha-icon icon="mdi:battery-outline"></ha-icon> Batterie</span><strong class="'+(low?'warning':'')+'">'+e(batteryText)+'</strong></div><div><span class="small-label"><ha-icon icon="mdi:calendar-clock"></ha-icon> Nächster Wechsel</span><strong>'+e(next.time)+'</strong><span class="small-label">'+e(next.detail)+'</span></div></div>'+
        '<div class="today-plan"><div><span class="small-label">Heute · geplanter Komfort</span><span class="small-label">'+(times?dashboardHours(room.plan.days[now.day].minutes):"–")+'</span></div>'+(times?this._miniTrack(times,now.minute):'<p class="comparison">Kein aktiver Wochenplan</p>')+'</div>'+
        '<button class="room-action" data-open-week="'+e(room.id)+'"'+(!room.available?' disabled':'')+'>Wochenprogramm <ha-icon icon="mdi:arrow-right"></ha-icon></button></article>';
    }).join("");
    return '<div class="view-heading"><div><h1>Raumübersicht</h1><p>Temperaturen und Wochenprogramme deiner FRITZ!Box-Thermostate.</p></div></div>'+
      '<div class="overview-kpis">'+[[rooms.length,"Thermostate","radiator"],[available,"Verfügbar","check-circle-outline"],[comfort,"Komfort laut Plan","white-balance-sunny"],[batteries,"Batteriewarnungen","battery-alert-variant-outline"]].map(([value,label,icon])=>'<div class="kpi"><span class="kpi-icon"><ha-icon icon="mdi:'+icon+'"></ha-icon></span><div><strong>'+value+'</strong><span>'+label+'</span></div></div>').join("")+'</div>'+
      '<div class="room-grid">'+cards+'</div><p class="view-note">Ist-/Sollwerte, Batterie und Modi stammen aus FRITZ!SmartHome. Nicht zugeordnete oder deaktivierte Entitäten liefern keine Werte. Der Planstatus und der Temperaturvergleich zeigen keine gemessene Ventilstellung oder Heizleistung.</p>';
  }

  _profiles(rooms) {
    const e=value=>this._escape(value), groups=new Map();
    for (const room of rooms) {
      if (!room.available) continue;
      for (const template of room.attrs.weekly_templates || []) {
        if (!template?.uid || !Array.isArray(template.weekly_schedule)) continue;
        const key=String(template.uid);
        if (!groups.has(key)) groups.set(key,{template,rooms:[]});
        groups.get(key).rooms.push(room);
      }
    }
    const cards=[...groups.values()].sort((a,b)=>String(a.template.name||"").localeCompare(String(b.template.name||""),"de")).map(({template,rooms:members})=>{
      const plan=dashboardPlan(template.weekly_schedule,template.timer_mode,this._now());
      return '<article class="profile-card"><div class="room-top"><span class="room-icon"><ha-icon icon="mdi:calendar-multiple"></ha-icon></span><div class="room-title"><h3>'+e(template.name||"Zeitplanvorlage")+'</h3><p>'+e(members.map(r=>r.name).join(", "))+'</p></div></div>'+
        '<p class="profile-meta">'+(plan.days?dashboardDuration(plan.days.reduce((sum,d)=>sum+d.minutes,0))+' Komfort / Woche':plan.mode==="disabled"?"Wochen-Timer deaktiviert":"Zeitplan nicht auswertbar")+'</p>'+
        (plan.days?'<div class="profile-days">'+plan.days.map((day,index)=>'<div><span>'+DAY_NAMES[index].slice(0,2)+'</span>'+this._miniTrack(day.intervals)+'</div>').join("")+'</div>':'')+
        '<button class="room-action" data-open-week="'+e(members[0].id)+'" data-template="'+e(template.uid)+'">Vorlage bearbeiten <ha-icon icon="mdi:arrow-right"></ha-icon></button></article>';
    }).join("");
    const presets=rooms.map(room=>'<div class="preset-row"><span>'+e(room.name)+'</span><strong>'+e(dashboardTemp(room.available?room.attrs.comfort_temperature:null))+'</strong><strong>'+e(dashboardTemp(room.available?room.attrs.reduced_temperature:null))+'</strong><button data-open-week="'+e(room.id)+'" data-show-temperatures="true"'+(!room.available?' disabled':'')+'>Bearbeiten</button></div>').join("");
    return '<div class="view-heading"><div><h1>Heizprofile</h1><p>Vorhandene FRITZ!Box-Zeitplanvorlagen und Temperatur-Presets.</p></div></div>'+
      '<section class="view-card"><div class="section-top"><div><h2>Zeitplanvorlagen</h2><p>Bearbeitete Vorlagen werden gespeichert, aber nicht automatisch auf Thermostate angewendet.</p></div></div>'+
      (cards?'<div class="profile-grid">'+cards+'</div>':'<p class="empty-note">Keine zugeordneten FRITZ!Box-Zeitplanvorlagen gefunden.</p>')+'</section>'+
      '<section class="view-card"><div class="section-top"><div><h2>Komfort und Absenkung</h2><p>Gespeicherte Temperatur-Presets je Thermostat.</p></div></div><div class="preset-row preset-head"><span>Thermostat</span><span>Komfort</span><span>Absenkung</span><span></span></div>'+presets+'</section>';
  }

  _historyButton(room,kind,label) {
    const links=room.attrs.official_entities||{};
    const id=kind==="current_temperature"?(links.temperature||links.climate):links.climate;
    return id?'<button data-history="'+this._escape(id)+'"><ha-icon icon="mdi:chart-line"></ha-icon>'+label+'</button>':"";
  }

  _statistics(rooms) {
    const e=value=>this._escape(value);
    const cards=rooms.map(room=>{
      const days=room.plan.days,total=days?.reduce((sum,d)=>sum+d.minutes,0);
      return '<article class="stat-card"><div class="room-top"><div class="room-title"><h3>'+e(room.name)+'</h3><p>'+(days?"Gespeicherter Wochenplan":room.plan.mode==="disabled"?"Wochenplan deaktiviert":"Wochenplan nicht auswertbar")+'</p></div>'+
        (days?'<strong class="stat-total">'+dashboardHours(total)+'</strong>':'')+'</div>'+
        (days?'<div class="stat-chart" aria-label="Geplante Komfortzeit pro Wochentag">'+days.map((day,index)=>'<div class="stat-row"><span>'+DAY_NAMES[index].slice(0,2)+'</span><div class="stat-track"><i style="width:'+day.minutes/DAY_MINUTES*100+'%"></i></div><span>'+dashboardHours(day.minutes)+'</span></div>').join("")+'</div><div class="stat-footer"><span>Komfort <strong>'+Math.round(total/WEEK_MINUTES*100)+' %</strong></span><span>Absenkung <strong>'+dashboardHours(WEEK_MINUTES-total)+'</strong></span></div>':'')+
        '<div class="history-actions">'+this._historyButton(room,"current_temperature","Ist-Verlauf")+this._historyButton(room,"set_point_temperature","Soll-Verlauf")+'</div></article>';
    }).join("");
    return '<div class="view-heading"><div><h1>Statistik</h1><p>Geplante Komfort- und Absenkzeiten pro Woche.</p></div></div><div class="profile-grid">'+cards+'</div>'+
      '<p class="view-note">Planstatistik, keine gemessene Heizdauer oder Energie. Die Verlaufslinks öffnen die vorhandenen FRITZ!SmartHome-Entitäten in Home Assistant (Recorder erforderlich).</p>';
  }

  _renderContent(options) {
    if (this._view==="week" || !options.length) return;
    const rooms=options.map(item=>this._room(item));
    const markup=this._view==="overview"?this._overview(rooms):this._view==="profiles"?this._profiles(rooms):this._statistics(rooms);
    if (this._bodyMarkup!==markup) {
      this._body.innerHTML=markup;
      this._bodyMarkup=markup;
    }
  }

  _styles() {
    return `
      :host{display:block;width:100%;height:100%;overflow:auto;background:var(--primary-background-color,#f4f6f8);font:inherit}
      *{box-sizing:border-box}
      .page{min-height:100%;padding:clamp(12px,2.5vw,34px);background:#f4f6f8;color:#172a38;--line:#e1e8ec;--surface:#fff;--muted:#607482;--brand:#087f72;--soft:#e6f5ee;--track:#f1f5f6;--warning:#a86416;font-family:Inter,Roboto,"Segoe UI",sans-serif;font-size:14px}
      .page.dark{background:#101a21;color:#edf5f6;--line:#354953;--surface:#18252e;--muted:#a3b8c2;--brand:#65d9bf;--soft:#163c34;--track:#25353e;--warning:#ffca81;color-scheme:dark}
      .shell{max-width:1800px;margin:auto}
      header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px;flex-wrap:wrap}
      .brand{display:flex;align-items:center;gap:11px;font-weight:750;font-size:clamp(16px,1.8vw,22px);letter-spacing:-.3px}
      button,select{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:11px;min-height:42px}
      button{cursor:pointer;padding:9px 13px;font-weight:650}button:hover:not(:disabled){background:var(--track)}button:disabled,select:disabled{opacity:.5;cursor:not-allowed}
      button ha-icon{--mdc-icon-size:19px;color:var(--brand)}
      .menu{display:grid;place-items:center;width:42px;min-height:42px;padding:0;flex:none}.menu ha-icon{--mdc-icon-size:25px}
      select{padding:10px 14px;width:min(300px,100%);min-width:0;font-weight:650;color:inherit;background:var(--surface);border-color:var(--line)}
      label{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:12px;flex-wrap:wrap;max-width:100%}.page.dark label select{color:#edf5f6}
      button:focus-visible,select:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
      #message{font-size:13px;color:var(--warning);margin:0 0 12px}
      #message:empty{display:none}
      #empty{padding:24px;background:var(--surface);border:1px solid var(--line);border-radius:20px;color:var(--muted)}
      .nav{display:flex;gap:7px;flex-wrap:wrap;margin:0 0 24px;padding-bottom:13px;border-bottom:1px solid var(--line)}
      .nav button{display:inline-flex;align-items:center;gap:7px;min-height:43px;padding:10px 16px}
      .nav button[aria-current="page"]{background:var(--soft);border-color:var(--brand);color:var(--brand);box-shadow:inset 0 0 0 1px var(--brand)}
      .view-heading{display:flex;align-items:flex-start;justify-content:space-between;margin:0 0 20px;gap:12px}
      h1,h2,h3,p{margin:0}h1{font-size:clamp(24px,3vw,32px);font-weight:770;letter-spacing:-.8px;line-height:1.15}h2{font-size:19px;letter-spacing:-.2px}h3{font-size:clamp(16px,1.5vw,19px);font-weight:730;overflow-wrap:anywhere}
      .view-heading p,.section-top p{color:var(--muted);line-height:1.5;margin-top:6px;font-size:14px}
      .overview-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;margin-bottom:20px}
      .kpi{display:flex;align-items:center;gap:13px;padding:17px;background:var(--surface);border:1px solid var(--line);border-radius:17px;min-width:0}
      .kpi-icon,.room-icon{display:grid;place-items:center;width:44px;height:44px;background:var(--soft);color:var(--brand);border-radius:13px;flex:none}
      .kpi-icon ha-icon,.room-icon ha-icon{--mdc-icon-size:24px}
      .kpi strong{display:block;font-size:25px;font-weight:770;line-height:1.1;font-variant-numeric:tabular-nums}.kpi span:not(.kpi-icon){display:block;font-size:12px;color:var(--muted);margin-top:5px}
      .room-grid,.profile-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px}
      .room-card,.profile-card,.stat-card,.view-card{display:flex;flex-direction:column;gap:18px;background:var(--surface);border:1px solid var(--line);border-radius:21px;padding:20px;min-width:0;box-shadow:0 2px 10px #163c4e08}
      .room-card.offline .room-icon{background:var(--track);color:var(--muted)}
      .room-top{display:flex;align-items:center;gap:11px;min-width:0}.room-title{min-width:0;flex:1}.room-title p{color:var(--muted);font-size:12px;margin-top:4px;overflow-wrap:anywhere}
      .connection{width:10px;height:10px;border-radius:50%;background:#a2aab0;flex:none}.connection.online{background:#159a62;box-shadow:0 0 0 4px var(--soft)}
      .reading-grid{display:grid;grid-template-columns:1.2fr 1fr;gap:10px;align-items:end;padding-top:4px}
      .reading-grid strong{display:block;white-space:nowrap;font-variant-numeric:tabular-nums;letter-spacing:-1px;margin-top:5px;line-height:1.15}
      .reading{font-size:clamp(25px,3vw,37px);color:var(--brand);font-weight:760}.target{font-size:clamp(21px,2.3vw,29px);font-weight:720}
      .small-label{display:block;color:var(--muted);font-size:12px;line-height:1.4}.small-label ha-icon{--mdc-icon-size:15px;vertical-align:middle}
      .room-status{align-self:flex-start;border-radius:9px;padding:6px 9px;display:inline-flex;align-items:center;gap:6px;color:var(--muted);background:var(--track);font-size:12px;font-weight:650}
      .room-status ha-icon{--mdc-icon-size:16px}.room-status.warm{color:var(--brand);background:var(--soft)}.room-status.off{color:var(--warning)}
      .comparison{color:var(--muted);font-size:12px;line-height:1.4;margin-top:-10px}
      .room-controls{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .room-controls button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:42px}
      .room-controls .power-button{flex:1;min-width:0;font-size:13px;white-space:nowrap}
      .room-controls .power-button.heating{color:var(--brand);background:var(--soft);border-color:var(--brand)}
      .temp-controls{display:flex;gap:6px;flex:none}.temp-controls button{width:42px;padding:0}
      .control-feedback{margin-top:-10px;color:var(--warning);font-size:12px;line-height:1.4;overflow-wrap:anywhere}
      .control-feedback.pending{color:var(--muted)}
      .room-metrics{display:grid;grid-template-columns:1fr 1.65fr;gap:13px;border-top:1px solid var(--line);padding-top:16px}.room-metrics strong{display:block;overflow-wrap:anywhere;margin:5px 0 2px;font-size:14px}
      .warning{color:var(--warning)}.today-plan{margin-top:auto}.today-plan>div:first-child{display:flex;justify-content:space-between;align-items:center;gap:5px;margin-bottom:7px}
      .today-plan .comparison{margin-top:0}
      .mini-track{position:relative;height:13px;background:repeating-linear-gradient(to right,transparent 0,transparent calc(25% - 1px),var(--line) calc(25% - 1px),var(--line) 25%),var(--track);border-radius:5px;border:1px solid var(--line);overflow:hidden}
      .mini-track i{position:absolute;inset-block:1px;background:#087f72;border-radius:3px}.mini-track b{position:absolute;inset-block:0;width:2px;background:#e87945}.page.dark .mini-track i{background:#269e8c}
      .room-action{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;color:var(--brand);background:var(--soft);border-color:transparent;margin-top:auto;text-align:left}
      .room-action:hover:not(:disabled){border-color:var(--brand);background:var(--soft)}
      .view-note{color:var(--muted);font-size:12px;line-height:1.5;margin-top:16px}
      .view-card{margin-bottom:15px;gap:15px}.section-top{display:flex;justify-content:space-between}.empty-note{color:var(--muted);padding:16px;background:var(--track);border-radius:10px}
      .profile-card{padding:16px;box-shadow:none}.profile-meta{color:var(--brand);font-size:14px;font-weight:650}
      .profile-days{display:grid;gap:7px}.profile-days>div{display:grid;grid-template-columns:23px 1fr;gap:7px;align-items:center}.profile-days span{font-size:11px;color:var(--muted)}
      .preset-row{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) auto;gap:8px;align-items:center;border-top:1px solid var(--line);padding-top:12px}.preset-row>span:first-child{overflow-wrap:anywhere}.preset-head{font-size:12px;color:var(--muted);border-top:0;padding:0}
      .stat-total{font-size:23px;color:var(--brand);white-space:nowrap}.stat-chart{display:grid;gap:10px}.stat-row{display:grid;grid-template-columns:25px minmax(0,1fr) 62px;gap:8px;align-items:center;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}.stat-row>span:last-child{text-align:right}
      .stat-track{height:13px;background:var(--track);border-radius:5px;overflow:hidden}.stat-track i{display:block;height:100%;background:#087f72;border-radius:5px}.page.dark .stat-track i{background:#269e8c}
      .stat-footer{display:flex;gap:10px;flex-wrap:wrap;color:var(--muted);font-size:12px}.stat-footer strong{color:var(--brand);margin-left:3px}.history-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:auto}.history-actions button{display:flex;align-items:center;gap:4px;font-size:12px}
      [hidden]{display:none!important}
      @media(min-width:1450px){.room-grid{grid-template-columns:repeat(auto-fit,minmax(360px,1fr))}}
      @media(max-width:850px){.overview-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.kpi{padding:13px}.nav{margin-bottom:18px}}
      @media(max-width:480px){header{margin-bottom:12px}.nav{display:grid;grid-template-columns:1fr 1fr;gap:5px}.nav button{font-size:12px;min-height:40px;padding:8px;justify-content:center}.nav button ha-icon{--mdc-icon-size:17px}.kpi-icon{width:34px;height:34px}.kpi-icon ha-icon{--mdc-icon-size:20px}.kpi{gap:7px;padding:10px}.kpi strong{font-size:22px}.kpi span:not(.kpi-icon){font-size:10px}.room-card,.view-card,.stat-card{padding:15px;border-radius:16px}.room-grid,.profile-grid{gap:10px}.preset-row{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr);font-size:12px}.preset-row button{grid-column:1/-1}.preset-head span:last-child{display:none}.preset-row strong{font-size:12px}.view-heading{margin-bottom:14px}.reading{font-size:31px}.target{font-size:24px}}
    `;
  }

  _render() {
    if (!this.shadowRoot || !this._hass) return;
    if (!this._select) {
      this.shadowRoot.innerHTML = '<style>'+this._styles()+'</style><main class="page"><div class="shell"><header><div class="brand"><button class="menu" aria-label="Home Assistant Menü öffnen" title="Home Assistant Menü öffnen"><ha-icon icon="mdi:menu"></ha-icon></button><span>FRITZ!Box Heizungszentrale</span></div><label>Thermostat<select aria-label="Thermostat auswählen"></select></label></header><nav class="nav" aria-label="Dashboard-Ansichten">'+
        [["overview","view-grid-outline","Übersicht"],["week","calendar-clock","Wochenprogramm"],["profiles","calendar-multiple","Heizprofile"],["stats","chart-bar","Statistik"]].map(([key,icon,label])=>'<button data-tab="'+key+'"><ha-icon icon="mdi:'+icon+'"></ha-icon>'+label+'</button>').join("")+
        '</nav><p id="message" role="status"></p><div id="empty" hidden>Keine FRITZ!Box-Heizplan-Entitäten gefunden. Prüfe, ob die Thermostat-Scheduler-Integration eingerichtet und verbunden ist.</div><div id="body"></div><div id="card" hidden></div></div></main>';
      this._page = this.shadowRoot.querySelector(".page");
      this._select = this.shadowRoot.querySelector("select");
      this._thermostatLabel = this._select.closest("label");
      this._thermostatLabel.slot = "thermostat";
      this._message = this.shadowRoot.querySelector("#message");
      this._empty = this.shadowRoot.querySelector("#empty");
      this._container = this.shadowRoot.querySelector("#card");
      this._body=this.shadowRoot.querySelector("#body");
      this._select.addEventListener("change", () => this._selectEntity(this._select.value));
      this._select.addEventListener("blur", () => this._render());
      this.shadowRoot.querySelector(".menu").addEventListener("click", () => {
        this.dispatchEvent(new Event("hass-toggle-menu",{bubbles:true,composed:true}));
      });
      this.shadowRoot.querySelectorAll("[data-tab]").forEach(button=>button.addEventListener("click",()=>this._setView(button.dataset.tab)));
      this._body.addEventListener("click",event=>{
        const button=event.target.closest?.("button");
        if (!button || button.disabled) return;
        if (button.dataset.control) void this._handleRoomControl(button.dataset.room,button.dataset.control);
        else if (button.dataset.openWeek) this._openWeek(button.dataset.openWeek,button.dataset.template??null,button.dataset.showTemperatures==="true");
        else if (button.dataset.history) this.dispatchEvent(new CustomEvent("hass-more-info",{detail:{entityId:button.dataset.history},bubbles:true,composed:true}));
      });
    }
    const dark = this._hass.themes?.darkMode ?? (typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    this._page.classList.toggle("dark", !!dark);
    const options = this._availableSchedules();
    if (!this._entity) this._entity = options.find(item => item.available)?.id || options[0]?.id || "";
    if (this._entity && !options.some(item => item.id === this._entity) && (this._card?._hasUnsavedChanges?.() || this._card?._busy || this._card?._drag)) {
      options.push({id:this._entity,name:this._entity,available:false});
    } else if (!options.some(item=>item.id===this._entity)) {
      this._entity=options.find(item=>item.available)?.id || options[0]?.id || "";
    }
    const signature = JSON.stringify(options);
    if (this._optionsSignature !== signature && !this._select.matches(":focus")) {
      this._select.replaceChildren();
      if (!this._entity) {
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Thermostat wählen …";
        this._select.append(placeholder);
      }
      for (const item of options) {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = item.name + (item.available?"":" (nicht verfügbar)");
        option.disabled = !item.available;
        this._select.append(option);
      }
      this._select.disabled = !options.some(item => item.available);
      this._optionsSignature = signature;
    }
    if (!this._select.matches(":focus") && this._select.value!==this._entity) this._select.value=this._entity;
    this.shadowRoot.querySelectorAll("[data-tab]").forEach(button=>{
      if (button.dataset.tab===this._view) button.setAttribute("aria-current","page");
      else button.removeAttribute("aria-current");
    });
    const week=this._view==="week";
    this._empty.hidden=!!options.length;
    this._container.hidden=!week||!this._entity;
    this._body.hidden=week||!options.length;
    this._thermostatLabel.hidden=!week;
    if (week && this._entity && (!this._card || this._cardEntity !== this._entity)) {
      const card = document.createElement("fritzbox-thermostat-control-week-card");
      card.setConfig({entity:this._entity,dashboard:true});
      card.append(this._thermostatLabel);
      this._container.replaceChildren(card);
      this._card = card;
      this._cardEntity = this._entity;
    }
    if (this._card && this._cardEntity===this._entity && week &&
        (!this._select.matches(":focus") || !this._card._hass)) this._card.hass = this._hass;
    this._renderContent(options);
  }
}

// Distinct tags keep a cached pre-0.15 fixed panel or Lovelace card from
// silently overriding this new dashboard. Existing Lovelace cards are untouched.
if (!customElements.get("fritzbox-thermostat-heating-week-card")) {
  customElements.define("fritzbox-thermostat-heating-week-card",class extends FritzboxFixedWeekCard {});
}
if (!customElements.get("fritzbox-thermostat-fixed-week-panel")) {
  customElements.define("fritzbox-thermostat-fixed-week-panel", FritzboxThermostatSchedulePanel);
}
if (!customElements.get("fritzbox-thermostat-heating-panel")) {
  customElements.define("fritzbox-thermostat-heating-panel",class extends FritzboxThermostatSchedulePanel {});
}

if (!customElements.get("fritzbox-thermostat-official-week-card")) {
  customElements.define("fritzbox-thermostat-official-week-card",class extends FritzboxFixedWeekCard {});
}
if (!customElements.get("fritzbox-thermostat-official-panel")) {
  customElements.define("fritzbox-thermostat-official-panel",class extends FritzboxThermostatSchedulePanel {});
}
if (!customElements.get("fritzbox-thermostat-mapped-panel")) {
  customElements.define("fritzbox-thermostat-mapped-panel",class extends FritzboxThermostatSchedulePanel {});
}
if (!customElements.get("fritzbox-thermostat-mapped-week-card")) {
  customElements.define("fritzbox-thermostat-mapped-week-card",class extends FritzboxFixedWeekCard {});
}

if (!customElements.get("fritzbox-thermostat-control-panel")) {
  customElements.define("fritzbox-thermostat-control-panel",class extends FritzboxThermostatSchedulePanel {});
}
if (!customElements.get("fritzbox-thermostat-control-week-card")) {
  customElements.define("fritzbox-thermostat-control-week-card",class extends FritzboxFixedWeekCard {});
}
