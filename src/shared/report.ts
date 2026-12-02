// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// The app's one way to log a problem it carries on from. Works in pages, workers, the main process and Node.

type Output = (level: "warn" | "info", ...args: unknown[]) => void;

const toConsole: Output = (level, ...args) => console[level](...args);
// "node --test" sets this in the processes it runs tests in.
const underNodeTest = typeof process !== "undefined" && process.env?.NODE_TEST_CONTEXT !== undefined;
const normalOutput: Output | null = underNodeTest ? null : toConsole;

let output = normalOutput;
const reported = new Set<string>();

/** Logs `error` the first time this JavaScript context sees this `context` and `key`. */
export function reportOnce(context: string, error: unknown, key = "") {
  const id = JSON.stringify([context, key]);
  if (reported.has(id)) return;
  reported.add(id);
  logWarning(context, error, key === error ? "" : key);
}

/** Logs an existing diagnostic each time it occurs. */
export function logWarning(context: string, error: unknown, key = "") {
  output?.("warn", key === "" ? `[${context}]` : `[${context}] ${key}:`, error);
}

/** Logs routine progress, every time. */
export function logInfo(context: string, message: string) {
  output?.("info", `[${context}] ${message}`);
}

/** For tests: collects the output, starting with nothing reported. */
export function captureReports() {
  const lines: unknown[][] = [];
  reported.clear();
  output = (_, ...args) => lines.push(args);
  return {
    lines,
    restore() {
      reported.clear();
      output = normalOutput;
    }
  };
}
