// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { connectionState } from "../shared/ConnectionStatus";
import { ActiveFaultBit, classifyDBCFault } from "../shared/DBCFault";
import { ChannelSettings, limitsInUnit } from "../shared/LayoutState";
import { SelectionMode } from "../shared/Selection";
import {
  AlertItem,
  alertLine,
  alertText,
  dbcDefinition,
  isTracksideLive,
  Limits,
  tileLabel,
  tileState
} from "../shared/Trackside";
import { setHidden, setText } from "../shared/domWrite";
import { liveClock } from "./FrameScheduler";
import { isMobileLayout } from "./MobileLayout";
import type Session from "./Session";

export type TracksideAlertSource = { key: string; dbcSignal?: string } & ChannelSettings;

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
    }
  | undefined;

let lastMobileState: string | null = null;
let lastAwaitingCar = false;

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
  const limits: TracksideAlertSource[] = [];
  // The same limits on a field alert once, whether two tiles or two tabs carry them
  const limited = new Set<string>();
  for (const config of configs) {
    for (const source of config) {
      if (source.dbcSignal) signals.set(source.key, source.dbcSignal);
      if (source.low === undefined && source.high === undefined) continue;
      const id = JSON.stringify([source.key, source.low, source.high, source.lowUnit, source.highUnit]);
      if (limited.has(id)) continue;
      limited.add(id);
      limits.push(source);
    }
  }
  const entries: Entry[] = [];
  const add = (key: string, definition: Entry["definition"], limits?: ChannelSettings) => {
    const profile = log.getChannelProfile(key);
    entries.push({
      key,
      label: tileLabel(log.getMetadataString(key), key, signals.get(key)),
      profile,
      definition,
      limits: limitsInUnit(limits, profile.to ?? profile.unit),
      field: log.getField(key)
    });
  };
  for (const key of log.getFieldKeys()) {
    const definition = dbcDefinition(log.getMetadataString(key), key);
    if (definition) add(key, definition);
  }
  for (const source of limits) add(source.key, null, source);
  return (cache = { log, fields, metadata, configs, entries });
}

export function updateTracksideAlerts(
  element: HTMLElement,
  configs: TracksideAlertSource[][],
  session: Pick<Session, "liveStatus" | "getLiveLink">
) {
  const liveTime = liveClock.time();
  const time = liveTime ?? window.selection.getRenderTime() ?? window.log.getTimestampRange()[1];
  const provider = session.liveStatus;
  const summary = provider?.getLiveStatus();
  const live = isTracksideLive(summary, liveTime);
  const previousState = cache;
  const state = alertEntries(configs);
  let changed = state !== previousState;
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

  const mobile = isMobileLayout();
  if (mobile) {
    // The same check as the live status in the footer: connected, at the live edge, and the car is silent
    const awaitingCar =
      connectionState(
        session.getLiveLink(),
        window.log.getFieldKeys().length > 0,
        window.selection.getMode?.() === SelectionMode.Locked,
        summary?.hasFreshData ?? true
      ) === "stale";
    if (changed || lastMobileState === null || awaitingCar !== lastAwaitingCar) {
      renderMobileAlerts(element, state.entries, awaitingCar);
      lastAwaitingCar = awaitingCar;
    }
    return;
  }

  if (lastMobileState !== null) {
    lastMobileState = null;
    changed = true;
  }
  if (!changed) return;
  const result = alertLine(state.entries.flatMap(({ item }) => (item ? [item] : [])));
  setHidden(element, !result.text);
  setText(element, result.text);
  const title = result.detail ? result.text + "\n" + result.detail : result.text;
  if (element.title !== title) element.title = title;
  if (element.dataset.severity !== result.severity) element.dataset.severity = result.severity;
  document.body.classList.toggle("has-trackside-alerts", Boolean(result.text));
}

type AlertRow = Pick<ActiveFaultBit, "severity" | "description">;

/**
 * One row per active fault bit, with the same text as the Trackside tile's fault list, then one per other fault
 * state or broken limit. Critical rows come first.
 */
function mobileAlertRows(entries: Entry[]): AlertRow[] {
  const alerts: AlertRow[] = [];
  for (const { definition, item } of entries) {
    if (!item) continue;
    const { tile, value } = item;
    if (tile.severity === "ok") continue;
    const bits = definition && classifyDBCFault(definition, value)?.bits;
    if (bits?.length) {
      alerts.push(...bits.map(({ severity, description }) => ({ severity, description })));
    } else {
      alerts.push({ severity: tile.severity, description: alertText(item) });
    }
  }
  return alerts.sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical"));
}

function renderMobileAlerts(element: HTMLElement, entries: Entry[], awaitingCar: boolean) {
  const rows = mobileAlertRows(entries);
  const key = JSON.stringify([rows, awaitingCar]);
  if (key === lastMobileState) return;
  lastMobileState = key;

  const first = rows[0];
  const visible = first !== undefined || awaitingCar;
  setHidden(element, !visible);
  document.body.classList.toggle("has-trackside-alerts", visible);
  element.title = "";
  element.dataset.severity = first?.severity ?? "muted";

  if (!first) {
    setText(element, awaitingCar ? "Base connected, no car data" : "");
    return;
  }

  let summary = element.querySelector<HTMLButtonElement>(".trackside-alerts-summary");
  let detail = element.querySelector<HTMLUListElement>(".trackside-alerts-detail");
  if (!summary || !detail) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "trackside-alerts-summary";
    const list = document.createElement("ul");
    list.className = "trackside-alerts-detail";
    list.id = "trackside-alerts-detail";
    list.hidden = true;
    button.addEventListener("click", () => {
      if (button.disabled) return;
      list.hidden = !list.hidden;
      button.setAttribute("aria-expanded", String(!list.hidden));
    });
    element.replaceChildren(button, list);
    summary = button;
    detail = list;
  }

  const text = (className: string, value: string) => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = value;
    return span;
  };
  const severity = (row: AlertRow) => (row.severity === "critical" ? "Critical" : "Warning");
  summary.replaceChildren(
    text("trackside-alert-severity", severity(first)),
    text("trackside-alert-name", first.description)
  );
  const others = rows.slice(1);
  const expandable = others.length > 0;
  if (expandable) summary.append(text("trackside-alert-count", "+" + others.length));
  // With nothing behind the header it is plain text: no chevron, and it comes back collapsed
  summary.disabled = !expandable;
  if (!expandable) detail.hidden = true;
  if (expandable) {
    summary.setAttribute("aria-expanded", String(!detail.hidden));
    summary.setAttribute("aria-controls", detail.id);
  } else {
    summary.removeAttribute("aria-expanded");
    summary.removeAttribute("aria-controls");
  }
  detail.replaceChildren(
    ...others.map((row) => {
      const item = document.createElement("li");
      item.dataset.severity = row.severity;
      item.append(text("trackside-alert-severity", severity(row)), text("", row.description));
      return item;
    })
  );
}
