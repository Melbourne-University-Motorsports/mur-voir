// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// State that belongs to the layout rather than to one tab: the car's constants, each channel's
// limits and the lap setup. A layout saves it once, and every tab reads it.

import type { CellsMode } from "./Cells";
import type { TabState } from "./HubState";
import type { LapConfig } from "./laps/LapEngine";
import TabType from "./TabType";

export type CarProfile = {
  /** Rolling radius of the wheels, in metres. */
  wheelRadius: number;
  /** Motor turns per wheel turn. */
  finalDrive: number;
  /** Steering wheel degrees per road wheel degree. */
  steeringRatio: number;
  /** Brake pressure that fills a Driver Inputs bar, in psi. */
  brakeScale: number;
  /** Cells per accumulator segment, for each Cells view. */
  cellSegmentSize: Record<CellsMode, number>;
};

export const DEFAULT_CELL_SEGMENT_SIZE = 18;

export const DEFAULT_CAR_PROFILE: Readonly<CarProfile> = Object.freeze({
  wheelRadius: 0.203,
  finalDrive: 39 / 9,
  steeringRatio: 3.827,
  brakeScale: 1000,
  cellSegmentSize: Object.freeze({ voltages: DEFAULT_CELL_SEGMENT_SIZE, temperatures: DEFAULT_CELL_SEGMENT_SIZE })
});

/** A channel's critical limits, in the channel's display unit. A missing side has no limit. */
export type ChannelSettings = { low?: number; high?: number };

/** The lap setup: source fields by role, timing config, the reference lap and the overlaid laps. */
export type LapLayoutState = {
  sources: { [role: string]: string };
  config: LapConfig;
  reference: number | null;
  overlays: number[] | null;
};

export type LayoutState = {
  car: CarProfile;
  channels: { [key: string]: ChannelSettings };
  laps?: LapLayoutState;
};

/**
 * The limit a reading breaks, or null. The reading is in the channel's display unit. NaN breaks
 * neither limit, since it means "no reading".
 */
export function brokenLimit(value: number, limits: ChannelSettings | undefined): "low" | "high" | null {
  if (value < (limits?.low ?? -Infinity)) return "low";
  if (value > (limits?.high ?? Infinity)) return "high";
  return null;
}

export function defaultLayoutState(): LayoutState {
  return { car: copyCar(DEFAULT_CAR_PROFILE), channels: {} };
}

export function copyCar(car: Readonly<CarProfile>): CarProfile {
  return { ...car, cellSegmentSize: { ...car.cellSegmentSize } };
}

const CAR_CONSTANTS = ["wheelRadius", "finalDrive", "steeringRatio", "brakeScale"] as const;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Limits with only finite sides, or undefined if neither side is set. */
export function cleanLimits(value: unknown): ChannelSettings | undefined {
  if (!record(value)) return undefined;
  const limits: ChannelSettings = {};
  if (finite(value.low)) limits.low = value.low;
  if (finite(value.high)) limits.high = value.high;
  return limits.low === undefined && limits.high === undefined ? undefined : limits;
}

function cleanLaps(value: unknown): LapLayoutState | undefined {
  if (!record(value)) return undefined;
  const sources: { [role: string]: string } = {};
  if (record(value.sources))
    for (const [role, key] of Object.entries(value.sources)) if (typeof key === "string") sources[role] = key;
  return {
    sources,
    config: record(value.config) ? structuredClone(value.config as LapConfig) : {},
    reference: finite(value.reference) ? value.reference : null,
    overlays: Array.isArray(value.overlays) ? value.overlays.filter(finite) : null
  };
}

/**
 * Builds the layout state for a saved layout. Values the layout saved come first. Layouts from before
 * layout-level state kept these values in each tab, so the tabs fill whatever is still missing, in
 * tab order: when two tabs disagree, the first one wins.
 */
export function migrateLayoutState(saved: unknown, tabs: TabState[]): LayoutState {
  const layout = defaultLayoutState();
  type Constant = Exclude<keyof CarProfile, "cellSegmentSize">;
  const car: Partial<Record<Constant, number>> = {};
  const cellSegmentSize: Partial<Record<CellsMode, number>> = {};
  const channels: { [key: string]: ChannelSettings } = {};
  let laps: LapLayoutState | undefined;

  const setCar = (key: Constant, value: unknown) => {
    if (car[key] === undefined && positive(value)) car[key] = value;
  };
  const setSegment = (mode: CellsMode, value: unknown) => {
    if (cellSegmentSize[mode] === undefined && positive(value)) cellSegmentSize[mode] = Math.max(1, Math.floor(value));
  };
  const setLimits = (key: string, value: unknown) => {
    const limits = cleanLimits(value);
    if (limits && !(key in channels)) channels[key] = limits;
  };

  if (record(saved)) {
    if (record(saved.car)) {
      for (const key of CAR_CONSTANTS) setCar(key, saved.car[key]);
      const segments = saved.car.cellSegmentSize;
      if (record(segments)) for (const mode of ["voltages", "temperatures"] as const) setSegment(mode, segments[mode]);
    }
    if (record(saved.channels)) for (const [key, value] of Object.entries(saved.channels)) setLimits(key, value);
    laps = cleanLaps(saved.laps);
  }

  for (const tab of tabs) {
    const state = tab.controller;
    if (!record(state)) continue;
    switch (tab.type) {
      case TabType.CarDynamics:
        setCar("wheelRadius", state.wheelRadius);
        setCar("steeringRatio", state.steeringRatio);
        break;
      case TabType.DriverInputs:
        setCar("brakeScale", state.brakeScale);
        break;
      case TabType.TrackMap:
      case TabType.Laps: {
        if (!record(state.settings)) break;
        const { radius, ratio, config, ...sources } = state.settings;
        setCar("wheelRadius", radius);
        setCar("finalDrive", ratio);
        laps ??= cleanLaps({ sources, config, reference: state.reference, overlays: state.overlays });
        break;
      }
      case TabType.Trackside:
        if (record(state.limits)) for (const [key, value] of Object.entries(state.limits)) setLimits(key, value);
        break;
      case TabType.Cells:
        for (const mode of ["voltages", "temperatures"] as const) {
          const view = state[mode];
          if (!record(view) || !record(view.options)) continue;
          setSegment(mode, view.options.segmentSize);
          // Cells had one low and high for every temperature cell. They become each cell's own limits.
          if (mode === "temperatures" && Array.isArray(view.sources))
            for (const source of view.sources)
              if (record(source) && typeof source.logKey === "string")
                setLimits(source.logKey, { low: view.options.low, high: view.options.high });
        }
        break;
    }
  }

  Object.assign(layout.car, car);
  Object.assign(layout.car.cellSegmentSize, cellSegmentSize);
  layout.channels = channels;
  if (laps) layout.laps = laps;
  return layout;
}
