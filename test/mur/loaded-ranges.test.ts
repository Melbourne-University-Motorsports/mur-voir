// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LoadedRanges,
  planDiscard,
  planRequest,
  requestResolution,
  type PlanInput
} from "../../src/hub/dataSources/mur/MURLoadedRanges.ts";

const spans = (ranges: LoadedRanges, path: string) =>
  ranges.get(path).map((range) => [range.start, range.end, range.resolution]);

test("add overrides what it overlaps and merges equal neighbours", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 0, 100, 1);
  ranges.add("a", 40, 60, 0);
  assert.deepEqual(spans(ranges, "a"), [
    [0, 40, 1],
    [40, 60, 0],
    [60, 100, 1]
  ]);
  ranges.add("a", 30, 70, 1);
  assert.deepEqual(spans(ranges, "a"), [[0, 100, 1]]);
  ranges.add("a", 150, 200, 1);
  ranges.add("a", 100, 150, 1);
  assert.deepEqual(spans(ranges, "a"), [[0, 200, 1]]);
});

test("remove cuts ranges and clear forgets everything", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 0, 100, 0);
  ranges.remove("a", 20, 30);
  assert.deepEqual(spans(ranges, "a"), [
    [0, 20, 0],
    [30, 100, 0]
  ]);
  ranges.remove("a", -10, 50);
  assert.deepEqual(spans(ranges, "a"), [[50, 100, 0]]);
  ranges.clear();
  assert.deepEqual(spans(ranges, "a"), []);
});

test("the live stream extends the last full-rate range in place", () => {
  const ranges = new LoadedRanges();
  for (let edge = 10; edge < 20; edge += 0.1) ranges.add("a", 5, edge, 0);
  assert.equal(ranges.get("a").length, 1);
  assert.equal(ranges.get("a")[0].start, 5);
  assert.ok(ranges.get("a")[0].end > 19.8);
});

const base: PlanInput = { visible: [1000, 1100], pixelWidth: 400, paths: ["a"], runStart: 0, liveEdge: 1800 };

test("an unloaded visible range plans one padded request sized to about 2 points per pixel", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 1500, 1800, 0);
  const request = planRequest(ranges, base)!;
  assert.equal(request.start, 950);
  assert.equal(request.end, 1150);
  assert.deepEqual(request.paths, ["a"]);
  // visible 100 s -> 800 points; the window is 2x the visible span
  assert.equal(request.maxPoints, 1600);
  assert.equal(requestResolution(request), 200 / 1600);
});

test("a whole 30 minute run costs about 2000 points per field on a phone", () => {
  const ranges = new LoadedRanges();
  const request = planRequest(ranges, { ...base, visible: [0, 1800], pixelWidth: 390, liveEdge: 1800 })!;
  assert.equal(request.start, 0);
  assert.equal(request.end, 1800);
  assert.ok(request.maxPoints <= 2000, String(request.maxPoints));
});

test("a covered range plans nothing, including after small zooms and scrolls", () => {
  const ranges = new LoadedRanges();
  const first = planRequest(ranges, base)!;
  ranges.add("a", first.start, first.end, requestResolution(first));
  assert.equal(planRequest(ranges, base), null);
  // scroll by 10% and zoom in by 1.5x: no refetch
  assert.equal(planRequest(ranges, { ...base, visible: [1010, 1110] }), null);
  assert.equal(planRequest(ranges, { ...base, visible: [1020, 1086] }), null);
});

test("zooming in past the stored resolution refetches only the visible stretch, zooming out does not", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 0, 1800, 1.8);
  assert.equal(planRequest(ranges, { ...base, visible: [0, 1800] }), null);
  const zoomed = planRequest(ranges, { ...base, visible: [1000, 1060] })!;
  assert.equal(zoomed.start, 970);
  assert.equal(zoomed.end, 1090);
  assert.equal(planRequest(ranges, { ...base, visible: [1000, 1060], liveEdge: 1800 })!.maxPoints, 800 * 2);
  ranges.add("a", zoomed.start, zoomed.end, 0);
  assert.equal(planRequest(ranges, { ...base, visible: [1000, 1060] }), null);
  // zoomed back out: finer data is good enough
  assert.equal(planRequest(ranges, { ...base, visible: [0, 1800] }), null);
});

test("paths are merged into one request over the union of their missing stretches", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 950, 1150, 0);
  ranges.add("b", 1050, 1150, 0);
  const request = planRequest(ranges, { ...base, paths: ["a", "b"] })!;
  assert.equal(request.start, 950);
  assert.equal(request.end, 1050);
  assert.deepEqual(request.paths, ["a", "b"]);
});

test("a batch reply changes only holes and coarser intervals, preserving finer boundary samples", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 1, 2, 0);
  ranges.add("a", 3, 4, 2);
  ranges.add("a", 5, 6, 1);
  assert.deepEqual(ranges.getReplaceable("a", 0, 5, 1), [
    { start: 0, end: 1, excludeStart: false, excludeEnd: true },
    { start: 2, end: 5, excludeStart: true, excludeEnd: true }
  ]);
});

test("the request is clamped to the run start and the live edge, and padding alone does not trigger", () => {
  const ranges = new LoadedRanges();
  const request = planRequest(ranges, { ...base, visible: [10, 110], runStart: 0, liveEdge: 120 })!;
  assert.equal(request.start, 0);
  assert.equal(request.end, 120);
  ranges.add("a", 20, 100, 0);
  // visible fully loaded; only the padding is missing
  assert.equal(planRequest(ranges, { ...base, visible: [30, 90], runStart: 0, liveEdge: 120 }), null);
  assert.equal(planRequest(ranges, { ...base, visible: [-50, -10] }), null);
  assert.equal(planRequest(ranges, { ...base, paths: [] }), null);
});

test("discard without a run is today's rule", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 0, 3000, 0);
  assert.deepEqual(planDiscard({ ranges, runStart: null, liveEdge: 3000, liveDiscard: 1200, visible: null }), {
    clearBefore: 1800,
    evict: []
  });
  assert.deepEqual(planDiscard({ ranges, runStart: null, liveEdge: 3000, liveDiscard: -1, visible: null }), {
    clearBefore: null,
    evict: []
  });
});

test("discard with a run keeps the live window and the visible range, evicts the rest", () => {
  const ranges = new LoadedRanges();
  ranges.addAll(["a", "b"], 100, 3000, 0);
  const plan = planDiscard({ ranges, runStart: 100, liveEdge: 3000, liveDiscard: 1200, visible: [500, 600] });
  assert.equal(plan.clearBefore, 100);
  assert.deepEqual(plan.evict, [
    { start: 100, end: 450, excludeEnd: true, paths: ["a", "b"] },
    { start: 650, end: 1800, excludeStart: true, excludeEnd: true, paths: ["a", "b"] }
  ]);
  // scrolling elsewhere keeps the new place and evicts the old one
  const second = planDiscard({ ranges, runStart: 100, liveEdge: 3000, liveDiscard: 1200, visible: [1000, 1100] });
  assert.deepEqual(
    second.evict.map((e) => [e.start, e.end]),
    [
      [100, 950],
      [1150, 1800]
    ]
  );
});

test("discard evicts short cached views once they are fully offscreen", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 20, 80, 0);
  ranges.add("a", 120, 180, 0);
  assert.deepEqual(planDiscard({ ranges, runStart: 0, liveEdge: 3000, liveDiscard: 1200, visible: [135, 165] }).evict, [
    { start: 20, end: 80, paths: ["a"] }
  ]);
});

test("discard keeps everything inside the run with liveDiscard -1 and ignores slivers", () => {
  const ranges = new LoadedRanges();
  ranges.add("a", 100, 3000, 0);
  assert.deepEqual(planDiscard({ ranges, runStart: 100, liveEdge: 3000, liveDiscard: -1, visible: null }), {
    clearBefore: 100,
    evict: []
  });
  const rolling = new LoadedRanges();
  rolling.add("a", 1795, 3000, 0);
  assert.deepEqual(
    planDiscard({ ranges: rolling, runStart: 100, liveEdge: 3000, liveDiscard: 1200, visible: null }).evict,
    []
  );
});
