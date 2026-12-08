// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import LapController from "../src/hub/controllers/LapController";
import { LapSourceConfigs } from "../src/hub/controllers/LapController_Config";
import LayoutStore from "../src/hub/LayoutStore";
import { analyze, Sample } from "../src/shared/laps/LapEngine";
import Log from "../src/shared/log/Log";
import LoggableType from "../src/shared/log/LoggableType";
import LapRenderer, { lapSummary } from "../src/shared/renderers/LapRenderer";

function controllerFor(legacyMap: boolean, log = new Log()): any {
  (globalThis as any).window = {
    log,
    selection: { getRenderTime: () => null, getSelectedTime: () => null, getCurrentLiveTime: () => null }
  };
  const controller: any = Object.create(LapController.prototype);
  controller.layout = new LayoutStore();
  controller.laps = controller.layout.laps;
  controller.sources = LapSourceConfigs.map(() => {
    let state: unknown[] = [];
    return { getState: () => state, setState: (next: unknown[]) => (state = next) };
  });
  controller.sourceStates = [];
  controller.legacyMap = legacyMap;
  controller.view = legacyMap ? "map" : "laps";
  controller.mapField = "";
  controller.tableField = "";
  controller.split = 0.55;
  return controller;
}

test("an old Track Map restores to Map with its field as the map colour", () => {
  const controller = controllerFor(true);
  controller.restoreState({ sourceLists: true, field: "inv/motor_temp" });
  assert.equal(controller.view, "map");
  assert.equal(controller.mapField, "inv/motor_temp");
  assert.equal(controller.tableField, "");
});

test("an old Laps tab restores to Laps with its field as the table metric", () => {
  const controller = controllerFor(false);
  controller.restoreState({ sourceLists: true, field: "gps/speed" });
  assert.equal(controller.view, "laps");
  assert.equal(controller.mapField, "");
  assert.equal(controller.tableField, "gps/speed");
});

test("the view, split and both fields survive a save, and an old Laps tab keeps its own field for older versions", () => {
  const controller = controllerFor(false);
  controller.view = "split";
  controller.split = 0.4;
  controller.mapField = "a";
  controller.tableField = "b";
  const state = controller.saveState();
  assert.equal(state.field, "b", "an older version reads the Laps metric from field");
  const restored = controllerFor(true);
  restored.restoreState(state);
  assert.equal(restored.view, "split");
  assert.equal(restored.split, 0.4);
  assert.equal(restored.mapField, "a");
  assert.equal(restored.tableField, "b");
  restored.restoreState({ split: 5 });
  assert.equal(restored.split, 0.9, "a saved split outside the panes' range is clamped");
});

test("a field dropped in Split goes to the pane under the pointer", () => {
  const controller = controllerFor(true);
  const rects: Record<string, DOMRect> = {
    ".lap-table-pane": { left: 0, right: 500, top: 50, bottom: 600 } as DOMRect,
    ".lap-map-pane": { left: 500, right: 900, top: 50, bottom: 600 } as DOMRect
  };
  const root = { querySelector: (selector: string) => ({ getBoundingClientRect: () => rects[selector] }) };
  controller.view = "split";
  assert.equal(controller.dropTarget(root, 600, 200), "map");
  assert.equal(controller.dropTarget(root, 100, 200), "table");
  assert.equal(controller.dropTarget(root, 100, 20), undefined, "the header takes no field");
  controller.view = "map";
  assert.equal(controller.dropTarget(root, 100, 20), "map");
  controller.view = "laps";
  assert.equal(controller.dropTarget(root, 600, 200), "table");
});

test("switching to Laps fills the table metric without changing the map colour", () => {
  const log = new Log();
  for (let t = 0; t < 10; t++) {
    log.putNumber("gps/latitude", t, -37 + t * 1e-5);
    log.putNumber("gps/longitude", t, 145);
    log.putNumber("gps/speed", t, 10);
  }
  const controller = controllerFor(true, log);
  controller.laps.invalidate();
  let command = controller.getCommand();
  assert.equal(command.field, "");
  assert.equal(controller.tableField, "", "the map view leaves the metric alone");
  controller.view = "laps";
  command = controller.getCommand();
  assert.equal(command.field, "", "the map colour stays on laps");
  assert.equal(command.tableField, "gps/speed", "the table falls back to speed");
  assert.equal(command.view, "laps");
  controller.view = "map";
  assert.equal(controller.getCommand().field, "");
});

test("the map and table show a field in its display unit, as Trackside does", () => {
  const log = new Log();
  const field = (key: string, unit: string, dbcUnit: string, value: number) => {
    log.createBlankField(key, LoggableType.Number);
    log.setMetadataString(key, JSON.stringify({ unit, dbcUnit, dbcSignal: key }));
    for (let t = 0; t < 10; t++) log.putNumber(key, t, value);
  };
  for (let t = 0; t < 10; t++) {
    log.putNumber("gps/latitude", t, -37 + t * 1e-5);
    log.putNumber("gps/longitude", t, 145);
  }
  field("/can1/speed", "m/s", "km/h", 20 / 3.6);
  field("/can1/temp", "K", "degC", 300.15);
  field("/can1/charge", "1", "%", 0.37);
  const controller = controllerFor(true, log);
  controller.laps.invalidate();
  const command = (map: string, table: string) => {
    controller.mapField = map;
    controller.tableField = table;
    controller.view = "split";
    return controller.getCommand();
  };
  let c = command("/can1/speed", "/can1/temp");
  assert.equal(c.unit, "kph");
  assert.ok(c.values.length > 0 && c.values.every((v: number) => Math.abs(v - 20) < 1e-9), "values in kph");
  assert.equal(c.tableUnit, "°C");
  assert.ok(
    c.metrics.length === 0 || c.metrics.flat().every((v: number) => Number.isNaN(v) || Math.abs(v - 27) < 1e-9)
  );
  c = command("/can1/charge", "/can1/charge");
  assert.equal(c.unit, "%");
  assert.ok(c.values.every((v: number) => Math.abs(v - 37) < 1e-9));
});

test("the summary names the timing source and counts gates apart from sectors", () => {
  const samples: Sample[] = [];
  for (let t = 0; t < 100; t += 0.1) {
    const a = (2 * Math.PI * t) / 20;
    samples.push({ t, x: 100 * Math.cos(a), y: 100 * Math.sin(a) });
  }
  const settings: any = { config: {} };
  const result = analyze(samples, {});
  assert.equal(
    lapSummary(settings, result),
    "Start/finish automatic · Laps from the automatic GPS line · Fractions 0.333, 0.667 · Shared across lap views"
  );
  const gate = { a: { x: 90, y: 0 }, b: { x: 110, y: 0 } };
  const sectors = [{ a: { x: -90, y: 0 }, b: { x: -110, y: 0 } }];
  const drawn = analyze(samples, { gate, sectors });
  assert.match(
    lapSummary({ config: { gate, sectors } } as any, drawn),
    /^Start\/finish drawn · Laps from the drawn line · 1 gate, 2 sectors/
  );
  const counted = { ...drawn, laps: drawn.laps.map((lap) => ({ ...lap, source: "counter" })) };
  assert.match(
    lapSummary({ config: { gate } } as any, counted),
    /^Drawn line configured, not timing · Laps from the lap counter/
  );
  assert.match(lapSummary(settings, { ...result, laps: [] }), /No laps yet/);
  const partial = { ...result, laps: result.laps.map((lap) => ({ ...lap, valid: false })) };
  assert.match(lapSummary(settings, partial), /No complete laps yet/);
});

test("the map scope restores from old saves and saves a flag older versions read", () => {
  const renderer: any = Object.create(LapRenderer.prototype);
  renderer.zoom = 1;
  renderer.pan = [0, 0];
  renderer.colorMode = "laps";
  renderer.scope = "session";
  renderer.restoreState({ overlaysOnly: true });
  assert.equal(renderer.scope, "overlaid");
  renderer.restoreState({ scope: "selected", overlaysOnly: false });
  assert.equal(renderer.scope, "selected");
  assert.equal(renderer.saveState().overlaysOnly, false);
  renderer.command = { selected: 2, overlays: [], reference: null, result: { laps: [{ index: 1 }, { index: 2 }] } };
  assert.deepEqual(
    renderer.visibleLaps().map((lap: any) => lap.index),
    [2]
  );
  renderer.command.selected = null;
  assert.deepEqual(renderer.visibleLaps(), [], "no selected row shows the whole session");
});

test("a saved split keeps both minimum widths after the window shrinks", () => {
  const renderer: any = Object.create(LapRenderer.prototype);
  renderer.body = { clientWidth: 900, clientHeight: 500, classList: { toggle() {} } };
  renderer.mapPane = { hidden: false };
  renderer.tablePane = { hidden: false, style: {} };
  renderer.handle = { hidden: false };
  renderer.layout({ view: "split", split: 0.9 });
  assert.equal(renderer.tablePane.style.flex, "0 0 64.44%");
  renderer.layout({ view: "split", split: 0.1 });
  assert.equal(renderer.tablePane.style.flex, "0 0 53.33%");
  renderer.body.clientWidth = 600;
  renderer.layout({ view: "split", split: 0.9 });
  assert.equal(renderer.shown.stacked, true);
  assert.equal(renderer.tablePane.style.flex, "0 0 68.00%");
});

test("the view selector updates when Split falls back to the same map pane", () => {
  const renderer: any = Object.create(LapRenderer.prototype);
  (globalThis as any).document = { activeElement: null };
  renderer.shown = { map: true, table: false, stacked: false };
  renderer.layout = () => {};
  renderer.scrollSensor = { periodic() {} };
  renderer.draw = () => {};
  renderer.colorMode = "laps";
  let builds = 0;
  renderer.build = () => builds++;
  renderer.render({ view: "map", field: "" });
  renderer.render({ view: "split", field: "" });
  assert.equal(builds, 2);
});

test("cached lap commands do not copy full metric history on every frame", () => {
  const log = new Log();
  for (let t = 0; t < 1000; t++) log.putNumber("gps/speed", t, t % 20);
  const controller = controllerFor(false, log);
  controller.laps.invalidate();
  controller.getCommand();
  let reads = 0;
  const get = log.getNumber.bind(log);
  log.getNumber = (key, start, end, ...rest) => {
    if (start === -Infinity && end === Infinity) reads++;
    return get(key, start, end, ...rest);
  };
  for (let frame = 0; frame < 100; frame++) controller.getCommand();
  assert.equal(reads, 0);
  log.putNumber("gps/speed", 999, 99);
  const updated = controller.getCommand();
  assert.ok(reads > 0, "a correction to stored history invalidates the command");
  assert.ok(updated);
});

test("a satellite gets comparison data for a lap tab the hub has not drawn", () => {
  const log = new Log();
  let offset = 0;
  // The second lap is 2 s slower than the first
  for (const period of [20, 22, 20, 20]) {
    for (let tick = 0; tick < period * 20; tick++) {
      const angle = (2 * Math.PI * tick) / (period * 20);
      log.putNumber("gps/latitude", offset + tick / 20, -37.8 + 0.00036 * Math.cos(angle));
      log.putNumber("gps/longitude", offset + tick / 20, 145 + 0.00046 * Math.sin(angle));
    }
    offset += period;
  }
  const controller = controllerFor(true, log);
  controller.laps.settings.config.manual = [0, 20, 42, 62];
  controller.laps.reference = 0;
  controller.laps.setOverlays([0, 1, 2]);
  controller.laps.invalidate();
  assert.equal(controller.getCommand().compare?.lap, 1, "no colour mode reported yet");
  controller.display = { colorMode: "laps", scope: "session" };
  assert.equal(controller.getCommand().compare, null, "the satellite follows the hub's colour mode");
  controller.display = { colorMode: "compare", scope: "session" };
  assert.equal(controller.getCommand().compare?.lap, 1);
});
