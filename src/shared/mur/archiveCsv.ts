// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { fixedSampleCount } from "../util";

export interface CsvSignal {
  key: string;
  unit: string;
}

export interface CsvTableSetup {
  signals: CsvSignal[];
  range: [number, number];
}

export interface CsvTableOptions {
  keys: string[];
  intervalMs: number | null;
}

/** Limits the number of output cells the browser builds for a single export. */
export function csvTableRowLimit(signalCount: number): number {
  return Math.floor(20_000_000 / (signalCount + 1));
}

export function csvTableRowCount([start, end]: [number, number], intervalMs: number, signalCount: number): number {
  const limit = csvTableRowLimit(signalCount);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error("Enter a whole interval of at least 1 ms.");
  const step = intervalMs / 1000;
  const last = fixedSampleCount(start, end, step, limit);
  // Compute each tick in milliseconds first so decimal intervals land on exact whole millisecond boundaries.
  const rows = start + (last * intervalMs) / 1000 <= end ? last + 1 : last;
  if (rows > limit) throw new Error("The table is too large.");
  return rows;
}
