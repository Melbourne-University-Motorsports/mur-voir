// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { HUB_TABS } from "../src/hub/TabRegistry";
import Tabs from "../src/hub/Tabs";
import { SATELLITE_TABS } from "../src/shared/SatelliteTabs";
import TabType, {
  controlsTemplateId,
  getAllTabTypes,
  getNewTabDescriptors,
  rendererTemplateId,
  TAB_DESCRIPTORS
} from "../src/shared/TabType";
import { TracksideTile } from "../src/shared/Trackside";
import { TracksideRendererCommand } from "../src/shared/renderers/TracksideRenderer";

const enumTypes = Object.values(TabType).filter((value) => typeof value === "number") as TabType[];
const ids = (file: string) => new Set([...fs.readFileSync(file, "utf8").matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

test("every tab type has one descriptor, hub and satellite factories, and templates", () => {
  const hubIds = ids("www/hub.html");
  const satelliteIds = ids("www/satellite.html");
  assert.deepEqual([...getAllTabTypes()].sort(), [...enumTypes].sort());
  for (const type of enumTypes) {
    const name = TabType[type];
    assert.equal(TAB_DESCRIPTORS.filter((descriptor) => descriptor.type === type).length, 1, name + " descriptor");
    assert.equal(typeof HUB_TABS[type]?.create, "function", name + " hub factory");
    assert.equal(typeof SATELLITE_TABS[type]?.createRenderer, "function", name + " satellite factory");
    assert.ok(hubIds.has(controlsTemplateId(type)), name + " hub controls template");
    assert.ok(hubIds.has(rendererTemplateId(type)), name + " hub renderer template");
    assert.ok(satelliteIds.has(rendererTemplateId(type)), name + " satellite renderer template");
  }
  for (const key of Object.keys(HUB_TABS)) assert.ok(enumTypes.includes(Number(key)), "hub entry " + key);
  for (const key of Object.keys(SATELLITE_TABS)) assert.ok(enumTypes.includes(Number(key)), "satellite entry " + key);
});

test("New Tab accelerators are single unique letters", () => {
  const letters = TAB_DESCRIPTORS.map((descriptor) => descriptor.accelerator).filter((letter) => letter !== "");
  for (const letter of letters) assert.match(letter, /^[A-Z]$/);
  assert.equal(new Set(letters).size, letters.length, "duplicate accelerator: " + letters.join(", "));
});

test("one home tab, one phone default, and the New Tab menus keep their order", () => {
  assert.deepEqual(
    TAB_DESCRIPTORS.filter((descriptor) => descriptor.home).map((descriptor) => descriptor.type),
    [TabType.Documentation]
  );
  assert.deepEqual(
    TAB_DESCRIPTORS.filter((descriptor) => descriptor.phoneDefault).map((descriptor) => descriptor.type),
    [TabType.Trackside]
  );
  assert.deepEqual(
    getNewTabDescriptors().map((descriptor) => descriptor.type),
    [1, 13, 4, 6, 5, 7, 15, 18, 11, 16, 17, 12]
  );
  // Every tab type in the menu is in Lite's menu too
  assert.deepEqual(
    getNewTabDescriptors(true).map((descriptor) => descriptor.type),
    [1, 13, 4, 6, 5, 7, 15, 18, 11, 16, 17, 12]
  );
});

const tile = (text: string): TracksideTile => ({
  label: "Pack",
  text,
  unit: "V",
  state: "",
  severity: 0 as TracksideTile["severity"],
  freshness: null
});

test("Trackside satellites get the whole command, then patches against the revision they drew", () => {
  const previousWindow = globalThis.window;
  const sent: any[] = [];
  (globalThis as any).window = { sendHubMessage: (name: string, data: unknown) => sent.push({ name, data }) };
  try {
    const tabs = Object.assign(Object.create(Tabs.prototype), {
      activeSatellites: ["uuid", "table"],
      satellitePending: new Map(),
      satelliteSends: new Map(),
      satelliteSendFailures: new Set(),
      satelliteSend: { request: () => {} },
      satelliteRevision: 0,
      SATELLITE_SESSION: "s"
    });
    const encoding = SATELLITE_TABS[TabType.Trackside].encoding;
    const send = (command: TracksideRendererCommand, title = "Trackside") => {
      tabs.sendSatelliteCommand("uuid", command, title, encoding);
      tabs.flushSatelliteCommands(); // The satellite send task, which paces sends
    };
    const first: TracksideRendererCommand = { tiles: [tile("1"), tile("2")], message: "", graph: null };
    send(first);
    assert.deepEqual(sent.at(-1), {
      name: "update-satellite",
      data: { uuid: "uuid", title: "Trackside", revision: "s:1", command: first }
    });
    const second = { ...first, tiles: [first.tiles[0], tile("3")] };
    send(second);
    assert.deepEqual(sent.at(-1).data, {
      uuid: "uuid",
      title: "Trackside",
      revision: "s:2",
      patch: { tiles: [[1, tile("3")]] },
      baseRevision: "s:1"
    });
    assert.deepEqual(encoding!.apply(first, sent.at(-1).data.patch), second);
    // An equal command sends nothing, and a different tile count sends the whole command
    send({ ...second, tiles: [...second.tiles] });
    assert.equal(sent.length, 2);
    const third = { ...second, tiles: [tile("4")] };
    send(third);
    assert.deepEqual(sent.at(-1).data, { uuid: "uuid", title: "Trackside", revision: "s:3", command: third });

    // Tabs without an encoding send changed commands whole
    tabs.sendSatelliteCommand("table", { rows: [1] }, "Table", undefined);
    tabs.flushSatelliteCommands();
    tabs.sendSatelliteCommand("table", { rows: [1] }, "Table", undefined);
    tabs.flushSatelliteCommands();
    assert.equal(sent.filter(({ data }) => data.uuid === "table").length, 1);
    assert.deepEqual(sent.at(-1).data.command, { rows: [1] });
  } finally {
    globalThis.window = previousWindow;
  }
});
