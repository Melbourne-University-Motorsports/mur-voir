// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Owns the open layout's car profile, channel limits and lap setup. Tabs read and edit them here,
// so an edit in one tab shows in every tab, and the layout saves them once.

import {
  CarProfile,
  ChannelSettings,
  cleanLimits,
  copyCar,
  DEFAULT_CAR_PROFILE,
  LayoutState
} from "../shared/LayoutState";
import { LapService } from "./LapService";

export default class LayoutStore {
  private car = copyCar(DEFAULT_CAR_PROFILE);
  private channels: { [key: string]: ChannelSettings } = {};
  /** Lap results, selections and overlays, computed from the layout's lap setup. */
  readonly laps = new LapService(() => this.car);
  /** Changes whenever the car profile or a channel's limits change, so readers can skip unchanged state. */
  version = 0;
  private listeners = new Set<() => void>();

  /** Calls `listener` after each change, so tab inputs show edits made in other tabs. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  getCar(): Readonly<CarProfile> {
    return this.car;
  }

  /** Applies positive, finite values. Others are ignored, so a half-typed input never reaches the profile. */
  setCar(
    patch: Partial<Omit<CarProfile, "cellSegmentSize">> & { cellSegmentSize?: Partial<CarProfile["cellSegmentSize"]> }
  ) {
    const next = copyCar(this.car);
    const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
    for (const key of ["wheelRadius", "finalDrive", "steeringRatio", "brakeScale"] as const)
      if (valid(patch[key])) next[key] = patch[key];
    for (const mode of ["voltages", "temperatures"] as const) {
      const size = patch.cellSegmentSize?.[mode];
      if (valid(size)) next.cellSegmentSize[mode] = Math.max(1, Math.floor(size));
    }
    if (JSON.stringify(next) === JSON.stringify(this.car)) return;
    this.car = next;
    this.laps.invalidate();
    this.changed();
  }

  getLimits(key: string): ChannelSettings | undefined {
    return this.channels[key];
  }

  /** Sets a channel's limits. Empty limits remove them. */
  setLimits(key: string, limits: ChannelSettings) {
    const clean = cleanLimits(limits);
    const current = this.channels[key];
    if (current?.low === clean?.low && current?.high === clean?.high) return;
    if (clean) this.channels[key] = clean;
    else delete this.channels[key];
    this.changed();
  }

  /** Moves a field's limits to its new key when the DBC fallback re-points it, unless that key has its own. */
  moveLimits(from: string, to: string) {
    if (!(from in this.channels) || to in this.channels) return;
    this.channels[to] = this.channels[from];
    delete this.channels[from];
    this.changed();
  }

  /** Adds limits for fields that have none. */
  addLimits(channels: { [key: string]: ChannelSettings }) {
    for (const [key, limits] of Object.entries(channels)) if (!(key in this.channels)) this.setLimits(key, limits);
  }

  save(): LayoutState {
    const laps = this.laps;
    const sources: { [role: string]: string } = {};
    for (const [role, key] of Object.entries(laps.settings)) if (typeof key === "string") sources[role] = key;
    return {
      car: copyCar(this.car),
      channels: structuredClone(this.channels),
      laps: {
        sources,
        config: structuredClone(laps.settings.config),
        reference: laps.reference,
        overlays: laps.overlays.slice()
      }
    };
  }

  restore(state: LayoutState) {
    this.car = copyCar(state.car);
    this.channels = structuredClone(state.channels);
    this.laps.restore(state.laps);
    this.changed();
  }
}
