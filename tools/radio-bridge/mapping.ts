// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { enumLabel, RAW_SUFFIX, resolveSampleName, signalValue } from "../../src/hub/dataSources/can/SignalCatalogue";
import { mqttTimestamp } from "../../src/hub/dataSources/mqtt/MQTTPayload";

/**
 * Maps base-station JSONL samples to MQTT messages for mur-voir's "JSON per signal" mapping with
 * topic filter `mur/signal/#`. Topics carry the signal catalogue's keys, as the JSONL importer
 * does (enum signals publish the label, plus the number at `/raw`). Units and enum tables come
 * from the DBC metadata mur-voir attaches to those keys.
 */
export const TOPIC_PREFIX = "mur/signal/";

export interface BridgeMessage {
  topic: string;
  payload: string;
}
export interface PacketInfo {
  runId: string | null;
  messages: BridgeMessage[];
}

/** Quotes integer `time` values before parsing: Unix nanoseconds exceed 2^53. */
export function parseLine(line: string): any | null {
  try {
    return JSON.parse(line.replace(/("time"\s*:\s*)(\d+)(?![\d.eE])/g, '$1"$2"'));
  } catch {
    return null;
  }
}

export function sampleToMessages(sample: any): BridgeMessage[] {
  if (typeof sample !== "object" || sample === null || typeof sample.signal !== "string") return [];
  const value = sample.value;
  if (typeof value !== "number" && typeof value !== "string" && typeof value !== "boolean") return [];
  if (typeof value === "number" && !Number.isFinite(value)) return [];
  const t = mqttTimestamp(sample.time);
  if (t === null) return [];
  const resolved = resolveSampleName(sample.signal);
  const key = resolved.key.replace(/^\//, "");
  const dbc = resolved.field?.signal;
  const send = (path: string, v: number | string | boolean): BridgeMessage => ({
    topic: TOPIC_PREFIX + path,
    payload: JSON.stringify({ t, v })
  });
  if (!dbc) return [send(key, value)];
  if (dbc.valueTable === null) {
    const unit = typeof sample.unit === "string" && sample.unit !== "" ? sample.unit : dbc.unit;
    return typeof value === "number" ? [send(key, signalValue(dbc, value, unit))] : [];
  }
  const raw = Number(value);
  return [send(key, enumLabel(dbc, raw)), send(key + RAW_SUFFIX, raw)];
}

/** Converts one JSONL line (a radio packet) into messages. Returns null for an unparseable line. */
export function lineToPacket(line: string): PacketInfo | null {
  const packet = parseLine(line);
  if (typeof packet !== "object" || packet === null) return null;
  const samples = Array.isArray(packet.samples) ? packet.samples : [packet];
  return {
    runId: typeof packet.run_id === "string" ? packet.run_id : null,
    messages: samples.flatMap(sampleToMessages)
  };
}
