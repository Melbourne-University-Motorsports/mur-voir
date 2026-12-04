// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LineGraphController_NumericConfig } from "../src/hub/controllers/LineGraphController_Config";
import {
  appMenu,
  AppMenuContext,
  AppMenuSection,
  liteShortcutItem,
  liteTabShortcut,
  selectedLiveSourceId
} from "../src/main/common/appMenu";
import { EditRangeRequest, MainHost } from "../src/main/common/MainHost";
import {
  MenuEntry,
  MenuItemEntry,
  showAxisMenu,
  showSourceListTypeMenu,
  sourceListTypeMenu
} from "../src/main/common/menus";
import { addRecentUnits, MainStore, readPreferences, readRecentUnits, saveTypeMemory } from "../src/main/common/store";
import LineGraphFilter from "../src/shared/LineGraphFilter";
import { DEFAULT_PREFS } from "../src/shared/Preferences";
import { SourceListItemState } from "../src/shared/SourceListConfig";
import TabType, { LITE_COMPATIBLE_TABS, NEW_TAB_TYPES } from "../src/shared/TabType";
import { Units } from "../src/shared/units";

function memoryStore(): MainStore & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    read: (key) => (values.has(key) ? structuredClone(values.get(key)) : null),
    write: (key, value) => void values.set(key, structuredClone(value))
  };
}

/** A host that records what the shared code asked for. */
function recordingHost() {
  const sent: { name: string; data: unknown }[] = [];
  const menus: MenuEntry[][] = [];
  const ranges: EditRangeRequest[] = [];
  let rangeAnswer: [number | null, number | null] = [null, null];
  const host: MainHost = {
    send: ((name: string, data?: unknown) => void sent.push({ name, data })) as MainHost["send"],
    showMenu: (items) => void menus.push(items),
    showMessage: () => {},
    copyText: async () => true,
    openLink: () => {},
    editRange: (request, done) => {
      ranges.push(request);
      done(rangeAnswer);
    },
    editUnitConversion: () => {},
    renameTab: () => {},
    showSourceListHelp: () => {},
    store: memoryStore(),
    preferencesChanged: () => {}
  };
  return { host, sent, menus, ranges, answer: (range: [number | null, number | null]) => (rangeAnswer = range) };
}

function item(items: MenuEntry[], label: string): MenuItemEntry {
  const found = items.find((entry): entry is MenuItemEntry => entry !== "separator" && entry.label === label);
  assert.ok(
    found,
    `no "${label}" in ${JSON.stringify(items.map((entry) => (entry === "separator" ? "-" : entry.label)))}`
  );
  return found;
}

const rect = { x: 0, y: 0, width: 10, height: 10 };

test("switching a field's type keeps the options the new type also has", () => {
  const state: SourceListItemState = {
    type: "stepped",
    logKey: "/a",
    logType: "Number",
    visible: true,
    options: { color: "#2b66a2", size: "bold" }
  };
  let responses = 0;
  const menu = sourceListTypeMenu(
    LineGraphController_NumericConfig,
    state,
    () => responses++,
    () => {}
  );
  assert.equal(item(menu, "Stepped").checked, true);
  assert.equal(item(menu, "Smooth").checked, false);
  item(menu, "Smooth").click!();
  assert.equal(responses, 1);
  assert.equal(state.type, "smooth");
  assert.deepEqual(state.options, { color: "#2b66a2", size: "bold" });
  assert.equal(item(menu, "Help").label, "Help");
});

test("a Trackside field's menu edits its critical limits", () => {
  const { host, sent, menus, ranges, answer } = recordingHost();
  showSourceListTypeMenu(host, {
    uuid: "list",
    config: LineGraphController_NumericConfig,
    state: { type: "stepped", logKey: "/motor/temp", logType: "Number", visible: true, options: {} },
    rect,
    criticalLimits: { uuid: "tab", unit: "°C", limits: { high: 90 } }
  });
  answer([null, 95]);
  item(menus[0], "Set critical maximum").click!();
  assert.deepEqual(ranges[0], { kind: "limit", range: [null, 90], field: "/motor/temp", unit: "°C", side: "high" });
  assert.deepEqual(sent, [
    { name: "edit-trackside-limits", data: { uuid: "tab", key: "/motor/temp", limits: { low: undefined, high: 95 } } }
  ]);
});

test("Lock Axis locks an unlocked axis to the range it shows", () => {
  const { host, sent, menus } = recordingHost();
  showAxisMenu(host, {
    rect,
    legend: "left",
    lockedRange: null,
    autoUnitGroup: "none",
    autoUnitSelected: null,
    autoUnitDefault: null,
    unitConversion: { autoTarget: null, preset: null },
    filter: LineGraphFilter.None,
    config: LineGraphController_NumericConfig
  });
  assert.equal(item(menus[0], "Edit Range").enabled, false);
  item(menus[0], "Lock Axis").click!();
  item(menus[0], "Integrate").click!();
  assert.deepEqual(
    sent.map((message) => message.data),
    [
      {
        legend: "left",
        lockedRange: [null, null],
        unitConversion: { autoTarget: null, preset: null },
        filter: LineGraphFilter.None
      },
      {
        legend: "left",
        lockedRange: null,
        unitConversion: { autoTarget: null, preset: null },
        filter: LineGraphFilter.Integrate
      }
    ]
  );
});

test("the store merges type memory, keeps recent units and never changes the default preferences", () => {
  const store = memoryStore();
  saveTypeMemory(store, { a: { "/x": { type: "smooth", logType: "Number", options: {} } } });
  saveTypeMemory(store, { a: { "/y": { type: "stepped", logType: "Number", options: {} } } });
  assert.deepEqual(Object.keys((store.read("type-memory") as any).a), ["/x", "/y"]);

  for (let factor = 2; factor <= Units.MAX_RECENT_UNITS + 2; factor++) addRecentUnits(store, { type: null, factor });
  addRecentUnits(store, { type: null, factor: 3 });
  addRecentUnits(store, Units.NoopUnitConversion);
  const recent = readRecentUnits(store).map((preset) => preset.factor);
  assert.equal(recent.length, Units.MAX_RECENT_UNITS);
  assert.equal(recent[0], 3);
  assert.equal(new Set(recent).size, recent.length);

  const defaults = JSON.stringify(DEFAULT_PREFS);
  store.write("prefs", { theme: "dark", liveMode: "mqtt" });
  const prefs = readPreferences(store);
  prefs.mqttConnections["x"] = {} as any;
  assert.equal(prefs.theme, "dark");
  assert.equal(JSON.stringify(DEFAULT_PREFS), defaults);
});

test("both builds' application menus come from one model", () => {
  const sent: string[] = [];
  const commands: string[] = [];
  const context = (platform: "desktop" | "lite"): AppMenuContext => ({
    platform,
    liveSources: [
      { id: "mur", name: "MUR Telemetry", defaultAddress: "", liteCompatible: true },
      { id: "mqtt", name: "MQTT", defaultAddress: "", liteCompatible: true }
    ],
    selectedLiveSource: selectedLiveSourceId(
      [
        { id: "mur", name: "MUR Telemetry", defaultAddress: "", liteCompatible: true },
        { id: "mqtt", name: "MQTT", defaultAddress: "", liteCompatible: true }
      ],
      "unknown"
    ),
    newTabItems: [],
    toHub: ((name: string) => void sent.push(name)) as AppMenuContext["toHub"],
    run: (command) => void commands.push(command),
    selectLiveSource: () => {},
    openLink: () => {}
  });
  const labels = (sections: AppMenuSection[], id: string) =>
    sections
      .find((section) => section.id === id)!
      .items.flatMap((entry) => (entry === "separator" ? [] : [entry.label]));
  const desktop = appMenu(context("desktop"));
  const lite = appMenu(context("lite"));
  // Lite's items are all on desktop too, except Upload Asset and the About title
  for (const id of ["file", "view", "tabs", "help"]) {
    const desktopLabels = labels(desktop, id);
    for (const label of labels(lite, id)) if (label !== "Upload Asset") assert.ok(desktopLabels.includes(label), label);
  }
  assert.equal(item(lite.find((s) => s.id === "file")!.items as MenuEntry[], "Live Source").submenu![0].checked, true);

  const close = liteShortcutItem(lite, { key: "E", shiftKey: false, metaKey: true, ctrlKey: false });
  close!.click!();
  liteShortcutItem(lite, { key: "ArrowRight", shiftKey: false, metaKey: false, ctrlKey: true })!.click!();
  assert.equal(liteShortcutItem(lite, { key: "o", shiftKey: false, metaKey: true, ctrlKey: false }), undefined);
  assert.deepEqual(commands, ["close-tab"]);
  assert.deepEqual(sent, ["move-tab"]);
});

test("a Lite New Tab shortcut is shown only for tabs that have one", () => {
  assert.equal(liteTabShortcut(TabType.LineGraph), "\u2325 G");
  assert.equal(liteTabShortcut(TabType.Trackside), "");
  for (const type of NEW_TAB_TYPES.filter((type) => LITE_COMPATIBLE_TABS.includes(type))) {
    assert.doesNotMatch(liteTabShortcut(type), /^\u2325 ?$/);
  }
});
