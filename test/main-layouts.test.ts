// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LayoutFile, mergeLayoutFiles, parseLayoutFile, singleHubLayout, startHub } from "../src/main/common/layouts";
import { readHubState, readSavedState, saveHubState, writeSavedState } from "../src/main/common/state";
import { MainStore } from "../src/main/common/store";
import { getDefaultLayout } from "../src/shared/DefaultLayouts";
import { HubState } from "../src/shared/HubState";
import { defaultLayoutState } from "../src/shared/LayoutState";
import { DEFAULT_PREFS } from "../src/shared/Preferences";

const hub = (uuid: string): HubState => ({
  sidebar: { width: 300, expanded: [] },
  tabs: {
    selected: 0,
    tabs: [{ type: 1, title: "", controller: null, controllerUUID: uuid, renderer: null, controlsHeight: 200 }]
  }
});

test("desktop and Lite layout files read the same way", () => {
  const lite = parseLayoutFile(JSON.parse(JSON.stringify(singleHubLayout("0.6.0", hub("a")))));
  assert.ok(!("error" in lite));
  assert.deepEqual(lite.hubs[0].state, hub("a"));

  // Older Lite files hold the bare hub state
  const oldLite = parseLayoutFile({ version: "0.5.0", hubs: [hub("b")], satellites: [] });
  assert.ok(!("error" in oldLite));
  assert.deepEqual(oldLite.hubs[0], { state: hub("b") });

  const desktop = parseLayoutFile({
    version: "0.6.0",
    hubs: [{ x: 1, y: 2, width: 800, height: 600, state: hub("c") }],
    satellites: [{ x: 0, y: 0, width: 10, height: 10, uuid: "c", state: { type: 1, visualizer: null } }]
  });
  assert.ok(!("error" in desktop));
  assert.equal(desktop.hubs[0].width, 800);
  assert.equal(desktop.satellites.length, 1);

  assert.match((parseLayoutFile({ layout: [] }) as { error: string }).error, /older format/);
  assert.ok("error" in parseLayoutFile({ hubs: [{ nope: true }] }));
  assert.ok("error" in parseLayoutFile("text"));
});

test("merged layout files keep each pop-out with its hub", () => {
  const first = parseLayoutFile({ version: "1", hubs: [hub("a")], satellites: [] }) as LayoutFile;
  const second = parseLayoutFile({
    version: "1",
    hubs: [hub("x"), hub("y")],
    satellites: [{ x: 0, y: 0, width: 1, height: 1, uuid: "y", state: { type: 1, visualizer: null } }]
  }) as LayoutFile;
  const otherVersion = parseLayoutFile({ version: "2", hubs: [hub("z")] }) as LayoutFile;
  const merged = mergeLayoutFiles(first, [second, otherVersion]);
  assert.equal(merged.hubs.length, 3);
  assert.equal(merged.satellites[0].hubIndex, 2);
});

test("a hub restores its layout before it shows", () => {
  const sent: string[] = [];
  startHub(((name: string) => void sent.push(name)) as Parameters<typeof startHub>[0], {
    version: { platform: "lite", platformRelease: "", platformArch: "", appVersion: "1" },
    preferences: DEFAULT_PREFS,
    typeMemory: null,
    state: hub("a"),
    beforePreferences: () => sent.push("before"),
    afterState: () => sent.push("after")
  });
  assert.deepEqual(sent, ["set-version", "before", "set-preferences", "restore-state", "after", "show-when-ready"]);
});

test("a layout file whose hub lacks a sidebar or its fields is refused, not half restored", () => {
  const noSidebar: Partial<HubState> = { ...hub("a") };
  delete noSidebar.sidebar;
  for (const broken of [
    noSidebar,
    { ...hub("a"), sidebar: { width: "300", expanded: [] } },
    { ...hub("a"), sidebar: { width: 300, expanded: 1 } },
    { ...hub("a"), tabs: { selected: 0 } },
    { ...hub("a"), tabs: { selected: 0, tabs: [null] } }
  ]) {
    assert.ok("error" in parseLayoutFile({ version: "1", hubs: [{ state: broken }], satellites: [] }));
    assert.ok("error" in parseLayoutFile({ version: "1", hubs: [broken], satellites: [] }));
  }
  assert.ok(
    !(
      "error" in
      parseLayoutFile({ version: "1", hubs: [{ state: getDefaultLayout("default")!.state }], satellites: [] })
    )
  );
});

test("a hub saved without its optional fields gets their defaults", () => {
  const { tabs } = hub("a").tabs;
  const sparse = { sidebar: {}, tabs: { tabs } };
  const filled = { sidebar: { width: 300, expanded: [] }, tabs: { selected: 0, tabs } };
  for (const file of [{ hubs: [{ state: sparse }] }, { version: "1", hubs: [sparse], satellites: [] }]) {
    assert.deepEqual((parseLayoutFile(file) as LayoutFile).hubs[0].state, filled);
  }
  const store = memoryStore();
  for (const saved of [sparse, { hubs: [{ state: sparse }], satellites: [] }]) {
    store.write("state", saved);
    assert.deepEqual(readHubState(store), filled);
  }
});

test("a malformed pop-out entry sets the whole saved state aside", () => {
  const store = memoryStore();
  for (const satellites of [[null], [{}], [{ state: null }], null, {}]) {
    store.write("state", { hubs: [{ state: hub("a") }], satellites });
    assert.ok("error" in (readSavedState(store) as object), JSON.stringify(satellites));
  }
});

function memoryStore(): MainStore {
  const values = new Map<string, unknown>();
  return {
    read: (key) => (values.has(key) ? structuredClone(values.get(key)) : null),
    write: (key, value) => void values.set(key, structuredClone(value))
  };
}

test("saved state: desktop's layout file and Lite's bare hub state read back the same way", () => {
  const store = memoryStore();
  assert.equal(readSavedState(store), null);
  assert.equal(readHubState(store), null);

  const bounds = { x: 1, y: 2, width: 800, height: 600 };
  writeSavedState(store, [{ ...bounds, state: hub("b") }], []);
  const saved = readSavedState(store) as LayoutFile;
  assert.deepEqual(saved.hubs[0], { ...bounds, state: hub("b") });

  // Lite keeps the bare state, which other pages read
  saveHubState(store, hub("c"));
  assert.deepEqual(store.read("state"), hub("c"));
  assert.deepEqual(readHubState(store), hub("c"));

  // Anything else is an error for the caller to set aside, and starts a hub with no layout
  store.write("state", { hubs: [{ state: { tabs: {} } }] });
  assert.ok("error" in (readSavedState(store) as object));
  assert.equal(readHubState(store), null);
});

test("a saved hub keeps its layout-level car profile and limits", () => {
  const layout = { car: { ...defaultLayoutState().car, brakeScale: 800 }, channels: { a: { high: 60 } } };
  const parsed = parseLayoutFile(singleHubLayout("", { ...hub("a"), layout }));
  assert.ok(!("error" in parsed));
  assert.deepEqual(parsed.hubs[0].state.layout, layout);
});
