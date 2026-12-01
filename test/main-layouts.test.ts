// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LayoutFile, mergeLayoutFiles, parseLayoutFile, singleHubLayout, startHub } from "../src/main/common/layouts";
import { HubState } from "../src/shared/HubState";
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

test("a hub restores its layout before it shows", async () => {
  const sent: string[] = [];
  await startHub(((name: string) => void sent.push(name)) as Parameters<typeof startHub>[0], {
    version: { platform: "lite", platformRelease: "", platformArch: "", appVersion: "1" },
    preferences: DEFAULT_PREFS,
    assets: { field2ds: [], loadFailures: [] },
    typeMemory: null,
    state: hub("a"),
    beforePreferences: () => sent.push("before"),
    afterState: () => sent.push("after")
  });
  assert.deepEqual(sent, [
    "set-version",
    "before",
    "set-preferences",
    "set-assets",
    "restore-state",
    "after",
    "show-when-ready"
  ]);
});
