// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import MURSource from "../../src/hub/dataSources/mur/MURSource";
import Log from "../../src/shared/log/Log";
import type { CurrentRun, SignalDescriptor } from "../../src/shared/mur/contract";
import { SelectionMode } from "../../src/shared/Selection";

const baseNs = 1796184202000000000n;
const ns = (seconds: number) => (baseNs + BigInt(seconds) * 1000000000n).toString();
const run: CurrentRun = { name: "first", start_ns: ns(0), stored_to_ns: ns(5000) };
const ecuPath = "vehicles/mur27/can0/ecu_status/ecu_ecustate";
const paths = ["a", ecuPath];

function result(path: string, seconds: number[], downsampled = false) {
  return {
    path,
    samples: seconds.map((time, index) => ({
      stream_id: "recording:first",
      seq: time,
      t_ns: ns(time),
      value: index + 1
    })),
    truncated: false,
    downsampled
  };
}

function fixture(t: TestContext, initialRun: CurrentRun | null = run) {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const source = new MURSource() as any;
  source.log = new Log();
  source.send = () => {};
  let visible: [number, number] = [3600, 8600];
  let maxZoom = true;
  let mode = SelectionMode.Locked;
  let selected: number | null = null;
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      innerWidth: 400,
      selection: {
        getTimelineRange: () => visible,
        getTimelineIsMaxZoom: () => maxZoom,
        getMode: () => mode,
        getSelectedTime: () => selected
      },
      tabs: { getActiveFields: () => ["/a", "/" + ecuPath + "/raw"], getVisibleTabsKey: () => "" },
      sidebar: { getActiveFields: () => [] },
      preferences: { liveDiscard: 1200 }
    }
  });
  t.after(() => {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  source.handleMessage({
    op: "catalogue_snapshot",
    catalogue_epoch: "test",
    revision: 1,
    signals: paths.map(
      (path): SignalDescriptor => ({
        path,
        type: path === ecuPath ? "enum" : "float64",
        dbc: path === ecuPath ? { signal: "ECU_ECUState", message: "ECU_Status" } : undefined,
        schema_version: 1,
        unit: null,
        description: "",
        source: "test",
        nominal_rate_hz: 50,
        stale_after_ms: 1000,
        display: {},
        tags: [],
        writable: false
      })
    ),
    current_run: initialRun
  });
  const tick = (ms: number) => {
    t.mock.timers.tick(ms);
    source.periodic();
  };
  const pending: Promise<void>[] = [];
  for (const method of ["fetchHistory", "fetchVisibleRange"]) {
    const original = source[method].bind(source);
    source[method] = (...args: unknown[]) => {
      const promise = original(...args);
      pending.push(promise);
      return promise;
    };
  }
  return {
    source,
    tick,
    settle: () => Promise.all(pending.splice(0)),
    view(range: [number, number]) {
      visible = range;
      maxZoom = false;
      mode = SelectionMode.Static;
      tick(0);
    },
    scrub(time: number) {
      selected = time;
      mode = SelectionMode.Static;
      tick(0);
    },
    live(seconds: number) {
      for (const path of paths) {
        source.handleSample({ path, stream_id: "live", seq: seconds, t_ns: ns(seconds), value: 9 }, Date.now());
      }
    }
  };
}

test("initial history stays single-path and a settled scrub batches and refines older history", async (t) => {
  const { source, tick, settle, view, live } = fixture(t);
  const queries: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const query = new URLSearchParams(url.split("?")[1]);
    queries.push(query);
    const path = query.get("path");
    const body = path
      ? { ...result(path, [4700, 4999], true), current_run: run }
      : {
          current_run: run,
          results: paths.map((p) => result(p, queries.length === 3 ? [40, 60] : [40, 41, 42], queries.length === 3))
        };
    return { ok: true, status: 200, json: async () => body };
  });
  assert.equal(source.log.getTimestampRange()[0], 3600);
  tick(0);
  live(5000);
  await settle();
  tick(1000);
  assert.deepEqual(
    queries.map((q) => [...q]),
    paths.map((path) => [
      ["path", path],
      ["max_points", "2000"]
    ])
  );
  assert.ok(source.getTraceCoverage("/a").some((range: { resolution: number }) => range.resolution === 0));

  view([3630, 3670]);
  tick(199);
  assert.equal(queries.length, 2);
  tick(1);
  await settle();
  assert.equal(queries.length, 3);
  assert.equal(queries[2].get("paths"), paths.join(","));
  assert.equal(queries[2].get("from_ns"), ns(10));
  assert.equal(queries[2].get("to_ns"), ns(90));
  assert.equal(queries[2].get("max_points"), "1600");

  // Replay is independent of live sequence deduplication.
  source.dedup.accept("a", "recording:first", 41, 3641);
  view([3640, 3642]);
  tick(250);
  await settle();
  assert.equal(queries.length, 4);
  assert.deepEqual(source.log.getNumber("/a", 3640, 3642).timestamps.slice(0, 3), [3640, 3641, 3642]);
  tick(1250);
  assert.deepEqual(source.log.getNumber("/" + ecuPath + "/raw", 3640, 3642).values.slice(0, 3), [1, 2, 3]);
  assert.deepEqual(source.log.getString("/" + ecuPath, 3640, 3642).values.slice(0, 3), [
    "Standby",
    "Ready To Drive",
    "Driving"
  ]);
  assert.equal(queries.length, 4);
});

test("scrubbing the playhead in the initial whole-run view is enough to load older data", async (t) => {
  const { tick, settle, scrub, live } = fixture(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ samples: [], results: [], current_run: run })
  }));
  tick(0);
  live(5000);
  await settle();
  tick(500);
  assert.equal(fetch.mock.callCount(), 2);
  scrub(3650);
  tick(200);
  await settle();
  assert.equal(fetch.mock.callCount(), 3);
});

test("an empty range beyond the store watermark retries after the watermark advances", async (t) => {
  const initialRun = { ...run, stored_to_ns: ns(20) };
  const { source, tick, settle, view, live } = fixture(t, initialRun);
  let batchCount = 0;
  let currentRun = initialRun;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const batch = url.includes("?paths=");
    if (batch) batchCount++;
    const body = batch
      ? { current_run: currentRun, results: paths.map((path) => result(path, batchCount === 1 ? [] : [45])) }
      : { samples: [] };
    return { ok: true, status: 200, json: async () => body };
  });
  tick(0);
  live(5000);
  await settle();
  view([3640, 3650]);
  tick(250);
  await settle();
  tick(1000);
  assert.equal(batchCount, 1);
  currentRun = { ...run, stored_to_ns: ns(60) };
  source.handleMessage({ op: "current_run", current_run: currentRun });
  tick(250);
  await settle();
  assert.equal(batchCount, 2);
  assert.deepEqual(source.log.getNumber("/a", 3640, 3650).timestamps.slice(0, 1), [3645]);
});

test("a new run aborts stale range history and accepts live samples from a continuing stream", async (t) => {
  const { source, tick, settle, view, live } = fixture(t);
  let signal: AbortSignal | undefined;
  let respond!: () => void;
  const responseGate = new Promise<void>((resolve) => (respond = resolve));
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const batch = url.includes("?paths=");
    if (batch) {
      signal = options.signal!;
      await responseGate;
    }
    const body = batch ? { current_run: run, results: paths.map((path) => result(path, [45])) } : { samples: [] };
    return { ok: true, status: 200, json: async () => body };
  });
  tick(0);
  live(5000);
  await settle();
  view([3640, 3650]);
  tick(250);
  assert.equal(signal?.aborted, false);
  view([3651, 3661]);
  assert.equal(signal?.aborted, true);

  const oldLog = source.log;
  source.handleMessage({ op: "current_run", current_run: null });
  assert.equal(source.getTraceCoverage("/a"), null);
  source.handleMessage({ op: "current_run", current_run: { name: "second", start_ns: ns(5001), stored_to_ns: null } });
  assert.notEqual(source.log, oldLog);
  live(5002);
  respond();
  await settle();
  assert.equal(source.log.getTimestampRange()[0], 3600);
  assert.deepEqual(source.log.getNumber("/a", -Infinity, Infinity).timestamps, [3601]);
});

test("an unsupported paths query disables later batches and keeps single-path history", async (t) => {
  const { source, tick, settle, view, live } = fixture(t);
  let batchCount = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("?paths=")) {
      batchCount++;
      return { ok: false, status: 400 };
    }
    return { ok: true, status: 200, json: async () => ({ samples: [] }) };
  });
  tick(0);
  live(5000);
  await settle();
  view([3640, 3650]);
  tick(250);
  await settle();
  view([3660, 3670]);
  tick(250);
  await settle();
  assert.equal(batchCount, 1);
  assert.equal(source.historyAvailable, true);
});
