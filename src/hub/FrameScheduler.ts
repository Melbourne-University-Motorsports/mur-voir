// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/**
 * Paces the hub's per-frame work and the work deferred from frames. The hub's loops (tabs, sidebar, source
 * lists) call `requestFrame` instead of `window.requestAnimationFrame`, and all of them run together in one
 * frame. Frames run only when something can have changed on screen:
 *
 * - at display rate for a second after input (pointer, wheel, key, resize, theme) or a message from
 *   main, and during historical playback, so dragging, hovering and scrubbing stay smooth;
 * - after `invalidateFrames()`, which data sources and other non-input changes call. While live,
 *   these frames are capped at `liveClock.fps`, so frames follow the data rate up to that cap;
 * - while live, also at `liveClock.stalledFps`, so the live edge keeps moving when no data arrives. A shown
 *   view whose time axis scrolls with the live edge (pace "scroll") draws at `liveClock.fps` instead, so a
 *   stall in the incoming data does not make the axis step;
 * - otherwise never. A stable, disconnected window schedules no frames at all.
 *
 * Between frames nothing asks for an animation frame, so Chromium skips style, layout, paint and
 * compositing entirely.
 *
 * Work that follows frames but need not run in every one (state saves, satellite sends, status checks)
 * is a named `frameTask` with its own pace. A task runs after a frame once its period has passed, and a
 * change held back by the pace gets one trailing run, so the last change before the window goes idle
 * still lands without keeping frames running.
 */

import { onColorSchemeChange } from "../shared/ColorScheme";
import { LAYOUT_SIZE_EVENT } from "../shared/domWrite";
import { setFrameWake } from "../shared/FrameWake";
import { onDarkModeChange } from "../shared/ThemeMode";

export type FramePace = "display" | "scroll" | "live" | "idle";

const INTERACTIVE_MS = 1000;
const TEXT_PERIOD_MS = 100;
/** Slack so a paced run lands on a display frame instead of a timer just after it (20 Hz on every third 60 Hz frame). */
const SLACK_MS = 4;

/**
 * The live edge: the pace live data and live frames follow, and the time live views draw. Views read the
 * time here instead of taking it as an argument.
 */
export const liveClock = {
  /** Frames per second while live data streams. Live sources batch their output to the hub at this rate. */
  fps: 20,
  /** Frames per second that keep the live edge moving while no data arrives and no shown view scrolls. */
  stalledFps: 4,
  /** The live edge in log seconds, or null while no live source is connected. */
  time(): number | null {
    return window.selection?.getCurrentLiveTime() ?? null;
  }
} as const;

let queue: FrameRequestCallback[] = [];
let animationFrame: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let timerDue = Infinity;
let lastFrame = -Infinity;
let interactiveUntil = -Infinity;
let invalidated = true; // The first frame always runs
let paceSupplier: () => FramePace = () => "idle";
let listening = false;
let textTimer: ReturnType<typeof setTimeout> | null = null;
let textFrame = true;
let lastTextFrame = -Infinity;

/** Sets how the window paces frames when nobody is interacting with it. */
export function setFramePaceSupplier(supplier: () => FramePace) {
  paceSupplier = supplier;
  arm();
}

/** Runs `callback` in the next paced frame. Like requestAnimationFrame, each call runs once. */
export function requestFrame(callback: FrameRequestCallback) {
  listen();
  queue.push(callback);
  arm();
}

/** Asks for a frame because something on screen may have changed (new data, a loaded log). */
export function invalidateFrames() {
  if (invalidated) return;
  invalidated = true;
  arm();
}

/** Runs the next frame now and keeps display rate for `durationMs`, e.g. after input. */
export function wakeFrames(durationMs = INTERACTIVE_MS) {
  interactiveUntil = Math.max(interactiveUntil, performance.now() + durationMs);
  invalidated = true;
  arm();
}
setFrameWake(wakeFrames); // Shared renderers wake frames through this hook

/**
 * Whether live text (values next to fields, previews) should update in this frame. Numbers that change
 * 30 times a second cannot be read, and each text change costs a layout, so without recent input text
 * follows at most every TEXT_PERIOD_MS while graphs keep the full frame rate. Decided once per frame,
 * so every text consumer updates in the same frames.
 */
export function isTextFrame(): boolean {
  return textFrame;
}

/** Whether someone interacted with the window in the last second (or a message from main arrived). */
function isInteractive(): boolean {
  return performance.now() < interactiveUntil;
}

/** Time until the next frame may run, or Infinity when nothing needs one. */
function frameDelay(now: number): number {
  const pace = paceSupplier();
  if (now < interactiveUntil || pace === "display") return 0;
  if (pace === "scroll") return lastFrame + 1000 / liveClock.fps - now;
  if (invalidated) return pace === "live" ? lastFrame + 1000 / liveClock.fps - now : 0;
  if (pace === "live") return lastFrame + 1000 / liveClock.stalledFps - now;
  return Infinity;
}

function arm() {
  if (queue.length === 0 || animationFrame !== null) return;
  const now = performance.now();
  const delay = frameDelay(now) - SLACK_MS;
  if (delay === Infinity) return;
  if (delay <= 0) {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    timerDue = Infinity;
    animationFrame = window.requestAnimationFrame(run);
    return;
  }
  const due = now + delay;
  if (timer !== null && timerDue <= due) return;
  if (timer !== null) clearTimeout(timer);
  timerDue = due;
  timer = setTimeout(() => {
    timer = null;
    timerDue = Infinity;
    arm();
  }, delay);
}

function run(time: number) {
  animationFrame = null;
  lastFrame = performance.now();
  invalidated = false;
  const textWait = lastTextFrame + TEXT_PERIOD_MS - SLACK_MS - lastFrame;
  textFrame = textWait <= 0 || isInteractive();
  if (textFrame) {
    lastTextFrame = lastFrame;
  } else if (textTimer === null) {
    // A skipped text update still lands once the period passes, even if nothing else asks for a frame
    textTimer = setTimeout(() => {
      textTimer = null;
      invalidateFrames();
    }, textWait);
  }
  const callbacks = queue;
  queue = [];
  callbacks.forEach((callback) => callback(time));
  const interactive = isInteractive();
  tasks.forEach((task) => task.afterFrame(interactive));
  arm();
}

export interface FrameTaskPace {
  /** Least time between runs in the second after input or a message from main. */
  period: number;
  /**
   * Least time between runs otherwise (default `period`). With Infinity, frames without recent input do not
   * run the task, so live data frames do not keep rebuilding state that only input and messages change.
   */
  quietPeriod?: number;
  /** "frames" (default) checks after every frame. "requests" runs only after `request()`. */
  trigger?: "frames" | "requests";
  /**
   * "run" (default) runs a held-back action from a timer. "frame" asks for a frame instead and runs after it,
   * for work that sends what the frame computed (satellite commands), so the trailing run sends fresh output.
   */
  trailing?: "run" | "frame";
  /**
   * What a request does while one is already waiting. "latest" (default) moves the deadline to the new one, so a
   * grace period restarts. "first" keeps it, so a stream of requests (input events) cannot hold the run back.
   */
  deadline?: "latest" | "first";
}

export interface FrameTask {
  readonly name: string;
  /**
   * Asks for a run at the task's pace, even if no frame follows, and no sooner than `delayMs` from now (or than
   * the waiting request's delay, with a "first" deadline). A request made during a frame runs after that frame, so
   * it sees everything the frame changed.
   */
  request(delayMs?: number): void;
}

const tasks: ScheduledTask[] = [];

/**
 * Registers work deferred from frames. It runs after a frame once its pace allows, and a run held back by the
 * pace becomes one trailing run at the end of the period, which needs no frame. A failing run is logged once
 * until the task recovers, and never stops the frame or the other tasks.
 */
export function frameTask(name: string, action: () => void, pace: FrameTaskPace): FrameTask {
  const task = new ScheduledTask(name, action, pace);
  tasks.push(task);
  return task;
}

class ScheduledTask implements FrameTask {
  private readonly period: number;
  private readonly quietPeriod: number;
  private readonly fromFrames: boolean;
  private readonly trailingFrame: boolean;
  private readonly firstDeadline: boolean;
  private last = -Infinity;
  /** The earliest time a requested run may happen, or null without a request. */
  private requestedAt: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDue = Infinity;
  private failed = false;

  constructor(
    readonly name: string,
    private readonly action: () => void,
    pace: FrameTaskPace
  ) {
    this.period = pace.period;
    this.quietPeriod = pace.quietPeriod ?? pace.period;
    this.fromFrames = (pace.trigger ?? "frames") === "frames";
    this.trailingFrame = pace.trailing === "frame";
    this.firstDeadline = pace.deadline === "first";
  }

  request(delayMs = 0) {
    if (this.firstDeadline && this.requestedAt !== null) return;
    const now = performance.now();
    this.requestedAt = Math.max(this.requestedAt ?? -Infinity, now + delayMs);
    this.arm(Math.max(this.wait(now, isInteractive()), 0));
  }

  afterFrame(interactive: boolean) {
    if (this.requestedAt === null && !(this.fromFrames && (interactive || this.quietPeriod !== Infinity))) return;
    const now = performance.now();
    const wait = this.wait(now, interactive);
    if (wait <= SLACK_MS && (this.requestedAt === null || this.requestedAt <= now)) this.run();
    else this.arm(wait);
  }

  /** Time until the next run may happen. */
  private wait(now: number, interactive: boolean): number {
    // A requested run without recent input keeps the input pace when frames alone never run the task
    const period = interactive || this.quietPeriod === Infinity ? this.period : this.quietPeriod;
    return Math.max(this.last + period, this.requestedAt ?? -Infinity) - now;
  }

  /** Keeps the earliest trailing timer that still honors the request deadline. */
  private arm(delay: number) {
    const due = performance.now() + delay;
    if (this.timer !== null && this.timerDue <= due && this.timerDue >= (this.requestedAt ?? -Infinity)) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timerDue = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerDue = Infinity;
      const now = performance.now();
      if (this.requestedAt !== null && this.requestedAt > now) {
        this.arm(this.wait(now, isInteractive()));
        return;
      }
      if (this.trailingFrame) {
        // The frame's after-frame pass runs the task
        this.requestedAt ??= now;
        invalidateFrames();
      } else {
        this.run();
      }
    }, delay);
  }

  private run() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.timerDue = Infinity;
    const now = performance.now();
    this.last = now;
    this.requestedAt = null;
    try {
      this.action();
      this.failed = false;
    } catch (error) {
      if (!this.failed) console.error(`Frame task "${this.name}" failed`, error);
      this.failed = true;
    }
    // A later request, or one the action made, still needs its run
    if (this.requestedAt !== null) this.arm(Math.max(this.wait(performance.now(), isInteractive()), 0));
  }
}

function listen() {
  if (listening || typeof window.addEventListener !== "function") return;
  listening = true;
  const wake = () => wakeFrames();
  for (const type of [
    "pointermove",
    "pointerdown",
    "pointerup",
    "wheel",
    "keydown",
    "keyup",
    "resize",
    "focus",
    // Drags of fields between lists only send mouse and drag events
    "mousemove",
    "dragover",
    "drop"
  ]) {
    window.addEventListener(type, wake, { capture: true, passive: true });
  }
  document.addEventListener?.("visibilitychange", wake);
  // A drawn element changed size without input (e.g. a layout change after new data)
  window.addEventListener(LAYOUT_SIZE_EVENT, () => invalidateFrames());
  // Icon and canvas colours follow the theme
  const redraw = () => {
    invalidateFrames();
    wakeFrames();
  };
  onDarkModeChange(redraw);
  onColorSchemeChange(redraw);
}
