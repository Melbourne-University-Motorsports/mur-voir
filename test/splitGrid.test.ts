// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addEdge,
  collapse,
  place,
  readingOrder,
  rect,
  refusal,
  remove,
  single,
  splitBorrow,
  splitInPlace,
  swap,
  validate,
  type Grid,
  type GridView
} from "../src/hub/splitGrid";

const area = { w: 1200, h: 600 };
const view = (id: string, col: number, row = 0, colSpan = 1, rowSpan = 1): GridView => ({
  id,
  col,
  row,
  colSpan,
  rowSpan
});
const grid = (columns: number[], rows: number[], ...views: GridView[]): Grid => ({ columns, rows, views });

test("splitting one track halves it in place without moving other views", () => {
  const original = grid([0.6, 0.4], [0.5, 0.5], view("a", 0), view("b", 1), view("c", 0, 1, 2));
  const result = splitInPlace(original, "a", "left", { id: "new" });
  assert.equal(result.how, "cut");
  assert.deepEqual(result.grid.columns, [0.3, 0.3, 0.4]);
  assert.deepEqual(readingOrder(result.grid), [view("new", 0), view("a", 1), view("b", 2), view("c", 0, 1, 3)]);
  assert.deepEqual(rect(result.grid, result.grid.views[2], area), { x: 0, y: 300, w: 1200, h: 300 });
  assert.deepEqual(rect(result.grid, result.grid.views[1], area), { x: 720, y: 0, w: 480, h: 300 });
  assert.deepEqual(original.views[2], view("c", 0, 1, 2));
});

test("splits a two-track view at its existing line and gives the drop side one third on a tie", () => {
  const two = grid([0.4, 0.6], [1], view("a", 0, 0, 2));
  assert.deepEqual(splitInPlace(two, "a", "right", { id: "b" }), {
    how: "line",
    grid: grid([0.4, 0.6], [1], view("a", 0), view("b", 1))
  });
  const sizes = [1 / 3, 1 / 3, 1 / 3];
  const three = grid(sizes, [1], view("a", 0, 0, 3));
  assert.deepEqual(
    splitInPlace(three, "a", "right", { id: "b" }).grid,
    grid(sizes, [1], view("a", 0, 0, 2), view("b", 2))
  );
  assert.deepEqual(
    splitInPlace(three, "a", "left", { id: "b" }).grid,
    grid(sizes, [1], view("a", 1, 0, 2), view("b", 0))
  );
  const uneven = grid([0.1, 0.4, 0.5], [1], view("a", 0, 0, 3));
  assert.deepEqual(splitInPlace(uneven, "a", "left", { id: "b" }).grid.views[1], view("b", 0, 0, 2));
});

test("borrows a whole track when cutting the target would make a fourth track", () => {
  const original = grid([0.25, 0.25, 0.5], [0.5, 0.5], view("a", 0), view("b", 1, 0, 2), view("c", 0, 1, 3));
  const result = place(original, { kind: "split", targetId: "a", side: "right", view: { id: "new" } }, area);
  assert.ok("grid" in result);
  assert.equal(result.how, "borrow");
  assert.deepEqual(result.from, ["b"]);
  assert.deepEqual(
    result.grid,
    grid(original.columns, original.rows, view("a", 0), view("b", 2), view("c", 0, 1, 3), view("new", 1))
  );
});

test("borrows half of the adjacent track when the target would become too small", () => {
  const original = grid([0.7, 0.3], [1], view("b", 0), view("a", 1));
  const result = place(original, { kind: "split", targetId: "a", side: "left", view: { id: "new" } }, area);
  assert.ok("grid" in result);
  assert.equal(result.how, "borrow");
  assert.deepEqual(result.grid, grid([0.35, 0.35, 0.3], [1], view("b", 0), view("a", 2), view("new", 1)));
  const overhang = grid([0.3, 0.7], [0.5, 0.5], view("a", 0), view("c", 0, 1), view("b", 1, 0, 1, 2));
  assert.equal(splitBorrow(overhang, "a", "right", { id: "new" }), null);
});

test("edge rows and columns get an equal share and shrink existing tracks proportionally", () => {
  const original = grid([0.75, 0.25], [1], view("a", 0), view("b", 1));
  assert.deepEqual(
    addEdge(original, "left", { id: "c" }).grid,
    grid([1 / 3, 0.5, 1 / 6], [1], view("a", 1), view("b", 2), view("c", 0))
  );
  assert.deepEqual(
    addEdge(original, "bottom", { id: "c" }).grid,
    grid(original.columns, [0.5, 0.5], view("a", 0), view("b", 1), view("c", 0, 1, 2))
  );
});

test("reports each drop refusal and applies the size limit in both axes", () => {
  const cells = Array.from({ length: 6 }, (_, i) => view(String(i), i % 3, Math.floor(i / 3)));
  const thirds = [1 / 3, 1 / 3, 1 / 3];
  assert.deepEqual(
    place(grid(thirds, [0.5, 0.5], ...cells), { kind: "edge", side: "top", view: { id: "new" } }, area),
    { refuse: "Up to 6 views" }
  );
  assert.deepEqual(
    place(
      grid(thirds, [1], ...cells.slice(0, 3)),
      { kind: "split", targetId: "0", side: "left", view: { id: "new" } },
      area
    ),
    { refuse: "Up to 3 columns" }
  );
  assert.deepEqual(
    place(
      grid([1], thirds, view("a", 0), view("b", 0, 1), view("c", 0, 2)),
      { kind: "edge", side: "bottom", view: { id: "new" } },
      area
    ),
    { refuse: "Up to 3 rows" }
  );
  assert.deepEqual(
    place(single({ id: "a" }), { kind: "split", targetId: "a", side: "top", view: { id: "new" } }, { w: 1200, h: 260 }),
    { refuse: "Window too small" }
  );
  assert.equal(refusal(grid([0.5, 0.5], [1], view("a", 0), view("b", 1)), { w: 399, h: 140 }), null);
  assert.equal(refusal(grid([0.5, 0.5], [1], view("a", 0), view("b", 1)), { w: 398, h: 140 }), "Window too small");
});

test("fills from the left, top, right or bottom in that order", () => {
  const original = grid([0.4, 0.6], [0.6, 0.4], view("a", 0), view("b", 1), view("c", 0, 1), view("d", 1, 1));
  for (const [removed, expanded] of [
    ["a", view("b", 0, 0, 2)],
    ["b", view("a", 0, 0, 2)],
    ["c", view("a", 0, 0, 1, 2)],
    ["d", view("c", 0, 1, 2)]
  ] as const) {
    const result = remove(original, removed);
    assert.equal(
      result.views.some(({ id }) => id === removed),
      false
    );
    assert.deepEqual(
      result.views.find(({ id }) => id === expanded.id),
      expanded
    );
    assert.ok(validate(result));
  }
  const bottom = grid([0.4, 0.6], [0.6, 0.4], view("a", 0), view("b", 1, 0, 1, 2), view("c", 0, 1));
  assert.deepEqual(remove(bottom, "a"), grid(bottom.columns, [1], view("b", 1), view("c", 0)));
});

test("fills a spanning view from multiple neighbours and collapses lines without moving the other tracks", () => {
  const original = grid(
    [0.25, 0.25, 0.5],
    [0.4, 0.6],
    view("a", 0),
    view("b", 0, 1),
    view("c", 1, 0, 1, 2),
    view("d", 2, 0, 1, 2)
  );
  assert.deepEqual(
    remove(original, "c"),
    grid([0.5, 0.5], original.rows, view("a", 0), view("b", 0, 1), view("d", 1, 0, 1, 2))
  );
  assert.deepEqual(
    collapse(grid([0.25, 0.25, 0.5], [1], view("a", 0, 0, 2), view("b", 2))),
    grid([0.5, 0.5], [1], view("a", 0), view("b", 1))
  );
  assert.deepEqual(remove(grid([0.4, 0.6], [1], view("a", 0), view("b", 1)), "a"), single({ id: "b" }));
});

test("swaps spans and reads left to right by row", () => {
  const original = grid([0.5, 0.5], [0.5, 0.5], view("c", 1, 1), view("b", 1), view("a", 0, 0, 1, 2));
  const swapped = swap(original, "a", "c");
  assert.deepEqual(readingOrder(swapped), [view("c", 0, 0, 1, 2), view("b", 1), view("a", 1, 1)]);
  const result = place(original, { kind: "swap", targetId: "c", movedId: "a" }, area);
  assert.deepEqual(result, { grid: swapped, shown: swapped, how: "swap", previewId: "a" });
});

test("moving previews the drop before removing the old view and tests limits after removal", () => {
  const original = grid([0.25, 0.25, 0.5], [1], view("a", 0), view("b", 1), view("c", 2));
  const result = place(original, { kind: "edge", side: "right", view: { id: "a" }, movedId: "a" }, area);
  assert.ok("grid" in result);
  assert.deepEqual(rect(result.shown, result.shown.views.find(({ id }) => id === result.previewId)!, area), {
    x: 900,
    y: 0,
    w: 300,
    h: 600
  });
  assert.deepEqual(result.grid, grid([0.375, 0.375, 0.25], [1], view("b", 0), view("c", 1), view("a", 2)));
});

test("repairs positive fractions and rejects invalid geometry and sizes", () => {
  const original = grid([2, 6], [4], view("a", 0), view("b", 1));
  assert.deepEqual(validate(original), grid([0.25, 0.75], [1], view("a", 0), view("b", 1)));
  assert.deepEqual(original.columns, [2, 6]);
  for (const invalid of [
    grid([0.5, 0.5], [1], view("a", 0), view("b", 0)),
    grid([0.5, 0.5], [1], view("a", 1)),
    grid([1], [1], view("a", 0, 0, 2)),
    grid([1], [1], view("a", 0.5)),
    grid([1], [1], view("a", 0, 0, 0)),
    grid([0.5, 0.5], [1], view("a", 0), view("a", 1)),
    grid([1, 0], [1], view("a", 0), view("b", 1)),
    grid([NaN], [1], view("a", 0)),
    grid([Infinity], [1], view("a", 0)),
    grid([1, 1, 1, 1], [1], view("a", 0, 0, 4)),
    grid([1], [1, 1, 1, 1], view("a", 0, 0, 1, 4)),
    grid([1, 1, 1], [1, 1, 1], ...Array.from({ length: 7 }, (_, i) => view(String(i), i % 3, Math.floor(i / 3)))),
    { columns: "bad", rows: [1], views: [null] },
    { columns: [1], rows: [1], views: [null] },
    null
  ]) {
    assert.equal(validate(invalid), null);
  }
});

test("removing the centre of a pinwheel still fills the grid", () => {
  const thirds = [1 / 3, 1 / 3, 1 / 3];
  const clockwise = grid(
    thirds,
    thirds,
    view("a", 0, 0, 2),
    view("b", 2, 0, 1, 2),
    view("d", 0, 1, 1, 2),
    view("centre", 1, 1),
    view("c", 1, 2, 2)
  );
  const anticlockwise = grid(
    thirds,
    thirds,
    view("a", 0, 0, 1, 2),
    view("b", 1, 0, 2),
    view("centre", 1, 1),
    view("c", 2, 1, 1, 2),
    view("d", 0, 2, 2)
  );
  for (const pinwheel of [clockwise, anticlockwise]) {
    assert.ok(validate(pinwheel));
    const result = remove(pinwheel, "centre");
    assert.equal(result.views.length, 4);
    assert.ok(validate(result));
  }
});

test("every grid that drops and closes can reach stays a valid tiling", () => {
  const sides = ["left", "top", "right", "bottom"] as const;
  const shape = (g: Grid) =>
    `${g.columns.length}x${g.rows.length}:` +
    readingOrder(g)
      .map((v) => [v.col, v.row, v.colSpan, v.rowSpan].join(""))
      .join();
  const seen = new Set<string>();
  const queue: Grid[] = [];
  const visit = (g: Grid) => {
    assert.ok(validate(g), shape(g));
    const named = { ...g, views: readingOrder(g).map((v, i) => ({ ...v, id: "v" + i })) };
    if (seen.has(shape(named))) return;
    seen.add(shape(named));
    queue.push(named);
  };
  const drop = (g: Grid, operation: Parameters<typeof place>[1]) => {
    const result = place(g, operation);
    if ("grid" in result) visit(result.grid);
  };
  visit(single({ id: "v0" }));
  for (let current = queue.pop(); current; current = queue.pop()) {
    const ids = current.views.map(({ id }) => id);
    for (const side of sides) {
      drop(current, { kind: "edge", side, view: { id: "new" } });
      for (const targetId of ids) drop(current, { kind: "split", targetId, side, view: { id: "new" } });
      if (ids.length === 1) continue;
      for (const movedId of ids) {
        drop(current, { kind: "edge", side, view: { id: movedId }, movedId });
        for (const targetId of ids) {
          if (targetId !== movedId) drop(current, { kind: "split", targetId, side, view: { id: movedId }, movedId });
        }
      }
    }
    if (ids.length > 1) for (const id of ids) visit(remove(current, id));
  }
  assert.ok(seen.size > 100);
});

test("repair drops lines that separate nothing", () => {
  assert.deepEqual(
    validate(grid([0.25, 0.75], [0.5, 0.5], view("a", 0, 0, 2), view("b", 0, 1, 2))),
    grid([1], [0.5, 0.5], view("a", 0), view("b", 0, 1))
  );
});
