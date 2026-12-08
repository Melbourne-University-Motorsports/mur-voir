// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Layout files (File > Export Layout and Import Layout) and what a hub is sent when it starts. Desktop and Lite
// write the same file format, so a layout saved by one opens in the other.

import { AdvantageScopeAssets } from "../../shared/AdvantageScopeAssets";
import { HubState } from "../../shared/HubState";
import { MainToHub, SatelliteState } from "../../shared/MainMessages";
import { MessageSender } from "../../shared/NamedMessage";
import Preferences from "../../shared/Preferences";
import { SourceListTypeMemory } from "../../shared/SourceListConfig";

/** Where a window was on screen. Lite writes hubs without one. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LayoutHub = Partial<WindowBounds> & { state: HubState };

/** A desktop pop-out. `hubIndex` is its hub's index in `hubs`; older files only have the tab's `uuid`. */
export type LayoutSatellite = WindowBounds & { state: SatelliteState; uuid: string; hubIndex?: number };

export interface LayoutFile {
  version: string;
  hubs: LayoutHub[];
  satellites: LayoutSatellite[];
}

/** A layout file with one hub and no pop-outs, as Lite exports it. */
export function singleHubLayout(version: string, state: HubState): LayoutFile {
  return { version, hubs: [{ state }], satellites: [] };
}

/** The width of a sidebar that was saved without one. */
const DEFAULT_SIDEBAR_WIDTH = 300;

/**
 * Reads a hub's saved state, or returns null for anything else. A hub cannot restore without a sidebar and a list of
 * tabs, so a value missing either is refused here instead of throwing there. Other missing fields get their
 * defaults. The hub drops tabs whose type it does not know.
 */
export function parseHubState(value: unknown): HubState | null {
  const state = value as Partial<HubState> | null;
  if (typeof state !== "object" || state === null) return null;
  const { sidebar, tabs } = state;
  if (typeof sidebar !== "object" || sidebar === null) return null;
  if (typeof tabs !== "object" || tabs === null || !Array.isArray(tabs.tabs)) return null;
  if (tabs.tabs.some((tab) => tab === null || tab === undefined)) return null;
  const width = sidebar.width ?? DEFAULT_SIDEBAR_WIDTH;
  const expanded = sidebar.expanded ?? [];
  if (typeof width !== "number" || !Array.isArray(expanded)) return null;
  return {
    ...state,
    sidebar: { ...sidebar, width, expanded },
    tabs: { ...tabs, selected: tabs.selected ?? 0 }
  };
}

/**
 * Reads a layout file. Returns an error message for anything else. Lite used to write each hub as its bare state,
 * which still reads. A file may omit its pop-outs, but each one it lists must have its state.
 */
export function parseLayoutFile(data: unknown): LayoutFile | { error: string } {
  const unrecognized = { error: "The selected layout file was not a recognized format." };
  const file = data as { version?: unknown; hubs?: unknown; satellites?: unknown; layout?: unknown } | null;
  if (typeof file !== "object" || file === null) return unrecognized;
  if (Array.isArray(file.layout)) {
    return {
      error:
        "The selected layout file uses an older format which is not compatible with the current version of mur-voir."
    };
  }
  if (!Array.isArray(file.hubs) || file.hubs.length === 0) return unrecognized;
  const hubs: LayoutHub[] = [];
  for (const hub of file.hubs) {
    const wrapped = parseHubState(hub?.state);
    const bare = wrapped === null ? parseHubState(hub) : null;
    if (wrapped !== null) hubs.push({ ...hub, state: wrapped });
    else if (bare !== null) hubs.push({ state: bare });
    else return unrecognized;
  }
  const satellites = file.satellites === undefined ? [] : file.satellites;
  if (!Array.isArray(satellites) || !satellites.every((satellite) => (satellite?.state ?? null) !== null)) {
    return unrecognized;
  }
  return { version: typeof file.version === "string" ? file.version : "", hubs, satellites };
}

/** The index in `hubs` of a pop-out's hub, or -1. */
export function satelliteHubIndex(hubs: LayoutHub[], satellite: LayoutSatellite): number {
  if (satellite.hubIndex !== undefined) {
    const index = satellite.hubIndex;
    return Number.isInteger(index) && index >= 0 && index < hubs.length ? index : -1;
  }
  // Older layouts have only the tab UUID. Use the first matching hub in saved order.
  return hubs.findIndex((hub) => hub.state.tabs.tabs.some((tab) => tab.controllerUUID === satellite.uuid));
}

/** Adds the hubs and pop-outs of more layout files of the same version after the first one's. */
export function mergeLayoutFiles(first: LayoutFile, others: LayoutFile[]): LayoutFile {
  const merged: LayoutFile = { ...first, hubs: [...first.hubs], satellites: [...first.satellites] };
  for (const other of others) {
    if (other.version !== first.version) continue;
    const hubOffset = merged.hubs.length;
    merged.hubs.push(...other.hubs);
    merged.satellites.push(
      ...other.satellites.flatMap((satellite) => {
        const index = satelliteHubIndex(other.hubs, satellite);
        return index < 0 ? [] : [{ ...satellite, hubIndex: index + hubOffset }];
      })
    );
  }
  return merged;
}

/** What a hub is sent when it starts. */
export interface HubStart {
  version: MainToHub["set-version"];
  preferences: Preferences;
  /** Lite loads its assets while the hub starts; they go out after the preferences. */
  assets: AdvantageScopeAssets | Promise<AdvantageScopeAssets>;
  typeMemory: SourceListTypeMemory | null;
  /** The layout to restore, if any. */
  state: HubState | null;
  /** Called before the preferences go out, which may start live data. */
  beforePreferences?: () => void;
  /** Called after the layout is restored and before the hub shows. */
  afterState?: () => void;
}

/**
 * Starts a hub. The layout goes before "show-when-ready", so the hub has restored it before it shows or saves
 * its own layout.
 */
export async function startHub(send: MessageSender<MainToHub>, start: HubStart) {
  send("set-version", start.version);
  start.beforePreferences?.();
  send("set-preferences", start.preferences);
  send("set-assets", await start.assets);
  if (start.typeMemory !== null) send("restore-type-memory", start.typeMemory);
  if (start.state !== null) send("restore-state", start.state);
  start.afterState?.();
  send("show-when-ready");
}
