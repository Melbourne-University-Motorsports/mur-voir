// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { GridPosition, GridState } from "../src/shared/HubState";
import TabType, { filterRestorableTabs } from "../src/shared/TabType";

type Tab = { type: TabType; controllerUUID: string; grid?: GridPosition };

const tab = (controllerUUID: string, type = TabType.LineGraph): Tab => ({ type, controllerUUID });
const cell = (id: string, col: number, row = 0, colSpan = 1, type = TabType.LineGraph): Tab => ({
  ...tab(id, type),
  grid: { id: "g", col, row, colSpan, rowSpan: 1 }
});
const state = (changes: Partial<GridState> = {}): GridState => ({
  id: "g",
  columns: [0.5, 0.5],
  rows: [0.5, 0.5],
  focused: "b",
  fullScreen: null,
  ...changes
});
const ids = (tabs: Tab[]) => tabs.map((tab) => tab.controllerUUID);
const documentation = tab("docs", TabType.Documentation);

test("a saved grid comes out contiguous and in reading order, with the same view selected", () => {
  const saved = [documentation, cell("c", 0, 1, 2), tab("single"), cell("b", 1), cell("a", 0)];
  const restored = filterRestorableTabs(saved, 3, [state({ title: "Pit wall" })]);
  assert.deepEqual(ids(restored.tabs), ["docs", "a", "b", "c", "single"]);
  assert.equal(restored.selected, 2);
  assert.deepEqual(restored.grids, [state({ title: "Pit wall" })]);
});

test("layouts without grids load unchanged", () => {
  const saved = [documentation, tab("a"), tab("b")];
  const restored = filterRestorableTabs(saved, 2);
  assert.equal(restored.selected, 2);
  assert.deepEqual(restored, { tabs: saved, selected: 2 });
});

test("dropping a view from a grid fills its space like closing it", () => {
  const saved = [cell("a", 0), cell("b", 1), cell("c", 0, 1, 2, 3 as TabType)];
  const restored = filterRestorableTabs(saved, 2, [state({ fullScreen: "c", focused: "c" })]);
  assert.deepEqual(
    restored.tabs.map((tab) => tab.grid),
    [
      { id: "g", col: 0, row: 0, colSpan: 1, rowSpan: 1 },
      { id: "g", col: 1, row: 0, colSpan: 1, rowSpan: 1 }
    ]
  );
  assert.deepEqual(restored.grids, [state({ rows: [1], focused: "a" })]);
  assert.equal(restored.selected, 1);
});

test("a grid left with one view becomes an ordinary tab", () => {
  const restored = filterRestorableTabs([cell("a", 0, 0, 2), cell("b", 0, 1, 2, 3 as TabType)], 0, [state()]);
  assert.deepEqual(restored, { tabs: [tab("a")], selected: 0 });
});

test("a type that opens once is restored once, and its grid fills the gap", () => {
  const saved = [tab("a", TabType.Metadata), cell("b", 0), cell("c", 1, 0, 1, TabType.Metadata)];
  const restored = filterRestorableTabs(saved, 2, [state({ rows: [1] })]);
  assert.deepEqual(restored, { tabs: [saved[0], tab("b")], selected: 1 });
});

test("a full screen view is the focused view", () => {
  const saved = [cell("a", 0, 0, 2), cell("b", 0, 1, 2)];
  const restored = filterRestorableTabs(saved, 0, [state({ focused: "a", fullScreen: "b" })]);
  assert.equal(restored.grids![0].focused, "b");
});

test("invalid grids load as separate tabs without throwing", () => {
  const pair = () => [cell("a", 0, 0), cell("b", 1, 0)];
  const flat = state({ rows: [1] });
  const cases: [Tab[], unknown][] = [
    [[cell("a", 0), cell("b", 0)], [flat]], // overlap
    [[cell("a", 0), cell("b", 1)], [state()]], // gap
    [Array.from({ length: 7 }, (_, i) => cell(String(i), i % 3, Math.floor(i / 3))), [state()]],
    [pair(), undefined],
    [pair(), "grids"],
    [pair(), [null]],
    [pair(), [flat, flat]],
    [pair(), [state({ columns: undefined })]],
    [[cell("a", 0), cell("a", 1)], [flat]],
    [[cell("a", 0), cell("b", 1, 0, 1, TabType.Documentation)], [flat]],
    [[{ ...tab("a"), grid: null as unknown as GridPosition }, cell("b", 1)], [flat]]
  ];
  for (const [saved, grids] of cases) {
    const restored = filterRestorableTabs(saved, 0, grids);
    assert.equal(restored.grids, undefined);
    assert.deepEqual(ids(restored.tabs), ids(saved));
    assert.ok(restored.tabs.every((tab) => !tab.grid));
  }
});
