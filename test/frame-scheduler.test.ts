// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  FramePace,
  frameTask,
  invalidateFrames,
  liveClock,
  requestFrame,
  setFramePaceSupplier,
  wakeFrames
} from "../src/hub/FrameScheduler";

// The scheduler keeps module state, so every test shares one fake clock that only moves forward. It steps one
// millisecond at a time, runs due timers, and runs animation frames on a 60 Hz vsync.
let now = 0;
let timers: { due: number; callback: () => void; id: number }[] = [];
let frames: FrameRequestCallback[] = [];
let nextId = 1;
let framesRun = 0;
let inFrame = false;
const VSYNC_MS = 1000 / 60;
let pace: FramePace = "idle";
const saved = {
  window: globalThis.window,
  document: globalThis.document,
  performance: globalThis.performance,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout
};

function advance(ms: number) {
  for (const end = now + ms; now < end; now++) {
    const due = timers.filter((timer) => timer.due <= now);
    timers = timers.filter((timer) => timer.due > now);
    due.forEach((timer) => timer.callback());
    if (Math.floor(now / VSYNC_MS) === Math.floor((now - 1) / VSYNC_MS)) continue;
    const pending = frames;
    frames = [];
    if (pending.length > 0) framesRun++;
    inFrame = true;
    pending.forEach((callback) => callback(now));
    inFrame = false;
  }
}

/** Records each call's time, and whether it ran after a frame or from a timer. */
function counter() {
  const calls: { time: number; inFrame: boolean }[] = [];
  return { calls, action: () => calls.push({ time: now, inFrame }) };
}

before(() => {
  Object.defineProperty(globalThis, "performance", { value: { now: () => now }, configurable: true });
  globalThis.window = {
    requestAnimationFrame: (callback: FrameRequestCallback) => (frames.push(callback), nextId++),
    addEventListener: () => {},
    selection: { getCurrentLiveTime: () => 12.5 }
  } as any;
  globalThis.document = { addEventListener: () => {} } as any;
  globalThis.setTimeout = ((callback: () => void, delay: number) => {
    const id = nextId++;
    timers.push({ due: now + Math.max(delay, 0), callback, id });
    return id;
  }) as any;
  globalThis.clearTimeout = ((id: number) => (timers = timers.filter((timer) => timer.id !== id))) as any;
  setFramePaceSupplier(() => pace);
  // The hub's loops ask for every frame
  const loop = () => requestFrame(loop);
  requestFrame(loop);
  advance(2000);
});

after(() => {
  Object.defineProperty(globalThis, "performance", { value: saved.performance, configurable: true });
  Object.assign(globalThis, {
    window: saved.window,
    document: saved.document,
    setTimeout: saved.setTimeout,
    clearTimeout: saved.clearTimeout
  });
});

/** Lets every task's trailing run finish and the window go idle. */
function settle() {
  pace = "idle";
  advance(3000);
}

test("a live view that scrolls with time keeps drawing at the live frame rate while no data arrives", () => {
  pace = "scroll";
  invalidateFrames(); // The first live data
  advance(100);
  let start = framesRun;
  advance(1000);
  let drawn = framesRun - start;
  assert.ok(drawn >= 19 && drawn <= 21, `scroll pace drew ${drawn} frames in a second`);

  pace = "live";
  advance(300);
  start = framesRun;
  advance(1000);
  drawn = framesRun - start;
  assert.ok(drawn >= 3 && drawn <= 5, `live pace without new data drew ${drawn} frames in a second`);
  settle();
});

test("an idle window with tasks wakes for nothing", () => {
  frameTask("idle save", () => {}, { period: 250, quietPeriod: Infinity });
  frameTask("idle status", () => {}, { period: 250, quietPeriod: 1000 });
  wakeFrames();
  advance(100);
  settle();
  assert.equal(frames.length, 0, "no animation frame is pending");
  assert.equal(timers.length, 0, "no timer is pending");
  const start = framesRun;
  advance(10000);
  assert.equal(framesRun, start, "no frame ran");
});

test("the live clock reads the live edge and sets the live pace", () => {
  assert.equal(liveClock.time(), 12.5);
  assert.equal(liveClock.fps, 20);
});

test("a task paced for input runs at its period after input and stops with live data frames alone", () => {
  const { calls, action } = counter();
  frameTask("state save", action, { period: 250, quietPeriod: Infinity });
  wakeFrames(1000);
  advance(1000);
  assert.ok(calls.length >= 4 && calls.length <= 5, `ran ${calls.length} times in a second of input`);
  for (let i = 1; i < calls.length; i++) assert.ok(calls[i].time - calls[i - 1].time >= 246);

  // Live data keeps frames coming at 20 Hz, but without input the task only gets its trailing run
  pace = "live";
  const afterInput = calls.length;
  for (let i = 0; i < 40; i++) {
    invalidateFrames();
    advance(50);
  }
  assert.ok(calls.length - afterInput <= 1, `ran ${calls.length - afterInput} times without input`);
  settle();
});

test("a change in the last frame before the window goes idle gets a trailing run without a frame", () => {
  const { calls, action } = counter();
  frameTask("trailing", action, { period: 250 });
  invalidateFrames();
  advance(20); // The first frame runs the task
  assert.equal(calls.length, 1);
  invalidateFrames();
  advance(20); // A second frame within the period holds the run back
  assert.equal(calls.length, 1);
  advance(400);
  assert.equal(calls.length, 2, "the held-back run landed");
  assert.equal(calls[1].inFrame, false, "from a timer, without another frame");
  assert.ok(calls[1].time - calls[0].time >= 246 && calls[1].time - calls[0].time <= 252);
  settle();
});

test("a task with a quiet period follows it while live frames run without input", () => {
  const { calls, action } = counter();
  frameTask("view source", action, { period: 250, quietPeriod: 1000 });
  advance(1500); // let the previous run's pace pass
  pace = "live";
  const start = calls.length;
  for (let i = 0; i < 60; i++) {
    invalidateFrames();
    advance(50);
  }
  const runs = calls.length - start;
  assert.ok(runs >= 2 && runs <= 4, `ran ${runs} times in three live seconds`);
  settle();
});

test("requested runs wait for their delay and the latest request wins", () => {
  const { calls, action } = counter();
  const grace = frameTask("connect grace", action, { period: 0, trigger: "requests" });
  const start = now;
  grace.request(10000);
  advance(4000);
  grace.request(10000); // A second attempt restarts the grace period
  assert.deepEqual(
    timers.map(({ due }) => due),
    [start + 14000]
  );
  advance(10000);
  assert.deepEqual(calls, []);
  advance(1);
  assert.deepEqual(calls, [{ time: start + 14000, inFrame: false }]);
  // A requests-only task never runs from frames
  const count = calls.length;
  wakeFrames(500);
  advance(1000);
  assert.equal(calls.length, count);
  settle();
});

test("a task that keeps its first deadline saves during a long stream of requests", () => {
  const { calls, action } = counter();
  // The satellite's state save, which every input event requests
  const save = frameTask("satellite state save", action, { period: 250, trigger: "requests", deadline: "first" });
  const start = now;
  for (let i = 0; i < 125; i++) {
    save.request(250);
    advance(16);
  }
  assert.ok(calls.length >= 6, `saved ${calls.length} times in two seconds of input`);
  assert.equal(calls[0].time - start, 250);
  for (let i = 1; i < calls.length; i++) {
    const gap = calls[i].time - calls[i - 1].time;
    assert.ok(gap >= 250 && gap <= 270, `saved again after ${gap} ms`);
  }
  advance(500);
  assert.ok(calls.at(-1)!.time >= now - 500 - 16, "the last input was saved");
  settle();
});

test("requests coalesce at the task's pace and a request made in a frame runs after that frame", () => {
  const { calls, action } = counter();
  const sends = frameTask("satellite sends", action, {
    period: 1000 / 30,
    quietPeriod: 100,
    trigger: "requests",
    trailing: "frame"
  });
  advance(1000);
  // Each live frame asks to send what it computed
  pace = "live";
  const sender = () => sends.request();
  for (let i = 0; i < 40; i++) {
    requestFrame(sender);
    invalidateFrames();
    advance(50);
  }
  assert.ok(calls.length >= 19 && calls.length <= 21, `sent ${calls.length} times in two live seconds`);
  for (let i = 1; i < calls.length; i++) assert.ok(calls[i].time - calls[i - 1].time >= 96);
  assert.ok(
    calls.every((call) => call.inFrame),
    "every send ran after the frame that asked for it"
  );
  // A send held back when the window goes idle asks for a frame and runs after it, so it sends that frame's output
  pace = "idle";
  advance(1000);
  requestFrame(sender);
  invalidateFrames();
  advance(20);
  requestFrame(sender);
  invalidateFrames();
  advance(20);
  const sent = calls.length;
  const framesBefore = framesRun;
  advance(200);
  assert.equal(calls.length, sent + 1, "the held-back send landed");
  assert.ok(framesRun > framesBefore, "with a frame");
  assert.equal(calls[calls.length - 1].inFrame, true);
  settle();
});

test("a failing task logs once and does not stop the frame or other tasks", () => {
  const errors: unknown[] = [];
  const savedError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    let healthy = 0;
    frameTask(
      "failing",
      () => {
        throw new Error("broken");
      },
      { period: 0 }
    );
    frameTask("healthy", () => healthy++, { period: 0 });
    wakeFrames(200);
    advance(200);
    assert.ok(healthy > 10, `the healthy task ran ${healthy} times`);
    assert.equal(errors.length, 1);
  } finally {
    console.error = savedError;
  }
  settle();
});
