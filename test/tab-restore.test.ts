// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import test from "node:test";
import LayoutStore from "../src/hub/LayoutStore";
import { PhoneShell } from "../src/hub/PhoneShell";
import { HUB_TABS } from "../src/hub/TabRegistry";
import Tabs from "../src/hub/Tabs";
import type { TabsShellHost } from "../src/hub/TabsShell";
import { SATELLITE_TABS } from "../src/shared/SatelliteTabs";
import TabType, { filterRestorableTabs, getAllTabTypes, getTabDescriptor, NEW_TAB_TYPES } from "../src/shared/TabType";

const tabs = (types: number[]) => types.map((type) => ({ type: type as TabType }));

test("restoring the pre-rollback layout selects the preceding surviving tab", () => {
  const restored = filterRestorableTabs(tabs([0, 1, 1, 2, 3, 20, 21, 22, 4, 14, 13, 2, 3]), 5);
  assert.deepEqual(
    restored.tabs.map((tab) => tab.type),
    [0, 1, 1, 4, 14, 13]
  );
  assert.equal(restored.selected, 2);
});

test("restoring keeps the same surviving tab selected after earlier removals", () => {
  assert.equal(filterRestorableTabs(tabs([0, 3, 8, 1, 9, 10, 4]), 6).selected, 2);
});

test("restoring clamps selection when no predecessor survives", () => {
  assert.equal(filterRestorableTabs(tabs([3, 20, 1]), 1).selected, 0);
  assert.deepEqual(filterRestorableTabs(tabs([3, 8, 9, 10, 20, 21, 22]), 5), { tabs: [], selected: 0 });
  assert.deepEqual(filterRestorableTabs([], -1), { tabs: [], selected: 0 });
  assert.equal(filterRestorableTabs(tabs([0, 1]), 99).selected, 1);
});

test("removed 2D Field tabs are dropped and new tabs use the core menu order", () => {
  assert.deepEqual(filterRestorableTabs(tabs([2, 1, 2]), 2), { tabs: tabs([1]), selected: 0 });
  assert.deepEqual(NEW_TAB_TYPES, [1, 13, 4, 6, 5, 7, 15, 18, 11, 16, 17, 12]);
  assert.ok(getAllTabTypes().includes(TabType.Laps), "old Laps tabs stay restorable");
});

test("Driver Inputs and Car Dynamics restore under new ids while 8 and 9 stay removed", () => {
  assert.deepEqual(
    filterRestorableTabs(tabs([8, 16, 9, 17]), 3).tabs.map((tab) => tab.type),
    [TabType.DriverInputs, TabType.CarDynamics]
  );
});

test("every saved numeric type restores through the registry, and reserved ones are dropped", () => {
  const saved = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
  const restored = filterRestorableTabs(tabs(saved), 0).tabs.map((tab) => tab.type);
  assert.deepEqual(restored, [0, 1, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 18]);
  for (const type of restored) {
    assert.ok(HUB_TABS[type], `hub entry for ${type}`);
    assert.ok(SATELLITE_TABS[type], `satellite entry for ${type}`);
    assert.notEqual(getTabDescriptor(type).title, "", `descriptor for ${type}`);
  }
  // The old separate Laps tab still opens, though no menu offers it
  assert.equal(getTabDescriptor(TabType.Laps).newTab, false);
});

test("restoring a tab applies saved controls heights except old lap tabs' zero", () => {
  const stub = { restoreState() {} };
  const tabs = Object.assign(Object.create(Tabs.prototype), { tabList: [] as any[] });
  const restore = (type: TabType, controlsHeight: number, controller: unknown = null) => {
    tabs.tabList = [{ type, controller: stub, renderer: stub, controlsHeight: 200 }];
    tabs.restoreTab(0, { type, title: "", controller, controllerUUID: "", renderer: null, controlsHeight });
    return tabs.tabList[0].controlsHeight;
  };
  assert.equal(restore(TabType.LineGraph, 321), 321);
  assert.equal(restore(TabType.LineGraph, 0), 0);
  assert.equal(restore(TabType.Video, 321), 200, "a fixed height ignores the saved one");
  assert.equal(restore(TabType.Video, 0), 0, "hidden controls stay hidden");
  for (const type of [TabType.TrackMap, TabType.Laps]) {
    assert.equal(restore(type, 0), 200, "a lap tab saved before source lists gets the default");
    assert.equal(restore(type, 0, { sourceLists: true }), 0);
    assert.equal(restore(type, 150, { sourceLists: true }), 150);
  }
});

test("renaming a tab refreshes the overflow shadows and button, and keeps the selected tab in view", () => {
  const long = () => titleElement.innerText.length > 30;
  const rect = (left: number, right: number) => () => ({ left, right });
  const titleElement = { innerText: "", getBoundingClientRect: () => rect(700, long() ? 2000 : 760)() };
  const tabs = Object.assign(Object.create(Tabs.prototype), {
    tabList: [{ type: TabType.LineGraph, titleElement, title: "" }],
    selectedTab: 0,
    TAB_FADE_PX: 44,
    revealedTab: titleElement,
    selectedShown: true,
    TAB_BAR: {
      scrollLeft: 0,
      clientWidth: 780,
      get scrollWidth() {
        return long() ? 2632 : 780;
      },
      parentElement: { offsetWidth: 784 },
      getBoundingClientRect: rect(0, 780)
    },
    TAB_STRIP: { clientWidth: 800 },
    OVERFLOW_BUTTON: { hidden: true },
    SHADOW_LEFT: { style: { opacity: "0" } },
    SHADOW_RIGHT: { style: { opacity: "0" } }
  });
  tabs.renameTab(0, "A long title ".repeat(20));
  assert.equal(tabs.OVERFLOW_BUTTON.hidden, false);
  assert.equal(tabs.SHADOW_RIGHT.style.opacity, "1");
  assert.equal(tabs.TAB_BAR.scrollLeft, 2000 - (780 - 44)); // The tab's end clears the fade
  tabs.TAB_BAR.scrollLeft = 0;
  tabs.renameTab(0, "Short");
  assert.equal(tabs.OVERFLOW_BUTTON.hidden, true);
  assert.equal(tabs.SHADOW_RIGHT.style.opacity, "0");
});

test("a width change leaves the tab bar where it is unless it would hide the selected tab", () => {
  let right = 780; // The bar's right edge, which the controls beside it move
  const bar = {
    scrollLeft: 100,
    scrollWidth: 2000,
    get clientWidth() {
      return right;
    },
    parentElement: {
      get offsetWidth() {
        return right + 4;
      }
    },
    getBoundingClientRect: () => ({ left: 0, right })
  };
  const at = { left: 600, right: 740 };
  const titleElement = { getBoundingClientRect: () => ({ ...at }) };
  const tabs = Object.assign(Object.create(Tabs.prototype), {
    tabList: [{ titleElement }],
    selectedTab: 0,
    TAB_FADE_PX: 44,
    revealedTab: titleElement,
    selectedShown: true,
    TAB_BAR: bar,
    TAB_STRIP: { clientWidth: 800 },
    OVERFLOW_BUTTON: { hidden: false },
    SHADOW_LEFT: { style: { opacity: "0" } },
    SHADOW_RIGHT: { style: { opacity: "0" } }
  });
  right = 745; // Under the fade, but all of it still shows
  tabs.layoutTabBar();
  assert.equal(bar.scrollLeft, 100);
  right = 720; // Now part of it would be hidden
  tabs.layoutTabBar();
  assert.equal(bar.scrollLeft, 100 + 740 - (720 - 44));
  // The user scrolled it out of view, so a resize leaves it there
  Object.assign(at, { left: 900, right: 1040 });
  tabs.selectedShown = false;
  bar.scrollLeft = 100;
  right = 700;
  tabs.layoutTabBar();
  assert.equal(bar.scrollLeft, 100);
});

test("the phone's added Trackside tab brings the bundled limits", () => {
  const layout = new LayoutStore();
  const host = { layout, tabList: [], getSelectedTab: () => 0, addTab() {}, restoreTab() {} };
  PhoneShell.prototype.chooseTab(host as unknown as TabsShellHost);
  const key = "/vehicles/mur27/can1/ecu_dashdata/ecu_accutempmax";
  assert.deepEqual(layout.getLimits(key), { high: 60, highUnit: "celsius" });
});

test("a failed satellite send preserves its last revision and the next satellite still receives its update", (t) => {
  const tabs = Object.assign(Object.create(Tabs.prototype), {
    activeSatellites: ["first", "second"],
    satellitePending: new Map(),
    satelliteSends: new Map(),
    satelliteSendFailures: new Set(),
    satelliteSend: { request: () => {} },
    SATELLITE_SESSION: "test",
    satelliteRevision: 0
  });
  const sent: string[] = [];
  let fail = false;
  const globals = globalThis as any;
  const previous = globals.window;
  globals.window = {
    sendHubMessage: (_name: string, { uuid }: { uuid: string }) => {
      if (uuid === "first" && fail) throw new Error("Injected satellite failure");
      sent.push(uuid);
    }
  };
  t.after(() => (globals.window = previous));
  const logged = t.mock.method(console, "error", () => {});
  tabs.sendSatelliteCommand("first", { value: 0 }, "First");
  tabs.flushSatelliteCommands();

  fail = true;
  tabs.sendSatelliteCommand("first", { value: 1 }, "First");
  tabs.sendSatelliteCommand("second", { value: 1 }, "Second");
  tabs.flushSatelliteCommands();
  assert.deepEqual(sent, ["first", "second"]);
  assert.equal(tabs.satelliteSends.get("first").revision, "test:1");
  assert.equal(logged.mock.callCount(), 1);

  fail = false;
  tabs.sendSatelliteCommand("first", { value: 1 }, "First");
  tabs.flushSatelliteCommands();
  assert.deepEqual(sent, ["first", "second", "first"]);
});

test("closing a tab drops its pending command while its satellite stays open", () => {
  const tab = (UUID: string) => ({ controller: { UUID }, renderer: {} });
  const tabs = Object.assign(Object.create(Tabs.prototype), {
    tabList: [tab("docs"), tab("closed"), tab("other")],
    selectedTab: 1,
    activeSatellites: ["closed", "other"],
    satellitePending: new Map(),
    satelliteSends: new Map(),
    satelliteSendFailures: new Set(),
    satelliteSend: { request: () => {} },
    lapTabs: new Set(),
    RENDERER_CONTENT: { removeChild: () => {} },
    CONTROLS_CONTENT: { removeChild: () => {} },
    updateElements: () => {}
  });
  const sent: string[] = [];
  tabs.sendSatelliteUpdate = (uuid: string) => sent.push(uuid);
  tabs.sendSatelliteCommand("closed", { value: 1 }, "Closed");
  tabs.sendSatelliteCommand("other", { value: 2 }, "Other");

  tabs.close(1);
  tabs.flushSatelliteCommands();
  assert.deepEqual(tabs.activeSatellites, ["closed", "other"]);
  assert.deepEqual(sent, ["other"]);
});
