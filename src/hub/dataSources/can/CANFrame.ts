// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { decodeSignal, extractRaw } from "./DBC";
import {
  bundledCatalogue,
  Bus,
  enumLabel,
  RAW_SUFFIX,
  signalMetadata,
  signalValue,
  signedRaw,
  unknownFrameKey
} from "./SignalCatalogue";

/** One decoded value from a live source. */
export interface LiveValue {
  path: string;
  value: number | string | boolean | Uint8Array;
  tNs: string | null;
  metadata?: Record<string, unknown>;
}

/** Decodes one CAN data frame with the bundled DBCs into catalogue fields. */
export function decodeCANFrame(
  id: number,
  extended: boolean,
  data: Uint8Array,
  tNs: string | null,
  bus: Bus | null = null
): LiveValue[] {
  const catalogue = bundledCatalogue();
  const definition = catalogue.definition(id, extended, bus);
  if (!definition) return [{ path: unknownFrameKey(id, extended), value: data, tNs }];
  const { message } = definition;
  const mux = message.signals.find((signal) => signal.isMultiplexor);
  return message.signals.flatMap<LiveValue>((signal) => {
    if (signal.multiplexValue !== null && mux && extractRaw(mux, data) !== signal.multiplexValue) return [];
    const value = decodeSignal(signal, data);
    if (value === null) return [];
    const path = catalogue.keyFor(message, signal, definition.bus);
    const metadata = signalMetadata(message, signal);
    if (signal.valueTable) {
      const raw = signedRaw(signal, extractRaw(signal, data)!);
      return [
        { path, value: enumLabel(signal, raw), tNs, metadata: { ...metadata, unit: undefined } },
        { path: path + RAW_SUFFIX, value: raw, tNs, metadata }
      ];
    }
    return [{ path, value: signalValue(signal, value), tNs, metadata }];
  });
}
