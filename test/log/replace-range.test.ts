// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeValue } from "../../src/hub/dataSources/mur/MURLogAdapter";
import Log from "../../src/shared/log/Log";
import LoggableType from "../../src/shared/log/LoggableType";
import { TraceGapCache } from "../../src/shared/TraceGaps";

function series(log: Log, key: string, from: number, to: number, step: number, value: (t: number) => number) {
  for (let t = from; t <= to + 1e-9; t += step) log.putNumber(key, Math.round(t * 1000) / 1000, value(t), true);
}
const pairs = (log: Log, key: string, start = -Infinity, end = Infinity) => {
  const set = log.getNumber(key, start, end)!;
  return set.timestamps.map((t, i) => [t, set.values[i]]);
};

test("replaceRange swaps samples inside the range and keeps the rest", () => {
  const log = new Log();
  series(log, "/a", 0, 10, 1, (t) => t);
  const staging = new Log(false);
  series(staging, "/a", 3, 6, 1, (t) => t * 10);
  const before = log.getHistoryVersion("/a");
  const field = log.getField("/a")!;
  const dataVersion = field.getDataVersion();
  log.replaceRange(staging, 3, 6, ["/a"]);
  assert.deepEqual(
    pairs(log, "/a").map(([t]) => t),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );
  assert.deepEqual(
    pairs(log, "/a").map(([, v]) => v),
    [0, 1, 2, 30, 40, 50, 60, 7, 8, 9, 10]
  );
  assert.ok(log.getHistoryVersion("/a") > before);
  assert.ok(field.getDataVersion() > dataVersion);
  // number arrivals are replaced over the same range
  assert.equal(field.getNumberArrivals()!.historyVersion, 1);
  assert.deepEqual(field.getNumberArrivals()!.field.getTimestamps(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("replaceRange with a different sample count shifts the tail and keeps order", () => {
  const log = new Log();
  series(log, "/a", 0, 10, 1, (t) => t);
  const staging = new Log(false);
  series(staging, "/a", 4, 5, 0.25, (t) => -t);
  log.replaceRange(staging, 3.5, 5.5, ["/a"]);
  const timestamps = pairs(log, "/a").map(([t]) => t);
  assert.deepEqual(timestamps, [0, 1, 2, 3, 4, 4.25, 4.5, 4.75, 5, 6, 7, 8, 9, 10]);
});

test("an empty staging log clears the range and the held value stays correct", () => {
  const log = new Log();
  series(log, "/a", 0, 10, 1, (t) => t);
  log.replaceRange(new Log(false), 3, 6, ["/a"]);
  assert.deepEqual(
    pairs(log, "/a").map(([t]) => t),
    [0, 1, 2, 7, 8, 9, 10]
  );
  assert.equal(log.getField("/a")!.getNumberAt(5), 2);
  assert.equal(log.getField("/a")!.getNumberAt(7), 7);
  assert.deepEqual(log.getTimestampRange(), [0, 10]);
});

test("a first new sample equal to the held value is coalesced", () => {
  const log = new Log();
  log.putNumber("/a", 0, 5, true);
  log.putNumber("/a", 10, 9, true);
  const staging = new Log(false);
  staging.putNumber("/a", 2, 5, true);
  staging.putNumber("/a", 4, 6, true);
  log.replaceRange(staging, 1, 5, ["/a"]);
  assert.deepEqual(pairs(log, "/a"), [
    [0, 5],
    [4, 6],
    [10, 9]
  ]);
  // arrivals keep the cadence regardless
  assert.deepEqual(log.getField("/a")!.getNumberArrivals()!.field.getTimestamps(), [0, 2, 4, 10]);
});

test("the timeline range never shrinks and grows for samples outside it", () => {
  const log = new Log();
  series(log, "/a", 10, 20, 1, (t) => t);
  log.updateRangeWithTimestamp(0);
  log.replaceRange(new Log(false), 10, 20, ["/a"]);
  assert.deepEqual(log.getTimestampRange(), [0, 20]);
  const staging = new Log(false);
  series(staging, "/a", 12, 30, 6, (t) => t);
  log.replaceRange(staging, 12, 30, ["/a"]);
  assert.deepEqual(log.getTimestampRange(), [0, 30]);
});

test("fields only in the staging log are created with type and metadata; children follow their parent key", () => {
  const log = new Log();
  const descriptor: any = { path: "imu/accel", type: "vector3" };
  const staging = new Log(false);
  writeValue(staging, descriptor, 5, { x: 1, y: 2, z: 3 });
  writeValue(staging, descriptor, 6, { x: 4, y: 2, z: 3 });
  staging.setMetadataString("/imu/accel/x", "{}");
  writeValue(log, descriptor, 1, { x: 0, y: 0, z: 0 });
  writeValue(log, descriptor, 8, { x: 9, y: 9, z: 9 });
  log.replaceRange(staging, 4, 7, ["/imu/accel"]);
  assert.deepEqual(pairs(log, "/imu/accel/x"), [
    [1, 0],
    [5, 1],
    [6, 4],
    [8, 9]
  ]);
  assert.equal(log.getStructuredType("/imu/accel"), "Translation3d");
  assert.equal(log.isGeneratedParent("/imu/accel"), true);
  // a field that did not exist yet
  const fresh = new Log();
  fresh.updateRangeWithTimestamp(0);
  fresh.replaceRange(staging, 4, 7, ["/imu/accel"]);
  assert.deepEqual(pairs(fresh, "/imu/accel/y"), [[5, 2]]);
  assert.equal(fresh.getType("/imu/accel/y"), LoggableType.Number);
  // unrelated keys are untouched
  fresh.putNumber("/imu/accelerometer", 5, 1);
  fresh.replaceRange(new Log(false), 0, 100, ["/imu/accel"]);
  assert.equal(pairs(fresh, "/imu/accelerometer").length, 1);
  assert.equal(pairs(fresh, "/imu/accel/x").length, 0);
});

test("string fields keep lazy values and bump the striping reference when the front changes", () => {
  const log = new Log();
  log.putString("/s", 0, "a");
  log.putString("/s", 1, "b");
  log.putString("/s", 2, "c");
  const staging = new Log(false);
  staging.putLazyString("/s", 0.5, () => "lazy");
  const reference = log.getStripingReference("/s");
  log.replaceRange(staging, 0, 1.5, ["/s"]);
  assert.deepEqual(log.getString("/s", -Infinity, Infinity)!.values, ["lazy", "c"]);
  assert.notEqual(log.getStripingReference("/s"), reference);
});

test("line graph gap caches see the replaced samples", () => {
  const log = new Log();
  series(log, "/a", 0, 100, 0.1, (t) => t);
  const cache = new TraceGapCache();
  assert.deepEqual(cache.update(log, "/a", 100), []);
  log.replaceRange(new Log(false), 40, 60, ["/a"]);
  const gaps = cache.update(log, "/a", 100)!;
  assert.equal(gaps.length, 1);
  assert.ok(gaps[0].t0 < 40.1 && gaps[0].t1 > 59.9);
});

test("replacing 2000 samples inside a 200k-sample field retains the tail", () => {
  const log = new Log();
  const field = "/big";
  for (let i = 0; i < 200_000; i++) log.putNumber(field, i * 0.01, i, true);
  const staging = new Log(false);
  for (let i = 0; i < 2000; i++) staging.putNumber(field, 1000 + i * 0.005, -i - 1, true);
  log.replaceRange(staging, 1000, 1010, [field]);
  const sample = log.getNumber(field, 1000, 1000.0051)!;
  assert.ok(sample.values.includes(-2));
  assert.equal(log.getField(field)!.getTimestampCount(), 200_000 - 1001 + 2000);
});

test("replacing or evicting a compressed value preserves its first retained arrival", () => {
  const log = new Log();
  for (const [time, value] of [
    [0, 0],
    [5, 1],
    [7, 1],
    [10, 2]
  ])
    log.putNumber("/a", time, value, true);
  const staging = new Log(false);
  staging.putNumber("/a", 5, 3, true);
  log.replaceRange(staging, 4, 6, ["/a"]);
  assert.equal(log.getField("/a")!.getNumberAt(7), 1);
  log.replaceRange(new Log(false), 0, 7, ["/a"], { excludeEnd: true });
  assert.deepEqual(pairs(log, "/a"), [
    [7, 1],
    [10, 2]
  ]);
  log.replaceRange(new Log(false), 7, 10, ["/a"], { excludeStart: true, excludeEnd: true });
  assert.deepEqual(pairs(log, "/a"), [
    [7, 1],
    [10, 2]
  ]);
});

test("a run start fixes the timeline start against trimming", () => {
  const log = new Log();
  log.setRunStart(50);
  assert.deepEqual(log.getTimestampRange(), [50, 50]);
  series(log, "/a", 100, 200, 1, (t) => t);
  assert.deepEqual(log.getTimestampRange(), [50, 200]);
  log.clearBeforeTime(150);
  assert.deepEqual(log.getTimestampRange(), [50, 200]);
  log.discardLiveData(200, 10);
  assert.deepEqual(log.getTimestampRange(), [50, 200]);
  assert.equal(log.getField("/a")!.getTimestamp(0), 190);
  // Without a run start, trimming moves the range as before
  const plain = new Log();
  series(plain, "/a", 100, 200, 1, (t) => t);
  plain.clearBeforeTime(150);
  assert.equal(plain.getTimestampRange()[0], 150);
});
