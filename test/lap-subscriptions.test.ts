// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import test from "node:test";
import { LapService } from "../src/hub/LapService";
import Tabs from "../src/hub/Tabs";
import LapController from "../src/hub/controllers/LapController";
import LineGraphController from "../src/hub/controllers/LineGraphController";
import TabType from "../src/shared/TabType";
import Log from "../src/shared/log/Log";

test("lap inputs follow open lap views, including unselected satellite tabs", () => {
  const previousWindow = globalThis.window;
  let calls = 0;
  const log = new Log();
  log.putNumber("imd", 0, 0);
  log.setMetadataString(
    "imd",
    JSON.stringify({ dbcSignal: "TTCS_IMDState", enumLabels: { "0": "Normal", "4": "Earth Fault" } })
  );
  (globalThis as any).window = { log };
  const fields = () => {
    calls++;
    return ["latitude", "longitude", "lap_count"];
  };
  try {
    const tabs = Object.create(Tabs.prototype) as any;
    const laps = { fields, inputFields: fields };
    const plain = { type: TabType.Table, controller: { getActiveFields: () => ["table"] } };
    tabs.tabList = [plain];
    tabs.selectedTab = 0;
    const check = (lap: boolean) => {
      const before = calls;
      assert.deepEqual(
        [...tabs.getActiveFields()].sort(),
        ["imd", "table", ...(lap ? ["latitude", "longitude", "lap_count"] : [])].sort()
      );
      assert.equal(calls - before, lap ? 1 : 0);
    };
    check(false);
    for (const type of [TabType.TrackMap, TabType.Laps]) {
      // A lap view open only in a satellite still keeps the lap inputs
      const controller = Object.create(LapController.prototype);
      controller.UUID = "satellite";
      controller.laps = laps;
      controller.getActiveFields = () => [];
      tabs.tabList.push({ type, controller });
      tabs.activeSatellites = ["satellite"];
      check(true);
      tabs.tabList.pop();
      check(false);
    }
    const graph = Object.create(LineGraphController.prototype) as any;
    graph.getActiveFields = () => [];
    graph.laps = laps;
    graph.lapMode = "time";
    tabs.tabList.push({ type: TabType.LineGraph, controller: graph });
    check(false);
    for (const mode of ["lapTime", "distance"]) {
      graph.lapMode = mode;
      check(true);
      graph.lapMode = "time";
      check(false);
    }
    graph.lapMode = "lapTime";
    for (let i = 0; i < 5; i++) {
      const controller = Object.assign(Object.create(LineGraphController.prototype), {
        getActiveFields: () => [],
        laps,
        lapMode: "lapTime"
      });
      tabs.tabList.push({ type: TabType.LineGraph, controller });
    }
    check(true);
    tabs.getShownTabs = () => tabs.tabList.map((tab: object) => ({ tab }));
    const before = calls;
    assert.ok(tabs.getVisibleFields().has("lap_count"));
    assert.equal(calls - before, 1);
    tabs.tabList.splice(1);
    check(false);
  } finally {
    globalThis.window = previousWindow;
  }
});

test("changing graph lap mode immediately refreshes the visible fields", () => {
  const previousWindow = globalThis.window;
  const log = new Log();
  log.putNumber("review/lap_count", 0, 0);
  (globalThis as any).window = { log };
  try {
    const tabs = Object.create(Tabs.prototype);
    const controller = Object.assign(Object.create(LineGraphController.prototype), {
      laps: new LapService(),
      lapMode: "time",
      lapSelect: { value: "time" },
      getActiveFields: () => [],
      updateAxisLabels: () => {},
      invalidateVisibleFields: () => (tabs.visibleFields = null)
    });
    const shown = [{ tab: { controller } }];
    tabs.getShownTabs = () => shown;

    assert.equal(tabs.getVisibleFields().has("review/lap_count"), false);
    controller.restoreState({ lapMode: "lapTime" });
    assert.equal(tabs.getVisibleFields().has("review/lap_count"), true);
    controller.restoreState({ lapMode: "time" });
    assert.equal(tabs.getVisibleFields().has("review/lap_count"), false);
  } finally {
    globalThis.window = previousWindow;
  }
});

test("Documentation keeps its name in a satellite even with a saved title", () => {
  const tabs = Object.create(Tabs.prototype);
  assert.equal(tabs.satelliteDisplayName({ type: TabType.Documentation, title: "Race notes" }), "Documentation");
  assert.equal(tabs.satelliteDisplayName({ type: TabType.Table, title: "Race notes" }), "Race notes");
});
