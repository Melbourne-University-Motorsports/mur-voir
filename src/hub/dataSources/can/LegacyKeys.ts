// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { PUBLISHER_UNITS } from "./PublisherUnits";
import { bmsKey, bundledCatalogue, RAW_SUFFIX, resolveSignalName } from "./SignalCatalogue";

/**
 * Moves saved layouts from the keys files used up to v0.6.0 to the catalogue's keys:
 * `<NODE>/<Signal>` and `<NODE>/<Message>/<Signal>` (candump, MF4, MQTT, radio), `can<bus>/<Message>/<Signal>`
 * (CSV), and BMS values as `lvb0/voltage` (JSONL, radio) or `Group8/lvb1.soc` (MF4).
 */

/** The current key for an old one, or null if the string isn't an old key. */
export function migrateSignalKey(key: string): string | null {
  const mf4 = key.match(/^Group\d+\/(can[01]\.\w+\.\w+(?:\/raw)?)$/);
  if (mf4) return resolveSignalName(mf4[1])?.key ?? null;
  const bms = key.match(/^(?:Group\d+\/(lvb\d+\.\w+)|(lvb\d+\/\w+))$/);
  if (bms) return bmsKey(bms[1] ?? bms[2].replace("/", "."));
  const raw = key.endsWith(RAW_SUFFIX) ? RAW_SUFFIX : "";
  const parts = key.slice(0, key.length - raw.length).split("/");
  // Bare names and live paths stay: a bare string may be a DBC signal name rather than a key.
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !/^\w+$/.test(part))) return null;
  // An old key starts with a transmitter or a bus, never with a message name.
  if (!/^can[01]$/.test(parts[0]) && !bundledCatalogue().isSender(parts[parts.length - 1], parts[0])) return null;
  const resolved = resolveSignalName(parts.join("/"));
  return resolved === undefined ? null : resolved.key + raw;
}

/** A copy of saved state with every old key replaced, whether it is a value or an object's key. */
export function migrateSignalKeys<T>(state: T): T {
  if (typeof state === "string") return (migrateSignalKey(state) ?? state) as T;
  if (Array.isArray(state)) return state.map((item) => migrateSignalKeys(item)) as T;
  if (typeof state !== "object" || state === null) return state;
  const entries = Object.entries(state);
  const source = state as { logKey?: unknown; logType?: unknown };
  const currentKey = typeof source.logKey === "string" ? migrateSourceKey(source.logKey, source.logType) : undefined;
  const result: { [key: string]: unknown } = {};
  entries.forEach(([key, value]) => {
    const migrated = migrateSignalKey(key);
    // An entry already saved under the current key wins.
    if (migrated !== null && migrated in state) return;
    // Titles are the user's text.
    result[migrated ?? key] =
      key === "title" || key === "dbcSignal"
        ? value
        : key === "logKey" && currentKey !== undefined
        ? currentKey
        : key === "limits" && typeof value === "object" && value !== null
        ? migrateLimits(value)
        : migrateSignalKeys(value);
  });
  return result as T;
}

function migrateSourceKey(key: string, type: unknown): string {
  const migrated = migrateSignalKey(key) ?? (/^\w+$/.test(key) ? resolveSignalName(key)?.key : undefined);
  if (migrated === undefined) return key;
  return type === "Number" && bundledCatalogue().get(migrated)?.signal.valueTable ? migrated + RAW_SUFFIX : migrated;
}

function migrateLimits(limits: object): object {
  const migrated: Record<string, unknown> = {};
  for (const [oldKey, limit] of Object.entries(limits)) {
    const key = migrateSourceKey(oldKey, undefined);
    if (key !== oldKey && key in limits) continue;
    // Old file limits were entered in kOhm. The display has no resistance conversion.
    const inKiloOhm = key !== oldKey && bundledCatalogue().get(key)?.signal.unit === "kOhm";
    migrated[key] =
      inKiloOhm && typeof limit === "object" && limit !== null
        ? Object.fromEntries(
            Object.entries(limit).map(([name, value]) => [
              name,
              (name === "low" || name === "high") && typeof value === "number" ? value * PUBLISHER_UNITS.kOhm[0] : value
            ])
          )
        : limit;
  }
  return migrated;
}
