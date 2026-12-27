const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const sourcePath = path.join(
  __dirname,
  "..",
  "custom_components",
  "fritzbox_thermostat_scheduler",
  "frontend",
  "thermostat-schedule-card.js"
);
const source = fs.readFileSync(sourcePath, "utf8") +
  "\n;globalThis.__ScheduleCardForTests = FritzboxThermostatScheduleCard; globalThis.__SchedulePanelForTests = FritzboxThermostatSchedulePanel;";

const sandbox = {
  HTMLElement: class HTMLElement {},
  customElements: {
    get: () => undefined,
    define: () => undefined
  },
  window: { customCards: [] }
};
vm.runInNewContext(source, sandbox, { filename: sourcePath });
const ScheduleCard = sandbox.__ScheduleCardForTests;

function createCard(draft) {
  const card = Object.create(ScheduleCard.prototype);
  card._draft = draft;
  card._undoStack = [];
  card._redoStack = [];
  card._message = "";
  card._error = "";
  card._render = () => {};
  return card;
}

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

test("adjacent and overlapping comfort periods are merged", () => {
  const card = createCard([]);
  const result = card._mergeComfortPeriods([
    { start: 360, end: 480 },
    { start: 480, end: 600 },
    { start: 570, end: 660 },
    { start: 720, end: 780 }
  ]);
  assert.deepEqual(toPlain(result), [
    { start: 360, end: 660 },
    { start: 720, end: 780 }
  ]);
});

test("reduced periods remove only the selected part of comfort periods", () => {
  const card = createCard([]);
  const result = card._subtractReducedPeriod([
    { start: 360, end: 600 },
    { start: 720, end: 840 }
  ], 450, 780);
  assert.deepEqual(toPlain(result), [
    { start: 360, end: 450 },
    { start: 780, end: 840 }
  ]);
});

test("week validation accepts an empty seven-day plan", () => {
  const card = createCard([[], [], [], [], [], [], []]);
  assert.doesNotThrow(() => card._validateDraft());
});

test("week validation rejects overlapping or invalid periods", () => {
  const overlap = createCard([
    [{ start: 360, end: 480 }, { start: 450, end: 600 }],
    [], [], [], [], [], []
  ]);
  assert.throws(() => overlap._validateDraft(), /dürfen sich nicht überschneiden/);

  const invalidStep = createCard([
    [{ start: 361, end: 480 }],
    [], [], [], [], [], []
  ]);
  assert.throws(() => invalidStep._validateDraft(), /15-Minuten-Raster/);

  const tooManyDays = createCard([[], [], []]);
  assert.throws(() => tooManyDays._validateDraft(), /sieben Tage/);
});

test("weekly transition builder preserves separate days", () => {
  const draft = [
    [{ start: 480, end: 600 }],
    [{ start: 480, end: 600 }],
    [], [], [], [], []
  ];
  const card = createCard(draft);
  const entries = toPlain(card._buildEntries());
  assert.deepEqual(entries, [
    { time: 480, temperaturePreset: "comfort" },
    { time: 600, temperaturePreset: "reduced" },
    { time: 1920, temperaturePreset: "comfort" },
    { time: 2040, temperaturePreset: "reduced" }
  ]);
});

test("empty schedule resolves to disabled weekly timer", () => {
  const card = createCard([[], [], [], [], [], [], []]);
  assert.deepEqual(toPlain(card._buildEntries()), []);
});


test("full-week comfort remains a single comfort entry", () => {
  const card = createCard([
    [{ start: 0, end: 1440 }],
    [{ start: 0, end: 1440 }],
    [{ start: 0, end: 1440 }],
    [{ start: 0, end: 1440 }],
    [{ start: 0, end: 1440 }],
    [{ start: 0, end: 1440 }],
    [{ start: 0, end: 1440 }]
  ]);
  assert.deepEqual(toPlain(card._buildEntries()), [
    { time: 0, temperaturePreset: "comfort" }
  ]);
});

test("undo and redo restore complete weekly drafts", () => {
  const original = [
    [{ start: 360, end: 480 }],
    [], [], [], [], [], []
  ];
  const card = createCard(original);
  card._recordUndo();
  card._draft[0][0].end = 540;

  card._undo();
  assert.equal(card._draft[0][0].end, 480);

  card._redo();
  assert.equal(card._draft[0][0].end, 540);
});

test("template weekly schedule can be loaded into the weekly editor draft", () => {
  const card = createCard([]);
  const draft = card._makeDraft([
    { time: 480, preset: "comfort" },
    { time: 600, preset: "reduced" },
    { time: 1920, preset: "comfort" },
    { time: 2040, preset: "reduced" }
  ]);
  assert.deepEqual(toPlain(draft), [
    [{ start: 480, end: 600 }],
    [{ start: 480, end: 600 }],
    [], [], [], [], []
  ]);
});

test("schedule state parser ignores malformed entries and keeps valid presets", () => {
  const card = createCard([[], [], [], [], [], [], []]);
  const schedule = card._scheduleFromState({
    attributes: {
      weekly_schedule: [
        { time: 480, preset: "comfort" },
        { time: -5, preset: "reduced" },
        { time: 600, preset: "reduced" },
        { time: 700, preset: "unknown" }
      ]
    }
  });
  assert.deepEqual(toPlain(schedule), [
    { time: 480, preset: "comfort" },
    { time: 600, preset: "reduced" }
  ]);
});

test("copying another thermostat plan replaces the full draft and is undoable", () => {
  const target = [
    [{ start: 360, end: 420 }],
    [], [], [], [], [], []
  ];
  const card = createCard(target);
  card._config = { entity: "sensor.target_schedule" };
  card._hass = {
    states: {
      "sensor.source_schedule": {
        attributes: {
          friendly_name: "Wohnzimmer Heizplan",
          weekly_schedule: [
            { time: 480, preset: "comfort" },
            { time: 600, preset: "reduced" }
          ]
        }
      }
    }
  };
  card.shadowRoot = {
    querySelector: () => ({ value: "sensor.source_schedule" })
  };

  card._copyScheduleFromSelectedThermostat();
  assert.deepEqual(toPlain(card._draft), [
    [{ start: 480, end: 600 }],
    [], [], [], [], [], []
  ]);
  assert.match(card._message, /Wohnzimmer Heizplan/);

  card._undo();
  assert.deepEqual(toPlain(card._draft), target);
});


test("fixed FRITZ dashboard discovers real thermostat schedule sensors, not templates", () => {
  const panel = Object.create(sandbox.__SchedulePanelForTests.prototype);
  panel._hass = {states:{
    "sensor.wohnzimmer_heizplan":{state:"Wohnzimmer",attributes:{unit_uid:"A",weekly_schedule:[],weekly_templates:[]}},
    "sensor.schlafzimmer_heizplan":{state:"Schlafzimmer",attributes:{unit_uid:"B",weekly_schedule:[],weekly_templates:[]}},
    "sensor.vorlage":{state:"Vorlage",attributes:{template_uid:"C",weekly_schedule:[]}},
    "number.komfort":{state:"22",attributes:{unit_uid:"A",preset:"comfort"}},
    "sensor.unrelated":{state:"Unrelated",attributes:{unit_uid:"D",weekly_schedule:[]}},
    "sensor.bad":{state:"unavailable",attributes:{unit_uid:"E",weekly_schedule:[],weekly_templates:[]}}
  }};
  const results = toPlain(panel._availableSchedules());
  assert.deepEqual(results.map(item=>item.id),["sensor.schlafzimmer_heizplan","sensor.bad","sensor.wohnzimmer_heizplan"]);
  assert.equal(results.find(item=>item.id==="sensor.bad").available,false);
});

test("dashboard chart highlights current confirmed interval and labels drafts", () => {
  const card = createCard(null);
  card._config={entity:"sensor.thermostat",dashboard:true};
  card._hass={states:{"sensor.thermostat":{state:"Wohnzimmer",attributes:{
    weekly_schedule:[{time:480,preset:"comfort"},{time:600,preset:"reduced"}],
    comfort_temperature:22,reduced_temperature:18
  }}}};
  card._dashboardNow=()=>({day:0,minute:540});
  const confirmed=card._makeDraft(card._scheduleFromState(card._hass.states["sensor.thermostat"]));
  let markup=card._renderChart(confirmed);
  assert.match(markup,/Jetzt aktiv/);
  assert.match(markup,/class="bar active"/);
  assert.match(markup,/class="now-marker"/);
  assert.match(markup,/Komfort 22 °C/);
  card._editing=true;
  const draft=card._cloneDraft(confirmed);
  draft[0][0].end=630;
  markup=card._renderChart(draft);
  assert.match(markup,/class="bar draggable draft"/);
  assert.doesNotMatch(markup,/Jetzt aktiv/);
  assert.equal((markup.match(/data-day-row=/g)||[]).length,7);
});

test("dashboard keeps the existing 15-minute format and exposes 24:00", () => {
  const card=createCard([[{start:0,end:1440}],[],[],[],[],[],[]]);
  assert.doesNotThrow(()=>card._validateDraft());
  assert.equal(card._formatTime(1440,true),"24:00");
});
