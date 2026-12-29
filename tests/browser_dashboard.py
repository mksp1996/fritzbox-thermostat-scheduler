"""Headless Chromium smoke test of the fixed panel with synthetic HA states."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

SOURCE = Path(__file__).resolve().parents[1] / "custom_components/fritzbox_thermostat_scheduler/frontend/thermostat-schedule-card.js"

with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 1000})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_content("<style>body{margin:0}fritzbox-thermostat-control-panel{height:100vh}</style>")
    page.evaluate("""() => {
      // Simulate older components having cached their names.
      customElements.define("fritzbox-thermostat-schedule-card",class extends HTMLElement {});
      customElements.define("fritzbox-thermostat-fixed-week-card",class extends HTMLElement {});
      customElements.define("fritzbox-thermostat-fixed-week-panel",class extends HTMLElement {});
      customElements.define("fritzbox-thermostat-official-panel",class extends HTMLElement {});
      customElements.define("fritzbox-thermostat-official-week-card",class extends HTMLElement {});
      customElements.define("fritzbox-thermostat-mapped-panel",class extends HTMLElement {});
      customElements.define("fritzbox-thermostat-mapped-week-card",class extends HTMLElement {});
    }""")
    page.add_script_tag(path=str(SOURCE), type="module")
    page.evaluate("""async () => {
      await customElements.whenDefined("fritzbox-thermostat-control-panel");
      const schedule=Array.from({length:7},(_,d)=>[
        {time:d*1440+480,preset:"comfort"},{time:d*1440+1380,preset:"reduced"}
      ]).flat();
      const template={uid:"winter",name:"Winter",timer_mode:"weekly",weekly_schedule:schedule};
      const make=(name,uid,extra)=>({state:name,attributes:{unit_name:name,unit_uid:uid,
        weekly_schedule:schedule,weekly_templates:[template],timer_mode:"weekly",
        comfort_temperature:22,reduced_temperature:18,current_temperature:21.4,set_point_temperature:22,
        battery_percent:99,connected:true,official_entities:{climate:"climate."+uid,temperature:"sensor."+uid+"_temp",comfort:"sensor."+uid+"_comfort",reduced:"sensor."+uid+"_eco",battery:"sensor."+uid+"_battery"},...extra}});
      window.model={states:{
        "sensor.living":make("Wohnzimmer Heizplan","A",{}),
        "sensor.bed":make("Schlafzimmer","B",{current_temperature:18.2,set_point_temperature:18,battery_percent:17}),
        "sensor.bath":make("Badezimmer Heizplan","C",{current_temperature:null,set_point_temperature:null,connected:false}),
        "sensor.target":{state:"22",attributes:{unit_uid:"A",temperature_kind:"set_point_temperature"}},
        "sensor.current":{state:"21.4",attributes:{unit_uid:"A",temperature_kind:"current_temperature"}}
        ,"climate.A":{state:"heat",attributes:{current_temperature:21.4,temperature:22,friendly_name:"Wohnzimmer",hvac_modes:["heat","off"],supported_features:1,min_temp:8,max_temp:28,target_temp_step:0.5}},
        "climate.B":{state:"heat",attributes:{current_temperature:18.2,temperature:18,hvac_modes:["heat","off"],supported_features:1,min_temp:8,max_temp:28,target_temp_step:0.5}},
        "climate.C":{state:"unavailable",attributes:{}},
        "sensor.A_temp":{state:"21.4",attributes:{}},
        "sensor.A_comfort":{state:"22",attributes:{}},
        "sensor.A_eco":{state:"18",attributes:{}},
        "sensor.A_battery":{state:"87",attributes:{}},
        "sensor.B_battery":{state:"17",attributes:{}}
      },config:{time_zone:"Europe/Berlin"},themes:{darkMode:false},callService:async(...args)=>window.writes.push(args)};
      window.writes=[];window.historyEntity=null;
      document.addEventListener("hass-more-info", e=>window.historyEntity=e.detail.entityId);
      const panel=document.createElement("fritzbox-thermostat-control-panel");
      document.body.append(panel);panel.hass=window.model;window.panel=panel;
    }""")
    expect(page.get_by_role("heading", name="Raumübersicht")).to_be_visible()
    expect(page.locator(".room-card")).to_have_count(3)
    expect(page.get_by_text("21,4 °C", exact=True)).to_be_visible()
    expect(page.locator(".room-card").filter(has_text="Wohnzimmer")).not_to_contain_text("Wohnzimmer Heizplan")
    expect(page.locator(".room-card").filter(has_text="Badezimmer")).not_to_contain_text("Badezimmer Heizplan")
    expect(page.get_by_text("Nicht verbunden", exact=True)).to_be_visible()
    page.locator('[data-open-week="sensor.living"]').click()
    expect(page.get_by_role("heading", name="Wochenprogramm")).to_be_visible()
    expect(page.get_by_role("button", name="Alle Änderungen speichern")).to_be_disabled()
    # Simulate the editor having a real pending change, then click visible tab buttons.
    page.evaluate("""() => { panel._card._draft[0][0].end=1320;panel._card._render(); }""")
    page.locator('[data-tab="overview"]').click()
    expect(page.locator("#message")).to_contain_text("erst speichern oder abbrechen")
    expect(page.get_by_role("heading", name="Wochenprogramm")).to_be_visible()
    page.get_by_role("button", name="Verwerfen", exact=True).first.click()
    page.locator('[data-tab="profiles"]').click()
    expect(page.get_by_role("heading", name="Heizprofile")).to_be_visible()
    expect(page.locator(".profile-card")).to_have_count(1)
    page.get_by_role("button", name="Vorlage bearbeiten").click()
    expect(page.get_by_text("Du bearbeitest eine Vorlage", exact=False)).to_be_visible()
    expect(page.locator('[data-template-name]')).to_have_value("Winter")
    page.locator('[data-tab="stats"]').click()
    expect(page.get_by_role("heading", name="Statistik")).to_be_visible()
    page.locator('[data-history="sensor.A_temp"]').click()
    assert page.evaluate("window.historyEntity") == "sensor.A_temp"
    assert page.evaluate("window.writes.length") == 0
    page.locator('[data-tab="overview"]').click()
    living=page.locator(".room-card").filter(has_text="Wohnzimmer")
    bath=page.locator(".room-card").filter(has_text="Badezimmer")
    expect(bath.locator('[data-control="power"]')).to_be_disabled()
    living.locator('[data-control="power"]').click()
    expect(living.get_by_text("Warte auf Bestätigung …")).to_be_visible()
    expect(living.locator('[data-control="power"]')).to_be_disabled()
    assert page.evaluate("window.writes[0]") == ["climate","set_hvac_mode",{"entity_id":"climate.A","hvac_mode":"off"}]
    page.evaluate("() => { model.states['climate.A'].state='off';panel.hass=model; }")
    expect(living.get_by_role("button",name="Wohnzimmer: Einschalten")).to_be_enabled()
    expect(living.locator('[data-control="up"]')).to_be_disabled()
    living.locator('[data-control="power"]').click()
    assert page.evaluate("window.writes[1]") == ["climate","set_hvac_mode",{"entity_id":"climate.A","hvac_mode":"heat"}]
    page.evaluate("() => { model.states['climate.A'].state='heat';panel.hass=model; }")
    living.locator('[data-control="up"]').click()
    assert page.evaluate("window.writes[2]") == ["climate","set_temperature",{"entity_id":"climate.A","temperature":22.5}]
    page.evaluate("() => { model.states['climate.A'].attributes.temperature=22.5;panel.hass=model; }")
    expect(living.get_by_text("22,5 °C",exact=True)).to_be_visible()
    page.evaluate("() => { model.callService=async()=>{throw new Error('Gerät gesperrt')};panel.hass=model; }")
    living.locator('[data-control="down"]').click()
    expect(living.get_by_text("Steuerung fehlgeschlagen: Gerät gesperrt")).to_be_visible()
    expect(living.locator('[data-control="down"]')).to_be_enabled()
    page.evaluate("() => { model.themes.darkMode=true;panel.hass=model; }")
    expect(page.locator(".page")).to_have_class("page dark")
    # Responsive layouts must fit the viewport without horizontal scrolling.
    for width in (1440, 390, 320):
        page.set_viewport_size({"width":width,"height":850})
        for tab in ("overview","profiles","stats","week"):
            page.locator('[data-tab="'+tab+'"]').click()
            assert page.evaluate("""() => {
              const shell=panel.shadowRoot.querySelector(".shell");
              const page=panel.shadowRoot.querySelector(".page");
              return shell.scrollWidth<=shell.clientWidth+2 && page.scrollWidth<=page.clientWidth+2;
            }"""), f"horizontal overflow: {tab} / {width}"
    assert not errors, errors
    browser.close()
    print("PASS: fixed dashboard navigation, live state, guarded drafts, profile editing, history, climate controls, dark mode and responsive layout")
