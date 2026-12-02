// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type { SignalDescriptor } from "../../../shared/mur/contract";
import { DBCSignal } from "../can/DBC";
import { PUBLISHER_UNITS } from "../can/PublisherUnits";
import { bundledCatalogue, signedRaw } from "../can/SignalCatalogue";

type Sentinel = { value: number; tolerance: number };

const cache = new WeakMap<SignalDescriptor, Sentinel[]>();

/** The bundled DBC signal a live descriptor came from, preferring its own bus and message. */
export function bundledSignal(descriptor: SignalDescriptor): DBCSignal | undefined {
  const dbc = descriptor.dbc;
  if (!dbc?.signal) return undefined;
  const catalogue = bundledCatalogue();
  const keyed = catalogue.get("/" + descriptor.path);
  if (keyed) return keyed.signal;
  const bus = descriptor.path.match(/\/can([01])\//);
  return catalogue.find(dbc.signal, bus ? (Number(bus[1]) as 0 | 1) : null, dbc.message)?.signal;
}

/**
 * The values a live numeric field takes when its DBC signal reports "no reading" (for example
 * ECU_AccuTempMax's raw 0x7FFF, 3276.7 °C, sent as 3549.85 K), in the units the descriptor uses.
 * Uses the bundled DBCs, the same ones the MF4 importer uses to turn sentinels into gaps.
 */
export function liveSentinels(descriptor: SignalDescriptor): Sentinel[] {
  const cached = cache.get(descriptor);
  if (cached !== undefined) return cached;
  let sentinels: Sentinel[] = [];
  if (descriptor.type === "float64") {
    const signal = bundledSignal(descriptor);
    if (signal !== undefined) {
      const [multiplier, offset] = PUBLISHER_UNITS[signal.unit] ?? [1, 0];
      sentinels = [...signal.sentinels].map((raw) => {
        const physical = signedRaw(signal, raw) * signal.factor + signal.offset;
        return {
          value: physical * multiplier + offset,
          tolerance: Math.abs(signal.factor * multiplier) * 0.5
        };
      });
    }
  }
  cache.set(descriptor, sentinels);
  return sentinels;
}

/**
 * The DBC unit of a live field whose value the publisher converted to SI, e.g. "km/h" for a field
 * sent in m/s. Null when the field has no DBC signal or was sent unconverted.
 */
export function liveDbcUnit(descriptor: SignalDescriptor): string | null {
  const signal = bundledSignal(descriptor);
  if (signal === undefined || !(signal.unit in PUBLISHER_UNITS) || signal.unit === "raw") return null;
  return signal.unit;
}

/** The bundled DBC comment for a live field's signal (fault bit names, sentinels), or null. */
export function liveDbcComment(descriptor: SignalDescriptor): string | null {
  return bundledSignal(descriptor)?.comment || null;
}

/** True if a live numeric sample is its signal's "no reading" value. */
export function isLiveSentinel(descriptor: SignalDescriptor, value: number): boolean {
  return liveSentinels(descriptor).some((sentinel) => Math.abs(value - sentinel.value) <= sentinel.tolerance);
}
