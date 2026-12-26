// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { MQTTSettings } from "../../../shared/MQTTSettings";
import { reportOnce } from "../../../shared/report";
import { decodeCANFrame, LiveValue } from "../can/CANFrame";
import { enumLabel, RAW_SUFFIX, resolveSignalName, signalMetadata, signalValue } from "../can/SignalCatalogue";

/** Integer strings preserve Unix nanoseconds exactly; numeric seconds may include a fraction. */
export function mqttTimestamp(value: unknown): string | null {
  if (typeof value === "string" && /^\d{15,}$/.test(value)) return BigInt(value).toString();
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
      ? Number(value)
      : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return BigInt(Math.round(n >= 1e14 ? n : n * 1e9)).toString();
}
const scalar = (v: unknown): v is number | string | boolean =>
  typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
const clean = (s: string) => s.replace(/^\/+|\/+$/g, "");
export function parseMQTTPayload(topic: string, bytes: Uint8Array, settings: MQTTSettings): LiveValue[] {
  if (settings.mode === "raw-can") return decodeMQTTCAN(bytes, settings.timestampPrefix);
  // A topic that names a CAN signal lands on the catalogue's field.
  return parseTopic(topic, bytes, settings).flatMap((sample) => {
    const resolved = resolveSignalName(sample.path);
    if (!resolved) return [sample];
    const { key: path, field, isLivePath } = resolved;
    if (!field) return [{ ...sample, path }];
    const { signal, message } = field;
    const metadata = signalMetadata(message, signal);
    const { value, tNs } = sample;
    if (signal.valueTable && !path.endsWith(RAW_SUFFIX)) {
      const label = { path, value, tNs, metadata: { ...metadata, unit: undefined } };
      if (typeof value !== "number") return [label];
      return [
        { ...label, value: enumLabel(signal, value) },
        { path: path + RAW_SUFFIX, value, tNs, metadata }
      ];
    }
    return [
      {
        path,
        tNs,
        metadata,
        value: !isLivePath && typeof value === "number" ? signalValue(signal, value) : value
      }
    ];
  });
}
function parseTopic(topic: string, bytes: Uint8Array, settings: MQTTSettings): LiveValue[] {
  const prefix = settings.topic
    .split("/")
    .slice(
      0,
      settings.topic.split("/").findIndex((p) => p === "+" || p === "#")
    )
    .join("/");
  // Exact filters have no wildcard; their final component is the message name.
  const base =
    settings.topic.includes("+") || settings.topic.includes("#")
      ? prefix
      : settings.topic.split("/").slice(0, -1).join("/");
  const path = clean(base && topic.startsWith(base + "/") ? topic.slice(base.length + 1) : topic);
  const text = new TextDecoder().decode(bytes);
  if (settings.mode === "ascii")
    return text.split(/\r?\n/).flatMap((line) => {
      const index = line.indexOf("=");
      if (index < 1) return [];
      const name = clean(line.slice(0, index).trim());
      const raw = line.slice(index + 1).trim();
      const value =
        raw === "true"
          ? true
          : raw === "false"
          ? false
          : raw !== "" && Number.isFinite(Number(raw))
          ? Number(raw)
          : raw;
      return name ? [{ path: name, value, tNs: null }] : [];
    });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    reportOnce("MQTT", error, "payload that is not JSON on " + topic);
    return [];
  }
  if (settings.mode === "json-per-signal") {
    if (typeof json === "number" && Number.isFinite(json)) return path ? [{ path, value: json, tNs: null }] : [];
    if (!json || typeof json !== "object" || !("v" in json) || !scalar(json.v)) return [];
    return path ? [{ path, value: json.v, tNs: mqttTimestamp("t" in json ? json.t : null) }] : [];
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return [];
  const obj = json as Record<string, unknown>;
  return Object.entries(obj).flatMap(([name, value]) =>
    name !== "t" && scalar(value) ? [{ path: clean(path + "/" + name), value, tNs: mqttTimestamp(obj.t) }] : []
  );
}
export function decodeMQTTCAN(bytes: Uint8Array, timestampPrefix: boolean): LiveValue[] {
  const offset = timestampPrefix ? 8 : 0;
  if (bytes.length !== offset + 13) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tNs = timestampPrefix ? mqttTimestamp(view.getBigUint64(0).toString()) : null;
  const rawId = view.getUint32(offset);
  const extended = (rawId & 0x80000000) !== 0 || rawId > 0x7ff;
  if (rawId & 0x60000000) return []; // SocketCAN remote/error frames are not data frames.
  const id = rawId & 0x1fffffff;
  const dlc = bytes[offset + 4];
  if (dlc > 8) return [];
  return decodeCANFrame(id, extended, bytes.subarray(offset + 5, offset + 5 + dlc), tNs);
}
