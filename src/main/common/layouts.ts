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

/**
 * Whether a value has the shape of a hub's saved state. The hub reads the sidebar's width and expanded fields and
 * each tab's type when it restores, so a file missing them is refused here instead of throwing there.
 */
export function isHubState(value: unknown): value is HubState {
  const state = value as Partial<HubState> | null;
  if (typeof state !== "object" || state === null) return false;
  const { sidebar, tabs } = state;
  return (
    typeof sidebar === "object" &&
    sidebar !== null &&
    typeof sidebar.width === "number" &&
    Array.isArray(sidebar.expanded) &&
    typeof tabs === "object" &&
    tabs !== null &&
    typeof tabs.selected === "number" &&
    Array.isArray(tabs.tabs) &&
    tabs.tabs.every((tab) => typeof tab === "object" && tab !== null && typeof tab.type === "number")
  );
}

/**
 * Reads a layout file. Returns an error message for anything else. Lite used to write each hub as its bare state,
 * which still reads.
 */
export function parseLayoutFile(data: unknown): LayoutFile | { error: string } {
  const file = data as { version?: unknown; hubs?: unknown; satellites?: unknown; layout?: unknown } | null;
  if (typeof file !== "object" || file === null)
    return { error: "The selected layout file was not a recognized format." };
  if (Array.isArray(file.layout)) {
    return {
      error:
        "The selected layout file uses an older format which is not compatible with the current version of mur-voir."
    };
  }
  if (!Array.isArray(file.hubs) || file.hubs.length === 0) {
    return { error: "The selected layout file was not a recognized format." };
  }
  const hubs: LayoutHub[] = [];
  for (const hub of file.hubs) {
    if (isHubState(hub?.state)) hubs.push(hub);
    else if (isHubState(hub)) hubs.push({ state: hub });
    else return { error: "The selected layout file was not a recognized format." };
  }
  return {
    version: typeof file.version === "string" ? file.version : "",
    hubs,
    satellites: Array.isArray(file.satellites) ? file.satellites : []
  };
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
