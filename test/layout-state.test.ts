// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import CellsController from "../src/hub/controllers/CellsController";
import LapController from "../src/hub/controllers/LapController";
import { LapSourceConfigs } from "../src/hub/controllers/LapController_Config";
import LayoutStore from "../src/hub/LayoutStore";
import { classifyCell } from "../src/shared/Cells";
import { getDefaultLayout } from "../src/shared/DefaultLayouts";
import { TabState } from "../src/shared/HubState";
import { brokenLimit, DEFAULT_CAR_PROFILE, limitsInUnit, migrateLayoutState } from "../src/shared/LayoutState";
import Log from "../src/shared/log/Log";
import TabType from "../src/shared/TabType";

const tab = (type: TabType, controller: unknown): TabState => ({
  type,
  title: "",
  controller,
  controllerUUID: "",
  renderer: null,
  controlsHeight: 0
});

const source = (logKey: string) => ({ type: "number", logKey, logType: "Number", visible: true, options: {} });

test("an old layout's per-tab values lift into the layout, and the first tab in tab order wins", () => {
  const layout = migrateLayoutState(undefined, [
    tab(TabType.Documentation, null),
    tab(TabType.TrackMap, {
      settings: { latitude: "gps/lat", longitude: "", radius: 0.21, ratio: 4, config: { minTime: 30 } },
      reference: 3,
      overlays: [2, 3]
    }),
    tab(TabType.Laps, {
      settings: { latitude: "other/lat", radius: 0.25, ratio: 5, config: { minTime: 10 } },
      reference: 1,
      overlays: [1]
    }),
    tab(TabType.CarDynamics, { wheelRadius: 0.3, steeringRatio: 4.5 }),
    tab(TabType.CarDynamics, { steeringRatio: 6 }),
    tab(TabType.DriverInputs, { brakeScale: 1500 }),
    tab(TabType.DriverInputs, { brakeScale: 2000 }),
    tab(TabType.Trackside, { sources: [], limits: { "/temp": { high: 60 }, "/volts": { low: 2.5, high: 4.2 } } }),
    tab(TabType.Trackside, { sources: [], limits: { "/temp": { high: 70 }, "/soc": { low: 10 } } }),
    tab(TabType.Cells, {
      voltages: { sources: [source("/cell1")], options: { segmentSize: 12 } },
      temperatures: { sources: [source("/t1"), source("/temp")], options: { low: 10, high: 55, segmentSize: 6 } }
    })
  ]);
  assert.deepEqual(layout.car, {
    wheelRadius: 0.21,
    finalDrive: 4,
    steeringRatio: 4.5,
    brakeScale: 1500,
    cellSegmentSize: { voltages: 12, temperatures: 6 }
  });
  assert.deepEqual(layout.laps, {
    sources: { latitude: "gps/lat", longitude: "" },
    config: { minTime: 30 },
    reference: 3,
    overlays: [2, 3]
  });
  assert.deepEqual(layout.channels, {
    "/temp": { low: 10, lowUnit: "celsius", high: 60 },
    "/volts": { low: 2.5, high: 4.2 },
    "/soc": { low: 10 },
    "/t1": { low: 10, lowUnit: "celsius", high: 55, highUnit: "celsius" }
  });
  assert.equal(classifyCell({ number: 1, key: "/temp", value: 5, ...layout.channels["/temp"] }), "limit");
});

test("legacy defaults yield to edited car values", () => {
  const layout = migrateLayoutState(undefined, [
    tab(TabType.CarDynamics, { wheelRadius: DEFAULT_CAR_PROFILE.wheelRadius }),
    tab(TabType.TrackMap, { settings: { radius: 0.25 } })
  ]);
  assert.equal(layout.car.wheelRadius, 0.25);
  assert.equal(
    migrateLayoutState({ car: { wheelRadius: DEFAULT_CAR_PROFILE.wheelRadius } }, [
      tab(TabType.TrackMap, { settings: { radius: 0.25 } })
    ]).car.wheelRadius,
    DEFAULT_CAR_PROFILE.wheelRadius
  );
});

test("each migrated limit keeps its unit across edits, remaps and display conversions", () => {
  const layout = new LayoutStore();
  layout.restore(
    migrateLayoutState(undefined, [
      tab(TabType.Trackside, { limits: { "/live/temp": { high: 122 } } }),
      tab(TabType.Cells, { temperatures: { sources: [source("/live/temp")], options: { low: 10, high: 55 } } })
    ])
  );
  assert.deepEqual(limitsInUnit(layout.getLimits("/live/temp"), "celsius", "fahrenheit"), { low: 10, high: 50 });
  layout.setLimit("/live/temp", "high", 122, "fahrenheit");
  layout.moveLimits("/live/temp", "/archive/temp");
  assert.equal(layout.getLimits("/live/temp"), undefined);
  const limits = migrateLayoutState(JSON.parse(JSON.stringify(layout.save())), []).channels["/archive/temp"];
  assert.deepEqual(limits, { low: 10, lowUnit: "celsius", high: 122, highUnit: "fahrenheit" });
  assert.deepEqual(limitsInUnit(limits, "fahrenheit"), { low: 50, high: 122 });
  assert.equal(brokenLimit(55, limitsInUnit(limits, "celsius")), "high");
});

test("Cells applies a migrated limit after its source re-points to a different log key", () => {
  class Element extends EventTarget {
    style = {};
    classList = { add() {} };
    children: Element[] = [];
    appendChild(child: Element) {
      this.children.push(child);
    }
    replaceChildren() {
      this.children = [];
    }
    querySelector() {
      return new Element();
    }
    querySelectorAll() {
      return [];
    }
    setAttribute() {}
  }

  const log = new Log();
  const oldKey = "/live/pack/temp";
  const newKey = "/archive/cell/temp";
  log.putNumber(newKey, 1, 131);
  log.setMetadataString(newKey, JSON.stringify({ unit: "fahrenheit", dbcSignal: "CellTemp" }));
  const legacyView = { sources: [{ ...source(oldKey), dbcSignal: "CellTemp" }], options: { high: 50 } };
  const legacyState = { voltages: { sources: [], options: {} }, temperatures: legacyView };
  const layout = new LayoutStore();
  layout.restore(migrateLayoutState(undefined, [tab(TabType.Cells, legacyState)]));
  const before = { window: globalThis.window, document: globalThis.document };
  (globalThis as any).document = { getElementById: () => null, createElement: () => new Element() };
  (globalThis as any).window = Object.assign(new EventTarget(), {
    log,
    session: { requestSave() {} },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    selection: { getCurrentLiveTime: () => null, getRenderTime: () => 1 }
  });

  const controller = new CellsController(new Element() as any, layout);
  try {
    const sourceList = (controller as any).sources.temperatures;
    sourceList.state = legacyView.sources;
    sourceList.updateItem = () => {};
    sourceList.updatePreview = () => {};
    controller.refresh();
    const [cell] = controller.getCommand().temperatures.cells;
    assert.deepEqual([cell.key, cell.value, cell.high, classifyCell(cell)], [newKey, 55, 50, "limit"]);
    assert.equal(layout.getLimits(oldKey), undefined);
    assert.deepEqual(layout.getLimits(newKey), { high: 50, highUnit: "celsius" });

    // Trackside saves the unit from the prompt alongside the edited bound.
    log.putNumber(newKey, 1, 55);
    log.setMetadataString(newKey, JSON.stringify({ unit: "degC", dbcSignal: "CellTemp" }));
    const profile = log.getChannelProfile(newKey);
    layout.setLimit(newKey, "high", 52, profile.to ?? profile.unit);
    const [edited] = controller.getCommand().temperatures.cells;
    assert.deepEqual([edited.value, edited.high, classifyCell(edited)], [55, 52, "limit"]);
  } finally {
    controller.dispose();
    Object.assign(globalThis, before);
  }
});

test("a layout's own state wins over values its tabs still carry, and invalid values fall back", () => {
  const layout = migrateLayoutState(
    {
      car: { wheelRadius: 0.22, steeringRatio: -1, brakeScale: "900", cellSegmentSize: { voltages: 9.7 } },
      channels: { "/temp": { high: 50 }, "/bad": { low: "x" }, "/nan": { high: NaN } }
    },
    [tab(TabType.CarDynamics, { wheelRadius: 0.3 }), tab(TabType.Trackside, { limits: { "/temp": { high: 70 } } })]
  );
  assert.equal(layout.car.wheelRadius, 0.22);
  assert.equal(layout.car.steeringRatio, DEFAULT_CAR_PROFILE.steeringRatio);
  assert.equal(layout.car.brakeScale, DEFAULT_CAR_PROFILE.brakeScale);
  assert.deepEqual(layout.car.cellSegmentSize, { voltages: 9, temperatures: 18 });
  assert.deepEqual(layout.channels, { "/temp": { high: 50 } });
  assert.equal(layout.laps, undefined);
});

test("layout state survives a save, JSON and restore, as Electron and Lite store it", () => {
  const log = new Log();
  log.putNumber("gps/lat", 0, -37);
  (globalThis as any).window = { log };
  const layout = new LayoutStore();
  layout.setCar({
    wheelRadius: 0.25,
    finalDrive: 4.1,
    steeringRatio: 5,
    brakeScale: 1200,
    cellSegmentSize: { temperatures: 6 }
  });
  layout.setLimits("/temp", { high: 60 });
  layout.laps.setSource("latitude", "gps/lat");
  layout.laps.settings.config.minTime = 25;
  layout.laps.reference = 2;
  layout.laps.setOverlays([1, 2]);
  const saved = layout.save();

  const restored = new LayoutStore();
  restored.restore(migrateLayoutState(JSON.parse(JSON.stringify(saved)), []));
  assert.deepEqual(restored.save(), saved);
  assert.equal(restored.laps.setup().radius, 0.25, "laps convert speeds with the restored car profile");
  assert.equal(restored.laps.setup().ratio, 4.1);
});

test("two lap tabs share one lap setup, and restoring a tab no longer overwrites it", () => {
  (globalThis as any).window = { log: new Log() };
  const layout = new LayoutStore();
  layout.restore(
    migrateLayoutState(undefined, [
      tab(TabType.TrackMap, { settings: { latitude: "first/lat" }, reference: 4 }),
      tab(TabType.Laps, { settings: { latitude: "second/lat" }, reference: 7 })
    ])
  );
  const controllers = [true, false].map((legacyMap) => {
    const controller: any = Object.create(LapController.prototype);
    Object.assign(controller, {
      layout,
      laps: layout.laps,
      legacyMap,
      sourceStates: [],
      sources: LapSourceConfigs.map(() => {
        let state: unknown[] = [];
        return { getState: () => state, setState: (next: unknown[]) => (state = next) };
      })
    });
    return controller;
  });
  // A layout from before layout-level state still has its lap settings in each tab.
  controllers[0].restoreState({ settings: { latitude: "first/lat" }, reference: 4 });
  controllers[1].restoreState({ settings: { latitude: "second/lat" }, reference: 7 });
  assert.equal(layout.laps.settings.latitude, "first/lat");
  assert.equal(layout.laps.reference, 4);
  for (const controller of controllers) {
    assert.equal(controller.saveState().settings, undefined, "a tab saves no lap setup of its own");
    assert.equal(controller.sources[0].getState()[0].logKey, "first/lat");
  }
});

test("the lap setup's wheel radius and ratio edit the layout's car profile", () => {
  class Element extends EventTarget {
    value = "";
    style = {};
    classList = { add() {} };
    children: Element[] = [];
    replaceChildren() {
      this.children = [];
    }
    appendChild(child: Element) {
      this.children.push(child);
    }
  }
  const previousDocument = (globalThis as any).document;
  (globalThis as any).document = { getElementById: () => null, createElement: () => new Element() };
  (globalThis as any).window = Object.assign(new EventTarget(), {
    log: new Log(),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {}
  });
  const layout = new LayoutStore();
  let listener: (event: Event) => void = () => {};
  const root = { addEventListener: (_: string, l: (event: Event) => void) => (listener = l) };
  const lists = LapSourceConfigs.map(() => new Element());
  const controls = { querySelectorAll: () => lists, querySelector: () => null };
  const controller = new LapController(root as any, true, controls as any, layout);
  const action = (detail: unknown) => listener({ detail } as unknown as Event);
  action({ type: "setting", key: "radius", value: "0.24" });
  action({ type: "setting", key: "ratio", value: "4.5" });
  action({ type: "setting", key: "radius", value: "-1" });
  assert.equal(layout.getCar().wheelRadius, 0.24);
  assert.equal(layout.getCar().finalDrive, 4.5);
  assert.equal((layout.laps.settings as any).radius, undefined, "the lap settings hold no car constants");
  controller.dispose();
  (globalThis as any).document = previousDocument;
});

test("the bundled default layout's limits come through migration", () => {
  const state = getDefaultLayout("default")!.state;
  const layout = migrateLayoutState(state.layout, state.tabs.tabs);
  assert.deepEqual(layout.car, { ...DEFAULT_CAR_PROFILE, cellSegmentSize: { voltages: 18, temperatures: 18 } });
  const limits = Object.values(layout.channels);
  assert.ok(
    limits.some((range) => range.low === 270 && range.high === 453.6),
    "pack voltage limits"
  );
});

test("one out-of-range test names the broken limit and lets no reading through", () => {
  assert.equal(brokenLimit(5, { low: 1, high: 10 }), null);
  assert.equal(brokenLimit(10, { low: 1, high: 10 }), null);
  assert.equal(brokenLimit(0, { low: 1, high: 10 }), "low");
  assert.equal(brokenLimit(11, { low: 1, high: 10 }), "high");
  assert.equal(brokenLimit(11, { low: 1 }), null);
  assert.equal(brokenLimit(NaN, { low: 1, high: 10 }), null);
  assert.equal(brokenLimit(1e9, undefined), null);
});

test("adding a layout keeps the open car and laps and fills in missing limits", () => {
  const layout = new LayoutStore();
  layout.setCar({ wheelRadius: 0.3 });
  layout.setLimits("/temp", { high: 50 });
  layout.addLimits({ "/temp": { high: 70 }, "/soc": { low: 10 } });
  assert.equal(layout.getCar().wheelRadius, 0.3);
  assert.deepEqual(layout.save().channels, { "/temp": { high: 50 }, "/soc": { low: 10 } });
});
