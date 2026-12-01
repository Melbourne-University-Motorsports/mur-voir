// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { deltaTime, Gate, Lap, LapResult, sectorCrossings } from "./LapEngine";

/** How the compared lap gains or loses time on the reference, in steps along the compared lap. */
export type LapComparison = {
  /** The compared lap's index. */
  lap: number;
  /** Metres per step. */
  step: number;
  /** Seconds gained (negative) or lost (positive) over each step. */
  changes: number[];
};

/**
 * Compares the selected lap, or else the first overlay that isn't the reference, with the reference. Null when
 * either lap is missing or invalid.
 */
export function compareLaps(
  laps: Lap[],
  reference: number | null,
  selected: number | null,
  overlays: number[]
): LapComparison | null {
  const referenceLap = laps.find((lap) => lap.index === reference && lap.valid);
  const overlaid = laps.filter((lap) => lap.valid && (overlays.includes(lap.index) || lap.index === reference));
  const compared =
    laps.find((lap) => lap.index === selected && lap.valid) ?? overlaid.find((lap) => lap !== referenceLap);
  if (!referenceLap || !compared) return null;
  const step = Math.max(1, compared.distance / 512);
  const changes: number[] = [];
  for (let distance = 0; distance < compared.distance; distance += step) {
    changes.push(
      deltaTime(compared, referenceLap, Math.min(compared.distance, distance + step)) -
        deltaTime(compared, referenceLap, distance)
    );
  }
  return { lap: compared.index, step, changes };
}

/**
 * The order the car crosses each sector gate on the reference lap, or else the first complete lap. The map numbers
 * its gates S1, S2... in this order. Empty without a lap to measure.
 */
export function sectorOrder(result: LapResult, reference: number | null, sectors: Gate[]): number[] {
  const lap =
    result.laps.find((lap) => lap.index === reference && lap.complete) ??
    result.laps.find((lap) => lap.complete) ??
    result.laps[0];
  return lap ? sectorCrossings(result.samples, lap, sectors).map((crossing) => crossing.index) : [];
}
