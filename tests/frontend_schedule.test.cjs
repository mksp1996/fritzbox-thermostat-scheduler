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
  "\n;globalThis.__ScheduleCardForTests = FritzboxThermostatScheduleCard; globalThis.__SchedulePanelForTests = FritzboxThermostatSchedulePanel; globalThis.__FixedWeekForTests = FritzboxFixedWeekCard; globalThis.__dashboardPlan = dashboardPlan; globalThis.__dashboardStatus = dashboardStatus; globalThis.__officialAttributes=officialAttributes; globalThis.__thermostatControl=thermostatControl; globalThis.__thermostatTarget=thermostatTarget;";

const oldLovelaceCard = class OldLovelaceCard {};
const registered = new Map([["fritzbox-thermostat-schedule-card",oldLovelaceCard]]);
const sandbox = {
  HTMLElement: class HTMLElement {},
  customElements: {
    get: name => registered.get(name),
    define: (name,ctor) => registered.set(name,ctor)
  },
  window: { customCards: [] }, setTimeout, clearTimeout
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
    comfort_temperature:99,reduced_temperature:99,official_entities:{comfort:"sensor.official_comfort",reduced:"sensor.official_eco"}
  }}, "sensor.official_comfort":{state:"22",attributes:{}}, "sensor.official_eco":{state:"18",attributes:{}}}};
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


function fixedCard() {
  const FixedWeek=sandbox.__FixedWeekForTests;
  const card=Object.create(FixedWeek.prototype);
  card._config={entity:"sensor.thermostat",dashboard:true};
  card._hass={states:{"sensor.thermostat":{state:"Wohnzimmer",attributes:{
    unit_uid:"100",weekly_schedule:[{time:480,preset:"comfort"},{time:600,preset:"reduced"}],
    comfort_temperature:22,reduced_temperature:18,weekly_templates:[]
  }}},themes:{darkMode:false}};
  card._draft=null;card._baseline=null;card._baselineKey="";
  card._temperatureEdits={};card._detailsOpen=new Set();card._undoStack=[];card._redoStack=[];
  card._drawPreset="move";card._busy=false;
  card._dashboardNow=()=>({day:0,minute:540});
  card.shadowRoot={markup:"",querySelectorAll:()=>[],querySelector:()=>null,set innerHTML(value){this.markup=value}};
  return card;
}

test("fixed card and panel have independent tags even if old Lovelace card owns its tag",()=>{
  assert.equal(registered.get("fritzbox-thermostat-schedule-card"),oldLovelaceCard);
  assert.equal(registered.get("fritzbox-thermostat-fixed-week-card"),sandbox.__FixedWeekForTests);
  assert.equal(registered.get("fritzbox-thermostat-fixed-week-panel"),sandbox.__SchedulePanelForTests);
  assert.match(source,/document\.createElement\("fritzbox-thermostat-control-week-card"\)/);
  assert.ok(registered.get("fritzbox-thermostat-heating-panel").prototype instanceof sandbox.__SchedulePanelForTests);
  assert.ok(registered.get("fritzbox-thermostat-heating-week-card").prototype instanceof sandbox.__FixedWeekForTests);
});

test("fixed dashboard renders the editing toolbar and disabled save immediately in its own teal design",()=>{
  const card=fixedCard();
  card._render();
  const markup=card.shadowRoot.markup;
  assert.match(markup,/<h2>Wochenprogramm<\/h2>/);
  assert.match(markup,/data-action="preset-move" aria-pressed="true"/);
  assert.match(markup,/data-action="preset-comfort"/);
  assert.match(markup,/data-action="preset-reduced"/);
  assert.match(markup,/data-action="save" disabled>Alle Änderungen speichern/);
  assert.match(markup,/0 Tage geändert/);
  assert.match(markup,/Jetzt aktiv/);
  assert.match(markup,/class="bar draggable active"/);
  assert.match(markup,/<slot name="thermostat">/);
  assert.doesNotMatch(markup,/Zeiten bearbeiten<\/button>/);
  assert.equal((markup.match(/data-day-row=/g)||[]).length,7);
  card._hass.themes.darkMode=true;card._render();
  assert.match(card.shadowRoot.markup,/<div class="dashboard dark">/);
});

test("fixed dashboard preserves dirty draft through live updates and writes only on explicit save",async()=>{
  const card=fixedCard();card._render();
  const calls=[];
  card._hass.callService=async(domain,service,data)=>{
    calls.push({domain,service,data:toPlain(data)});
    card._hass.states["sensor.thermostat"].attributes.weekly_schedule=data.entries.map(e=>({time:e.time,preset:e.temperaturePreset}));
  };
  card._recordUndo();card._draft[0][0].end=630;
  card._render();
  assert.equal(calls.length,0);
  assert.deepEqual(toPlain(card._daysChanged()),[0]);
  assert.match(card.shadowRoot.markup,/1 Tag geändert/);
  assert.match(card.shadowRoot.markup,/data-action="save">Alle Änderungen speichern/);
  assert.match(card.shadowRoot.markup,/class="bar draggable draft"/);
  card._hass.states["sensor.unrelated"]={state:"on"};card._render();
  assert.equal(card._draft[0][0].end,630);
  await card._handleAction({dataset:{action:"save"}});
  assert.equal(calls.length,1);
  assert.equal(calls[0].service,"set_weekly_schedule");
  assert.equal(calls[0].data.unit_uid,"100");
  assert.deepEqual(calls[0].data.entries,[{time:480,temperaturePreset:"comfort"},{time:630,temperaturePreset:"reduced"}]);
  assert.deepEqual(toPlain(card._daysChanged()),[]);
  assert.match(card.shadowRoot.markup,/data-action="save" disabled/);
});

test("external schedule changes are not silently overwritten by an existing draft",async()=>{
  const card=fixedCard();card._render();
  card._draft[0][0].end=630;
  card._hass.states["sensor.thermostat"].attributes.weekly_schedule=[{time:480,preset:"comfort"},{time:660,preset:"reduced"}];
  card._hass.callService=()=>{throw new Error("Must not write")};
  await card._handleAction({dataset:{action:"save"}});
  assert.match(card._error,/zwischenzeitlich geändert/);
  assert.equal(card._draft[0][0].end,630);
  await card._handleAction({dataset:{action:"cancel"}});
  assert.equal(card._draft[0][0].end,660);
  assert.equal(card._hasUnsavedChanges(),false);
});

test("dashboard plan handles the Sunday-to-Monday boundary and the next switch",()=>{
  const plan=sandbox.__dashboardPlan([{time:6*1440+1320,preset:"comfort"},{time:360,preset:"reduced"}],"weekly",{day:0,minute:180});
  assert.equal(plan.active,"comfort");
  assert.equal(plan.next.time,360);
  assert.equal(plan.days[0].minutes,360);
  assert.equal(plan.days[6].minutes,120);
  assert.equal(plan.days.reduce((sum,d)=>sum+d.minutes,0),480);
});
test("constant comfort and disabled, invalid or unknown plans are distinguished",()=>{
  const all=sandbox.__dashboardPlan([{time:0,preset:"comfort"}],"weekly",{day:4,minute:0});
  assert.equal(all.days.reduce((sum,d)=>sum+d.minutes,0),10080);
  assert.equal(all.next,null);
  assert.equal(sandbox.__dashboardPlan([],"disabled",{day:0,minute:0}).mode,"disabled");
  assert.equal(sandbox.__dashboardPlan([],"weekly",{day:0,minute:0}).mode,"unknown");
  assert.equal(sandbox.__dashboardPlan([{time:0,preset:"wrong"}],"weekly",{day:0,minute:0}).days,null);
});
test("actual modes and connectivity take precedence over a planned comfort window",()=>{
  const plan={active:"comfort",mode:"weekly"};
  assert.equal(sandbox.__dashboardStatus({official_mapped:true,connected:false},true,plan).text,"Nicht verbunden");
  assert.equal(sandbox.__dashboardStatus({official_mapped:true,window_open_active:true},true,plan).text,"Fenster-offen-Modus");
  assert.equal(sandbox.__dashboardStatus({official_mapped:true},true,plan).text,"Komfort laut Plan");
  assert.equal(sandbox.__dashboardStatus({official_mapped:true},false,plan).text,"Nicht verfügbar");
});
test("navigation safeguards block switching when a draft or a write is in progress",()=>{
  const panel=Object.create(sandbox.__SchedulePanelForTests.prototype);
  panel._view="week";panel._message={};panel._entity="sensor.room";panel._select={};
  panel._card={_hasUnsavedChanges:()=>true};
  panel._render=()=>{throw new Error("Must not navigate")};
  panel._setView("overview");
  assert.equal(panel._view,"week");
  assert.match(panel._message.textContent,/speichern oder abbrechen/);
  panel._card={_busy:true};
  assert.equal(panel._guardNavigation(),false);
});
test("overview suppresses unavailable temperatures, avoids template double count, escapes names",()=>{
  const panel=Object.create(sandbox.__SchedulePanelForTests.prototype);
  panel._now=()=>({day:0,minute:540});
  const template={uid:"a",name:"Winter <script>",weekly_schedule:[{time:0,preset:"comfort"}],timer_mode:"weekly"};
  const attrs={unit_uid:"a",unit_name:"Room <script>",timer_mode:"weekly",weekly_schedule:[{time:480,preset:"comfort"},{time:600,preset:"reduced"}],weekly_templates:[template],current_temperature:99,set_point_temperature:99,battery_percent:99,official_entities:{climate:"climate.a",battery:"sensor.a_battery"}};
  panel._hass={states:{"sensor.a":{attributes:attrs,state:"Room"},"sensor.b":{attributes:{...attrs,unit_uid:"b",unit_name:"Other",official_entities:{climate:"climate.b"}},state:"Other"},"climate.a":{state:"heat",attributes:{current_temperature:20,temperature:22}},"climate.b":{state:"unavailable",attributes:{}}, "sensor.a_battery":{state:"15",attributes:{}}}};
  const rooms=panel._availableSchedules().map(r=>panel._room(r));
  const html=panel._overview(rooms);
  assert.match(html,/Room &lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  assert.equal((html.match(/20,0 °C/g)||[]).length,1);
  assert.match(html,/15 %/);
  assert.equal((panel._profiles(rooms).match(/data-template="a"/g)||[]).length,1);
  assert.match(panel._statistics(rooms),/Planstatistik, keine gemessene Heizdauer/);
});
test("template updates are not overwritten after an external edit",async()=>{
  const card=fixedCard();
  const original=[{time:480,preset:"comfort"},{time:600,preset:"reduced"}];
  card._activeTemplate={uid:"winter",name:"Winter",timer_mode:"weekly"};
  card._templateNameDraft="Winter";
  card._draft=card._makeDraft(original);
  card._hass.states["sensor.thermostat"].attributes.weekly_templates=[{uid:"winter",name:"Winter",timer_mode:"weekly",weekly_schedule:original}];
  card._render();
  card._draft[0][0].end=630;
  card._hass.states["sensor.thermostat"].attributes.weekly_templates[0].name="Sommer";
  card._hass.callService=()=>{throw new Error("Must not write")};
  await card._handleAction({dataset:{action:"save"}});
  assert.match(card._error,/zwischenzeitlich geändert/);
  assert.equal(card._draft[0][0].end,630);
});

test("only mapped official entity states supply live values and temperatures",()=>{
  const attrs={current_temperature:99,battery_percent:99,comfort_temperature:99,official_entities:{climate:"climate.real",battery:"sensor.b",comfort:"sensor.c",reduced:"sensor.disabled",next_time:"sensor.next"}};
  const states={"climate.real":{state:"heat",attributes:{current_temperature:0,temperature:21,preset_mode:"comfort"}},
    "sensor.b":{state:"0",attributes:{}},"sensor.c":{state:"22.5",attributes:{}},
    "sensor.next":{state:"2030-01-01T10:00:00+00:00",attributes:{}}};
  const value=sandbox.__officialAttributes({states},attrs);
  assert.equal(value.current_temperature,0);assert.equal(value.battery_percent,0);
  assert.equal(value.comfort_temperature,22.5);assert.equal(value.reduced_temperature,null);
  assert.equal(value.next_change_time,1893492000);
  assert.equal(sandbox.__officialAttributes({states},{current_temperature:99}).current_temperature,null);
});

test("dashboard removes only a trailing Heizplan suffix and prefers official names",()=>{
  const panel=Object.create(sandbox.__SchedulePanelForTests.prototype);
  panel._hass={states:{
    "sensor.living":{state:"Heizung 1 Wohnzimmer Heizplan",attributes:{unit_name:"Heizung 1 Wohnzimmer Heizplan",unit_uid:"A",weekly_schedule:[],weekly_templates:[],official_entities:{climate:"climate.living"}}},
    "sensor.bath":{state:"Heizung Bad Heizplan",attributes:{unit_name:"Heizung Bad Heizplan",unit_uid:"B",weekly_schedule:[],weekly_templates:[]}},
    "climate.living":{state:"heat",attributes:{friendly_name:"Heizung 1 Wohnzimmer",current_temperature:20,temperature:21}}
  }};
  const results=panel._availableSchedules();
  assert.equal(results.find(r=>r.id==="sensor.living").name,"Heizung 1 Wohnzimmer");
  assert.equal(results.find(r=>r.id==="sensor.bath").name,"Heizung Bad");
  const room=panel._room(results.find(r=>r.id==="sensor.living"),{day:0,minute:500});
  assert.equal(room.live,true);assert.equal(room.attrs.current_temperature,20);
});

function controllablePanel(mode="heat", extra={}) {
  const panel=Object.create(sandbox.__SchedulePanelForTests.prototype);
  const writes=[];
  panel._controlRequests=new Map();
  panel._render=()=>{};
  panel._hass={states:{
    "sensor.heizplan":{state:"Heizung",attributes:{unit_uid:"A",unit_name:"Heizung",weekly_schedule:[],weekly_templates:[],official_entities:{climate:"climate.official"}}},
    "climate.official":{state:mode,attributes:{hvac_modes:["heat","off"],supported_features:1,temperature:21,min_temp:8,max_temp:28,target_temp_step:0.5,...extra}}
  },callService:async(...args)=>{writes.push(args);}};
  return {panel,writes,climate:panel._hass.states["climate.official"]};
}

test("power switch calls official climate and waits for confirmed HA state",async()=>{
  const {panel,writes,climate}=controllablePanel();
  await panel._handleRoomControl("sensor.heizplan","power");
  assert.deepEqual(toPlain(writes),[["climate","set_hvac_mode",{entity_id:"climate.official",hvac_mode:"off"}]]);
  assert.equal(panel._controlRequests.get("climate.official").pending,true);
  await panel._handleRoomControl("sensor.heizplan","power");
  assert.equal(writes.length,1);
  climate.state="off";
  assert.equal(panel._controlFeedback(sandbox.__thermostatControl(panel._hass,"sensor.heizplan")),null);
  await panel._handleRoomControl("sensor.heizplan","power");
  assert.deepEqual(toPlain(writes[1]),["climate","set_hvac_mode",{entity_id:"climate.official",hvac_mode:"heat"}]);
  climate.state="heat";
  panel._controlFeedback(sandbox.__thermostatControl(panel._hass,"sensor.heizplan"));
  assert.equal(panel._controlRequests.size,0);
});

test("target buttons respect HA native step and limits, never modify presets or turn on",async()=>{
  const {panel,writes,climate}=controllablePanel("heat",{temperature:27.5});
  await panel._handleRoomControl("sensor.heizplan","up");
  assert.deepEqual(toPlain(writes),[["climate","set_temperature",{entity_id:"climate.official",temperature:28}]]);
  climate.attributes.temperature=28;
  panel._controlFeedback(sandbox.__thermostatControl(panel._hass,"sensor.heizplan"));
  await panel._handleRoomControl("sensor.heizplan","up");
  assert.equal(writes.length,1);
  climate.state="off";
  await panel._handleRoomControl("sensor.heizplan","down");
  assert.equal(writes.length,1);
  climate.state="heat";
  Object.assign(climate.attributes,{temperature:68,min_temp:46,max_temp:82,target_temp_step:1,temperature_unit:"°F"});
  await panel._handleRoomControl("sensor.heizplan","down");
  assert.deepEqual(toPlain(writes[1]),["climate","set_temperature",{entity_id:"climate.official",temperature:67}]);
  climate.attributes.temperature=67;
  panel._controlFeedback(sandbox.__thermostatControl(panel._hass,"sensor.heizplan"));
});

test("unmapped, unavailable and special-mode thermostats cannot be controlled",async()=>{
  const {panel,writes,climate}=controllablePanel("heat",{preset_mode:"holiday"});
  for(const action of ["power","up","down"]) await panel._handleRoomControl("sensor.heizplan",action);
  climate.attributes.preset_mode="summer";
  await panel._handleRoomControl("sensor.heizplan","power");
  climate.attributes.preset_mode="comfort";climate.state="unavailable";
  await panel._handleRoomControl("sensor.heizplan","power");
  climate.state="heat";
  panel._hass.states["sensor.heizplan"].attributes.official_entities={};
  await panel._handleRoomControl("sensor.heizplan","power");
  assert.equal(writes.length,0);
});

test("failed climate writes leave actual state intact and show retryable error",async()=>{
  const {panel,climate}=controllablePanel();
  panel._hass.callService=async()=>{throw new Error("Gerät gesperrt");};
  await panel._handleRoomControl("sensor.heizplan","power");
  assert.equal(climate.state,"heat");
  const feedback=panel._controlRequests.get("climate.official");
  assert.equal(feedback.pending,false);
  assert.match(feedback.text,/Gerät gesperrt/);
  assert.match(panel._roomControls({id:"sensor.heizplan",name:"Heizung"}),/Gerät gesperrt/);
});

test("unsupported climate modes or temperature capabilities disable the relevant controls",()=>{
  const {panel,climate}=controllablePanel();
  climate.attributes.hvac_modes=["heat"];
  climate.attributes.supported_features=0;
  let c=sandbox.__thermostatControl(panel._hass,"sensor.heizplan");
  assert.equal(c.canPower,false);assert.equal(c.canTemp,false);
  climate.attributes.hvac_modes=["heat","off"];
  climate.attributes.supported_features=1;
  delete climate.attributes.min_temp;
  c=sandbox.__thermostatControl(panel._hass,"sensor.heizplan");
  assert.equal(c.canPower,true);assert.equal(c.canTemp,false);
});
