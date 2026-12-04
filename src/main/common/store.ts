// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// What the main process keeps between sessions: JSON files on desktop, local storage in Lite.

import Preferences, { DEFAULT_PREFS, mergePreferences } from "../../shared/Preferences";
import { SourceListTypeMemory } from "../../shared/SourceListConfig";
import { Units } from "../../shared/units";

export type StoreKey = "prefs" | "type-memory" | "recent-units" | "state";

/** Reads and writes JSON values. A missing or unreadable value reads as null. */
export interface MainStore {
  read(key: StoreKey): unknown;
  write(key: StoreKey, value: unknown): void;
}

/** The saved preferences over the defaults. */
export function readPreferences(store: MainStore): Preferences {
  const prefs: Preferences = { ...DEFAULT_PREFS, mqttConnections: {} };
  const saved = store.read("prefs");
  if (saved !== null && typeof saved === "object") mergePreferences(prefs, saved);
  return prefs;
}

/** Merges a change into the saved preferences, saves them and returns them. */
export function updatePreferences(store: MainStore, change: object): Preferences {
  const prefs = readPreferences(store);
  mergePreferences(prefs, change);
  store.write("prefs", prefs);
  return prefs;
}

export function readTypeMemory(store: MainStore): SourceListTypeMemory | null {
  const saved = store.read("type-memory");
  return saved !== null && typeof saved === "object" ? (saved as SourceListTypeMemory) : null;
}

/** Merges the hub's remembered field types into the saved ones; writes only when something changed. */
export function saveTypeMemory(store: MainStore, update: SourceListTypeMemory) {
  const saved = readTypeMemory(store);
  const typeMemory: SourceListTypeMemory = saved ?? {};
  const before = JSON.stringify(typeMemory);
  Object.entries(update).forEach(([memoryId, fields]) => {
    typeMemory[memoryId] = memoryId in typeMemory ? { ...typeMemory[memoryId], ...fields } : fields;
  });
  if (saved === null || JSON.stringify(typeMemory) !== before) store.write("type-memory", typeMemory);
}

export function readRecentUnits(store: MainStore): Units.UnitConversionPreset[] {
  const saved = store.read("recent-units");
  return Array.isArray(saved) ? saved : [];
}

/** Puts a unit conversion first in the recent list, which keeps Units.MAX_RECENT_UNITS. */
export function addRecentUnits(store: MainStore, preset: Units.UnitConversionPreset) {
  const key = JSON.stringify(preset);
  if (key === JSON.stringify(Units.NoopUnitConversion)) return;
  const recent = readRecentUnits(store).filter((other) => JSON.stringify(other) !== key);
  recent.unshift(preset);
  store.write("recent-units", recent.slice(0, Units.MAX_RECENT_UNITS));
}
