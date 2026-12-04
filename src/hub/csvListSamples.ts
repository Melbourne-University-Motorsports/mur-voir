// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type { LogValueSetAny } from "../shared/log/LogValueSets";

/** Visits the logged changes, or the value held at each requested sample time. */
export function forEachCsvListSample(
  data: LogValueSetAny,
  visit: (timestamp: number, value: any, progress: number) => void,
  timestamps?: number[]
) {
  if (timestamps === undefined) {
    data.values.forEach((value, index) => visit(data.timestamps[index], value, index / data.values.length));
  } else {
    timestamps.forEach((timestamp, index) => {
      let nextIndex = data.timestamps.findIndex((value) => value > timestamp);
      if (nextIndex === -1) nextIndex = data.timestamps.length;
      const value = nextIndex === 0 ? null : data.values[nextIndex - 1];
      visit(timestamp, value, index / timestamps.length);
    });
  }
}
