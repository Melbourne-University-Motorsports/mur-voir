// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { alertLine, dbcDefinition, isTracksideLive, Limits, tileLabel, tileState } from "../shared/Trackside";
import { setHidden, setText } from "../shared/domWrite";

export type TracksideAlertSource = { key: string; dbcSignal?: string; low?: number; high?: number };

type AlertItem = Parameters<typeof alertLine>[0][number];
type Entry = {
  key: string;
  label: string;
  profile: AlertItem["profile"];
  limits?: Limits;
  definition: ReturnType<typeof dbcDefinition>;
  field: ReturnType<typeof window.log.getField>;
  time?: number;
  version?: number;
  discard?: number;
  value?: unknown;
  item?: AlertItem;
};

let cache:
  | {
      log: typeof window.log;
      fields: number;
      metadata: number;
      configs: TracksideAlertSource[][];
      entries: Entry[];
      result?: ReturnType<typeof alertLine>;
    }
  | undefined;

function alertEntries(configs: TracksideAlertSource[][]) {
  const log = window.log;
  const fields = log.getFieldKeysVersion();
  const metadata = log.getMetadataVersion();
  if (
    cache?.log === log &&
    cache.fields === fields &&
    cache.metadata === metadata &&
    cache.configs.length === configs.length &&
    cache.configs.every((config, i) => config === configs[i])
  ) {
    return cache;
  }
  const signals = new Map<string, string>();
  const limits: (TracksideAlertSource & Limits)[] = [];
  // The same limits on a field alert once, whether two tiles or two tabs carry them
  const limited = new Set<string>();
  for (const config of configs) {
    for (const source of config) {
      if (source.dbcSignal) signals.set(source.key, source.dbcSignal);
      if (source.low === undefined && source.high === undefined) continue;
      const id = JSON.stringify([source.key, source.low, source.high]);
      if (limited.has(id)) continue;
      limited.add(id);
      limits.push(source);
    }
  }
  const entries: Entry[] = [];
  const add = (key: string, definition: Entry["definition"], limits?: Limits) => {
    entries.push({
      key,
      label: tileLabel(log.getMetadataString(key), key, signals.get(key)),
      profile: log.getChannelProfile(key),
      definition,
      limits,
      field: log.getField(key)
    });
  };
  for (const key of log.getFieldKeys()) {
    const definition = dbcDefinition(log.getMetadataString(key), key);
    if (definition) add(key, definition);
  }
  for (const { key, low, high } of limits) add(key, null, { low, high });
  return (cache = { log, fields, metadata, configs, entries });
}

export function updateTracksideAlerts(element: HTMLElement, configs: TracksideAlertSource[][]) {
  const liveTime = window.selection.getCurrentLiveTime();
  const time = liveTime ?? window.selection.getRenderTime() ?? window.log.getTimestampRange()[1];
  const provider = window.liveStatus;
  const summary = provider?.getLiveStatus();
  const live = isTracksideLive(summary, liveTime);
  const state = alertEntries(configs);
  let changed = state.result === undefined;
  for (const entry of state.entries) {
    const { field, key, limits, profile, definition, label } = entry;
    if (
      live &&
      (summary.backend !== "connected" || !summary.hasFreshData || provider!.getFieldFreshness(key) !== "online")
    ) {
      if (entry.item !== undefined) {
        entry.item = undefined;
        changed = true;
      }
      continue;
    }
    const sampleTime = Math.min(time, field?.getTimestamp(field.getTimestampCount() - 1) ?? -Infinity);
    const version = field?.getDataVersion();
    const discard = field?.getDiscardVersion();
    if (entry.time !== sampleTime || entry.version !== version || entry.discard !== discard) {
      const range = field?.getRange(time, time);
      const value = range && range.timestamps[0] <= time ? range.values[0] : undefined;
      if (!Object.is(entry.value, value)) entry.item = undefined;
      entry.value = value;
      entry.time = sampleTime;
      entry.version = version;
      entry.discard = discard;
    }
    if (entry.item === undefined) {
      const value = entry.value;
      entry.item = {
        tile: tileState(key, value, profile, limits, definition, undefined, label),
        value,
        profile,
        limits,
        fault: definition !== null
      };
      changed = true;
    }
  }
  if (!changed) return;
  const result = (state.result = alertLine(state.entries.flatMap(({ item }) => (item ? [item] : []))));
  setHidden(element, !result.text);
  setText(element, result.text);
  const title = result.detail ? result.text + "\n" + result.detail : result.text;
  if (element.title !== title) element.title = title;
  if (element.dataset.severity !== result.severity) element.dataset.severity = result.severity;
  const active = !!result.text;
  if (document.body.classList.contains("has-trackside-alerts") !== active) {
    document.body.classList.toggle("has-trackside-alerts", active);
  }
}
