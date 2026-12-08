// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { restoreGrids } from "../hub/splitGrid";
import type { GridPosition } from "./HubState";

enum TabType {
  Documentation,
  LineGraph,
  // 2 and 3 were 2D Field and 3D Field. These values stay reserved for saved layouts.
  Table = 4,
  Console,
  Statistics,
  Video,
  // 8-10 were Joysticks, Swerve and Mechanism (removed); values kept stable for saved layouts.
  // Driver Inputs and Car Dynamics replace Joysticks and Swerve under new values.
  Points = 11,
  Metadata = 12,
  // 13 is the combined Track and laps tab. 14 was the separate Laps tab, which saved layouts can still hold.
  TrackMap = 13,
  Laps = 14,
  Trackside = 15,
  DriverInputs = 16,
  CarDynamics = 17,
  Cells = 18
  // 20-22 were Raw Messages, Log and Image. These values stay reserved for saved layouts.
}

export default TabType;

/** What every process needs to know about a tab type. Hub and satellite factories live in `hub/TabRegistry.ts` and `shared/SatelliteTabs.ts`, keyed by the same type. */
export interface TabDescriptor {
  type: TabType;
  /** The tab's name in menus, satellite titles and the phone header. */
  title: string;
  icon: string;
  /** The letter that opens a new tab with Alt (Option in Lite), or "" for none. */
  accelerator: string;
  /** Listed in the New Tab menus, in the order of `TAB_DESCRIPTORS`. Other types only restore from saved layouts. */
  newTab: boolean;
  /** Can be added in Lite. */
  lite: boolean;
  /** A fixed controls height in pixels (0 hides the controls), or undefined for a height the user drags. */
  controlsHeight: number | undefined;
  /** The phone footer for this tab: the timeline, playback only (the tab navigates time itself), or nothing. */
  phoneFooter: "timeline" | "playback" | "none";
  /** The hub's first tab: an icon without a label, never closed, and not added again from a layout. */
  home?: true;
  /** One per hub. Adding another selects the open one. */
  single?: true;
  /** The tab the phone opens on. */
  phoneDefault?: true;
}

/** Every tab type, in New Tab menu order. Types not in the menu come last. */
export const TAB_DESCRIPTORS: readonly TabDescriptor[] = [
  {
    type: TabType.LineGraph,
    title: "Line Graph",
    icon: "📉",
    accelerator: "G",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "playback"
  },
  {
    type: TabType.TrackMap,
    title: "Track and laps",
    icon: "🏁",
    accelerator: "",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Table,
    title: "Table",
    icon: "🔢",
    accelerator: "T",
    newTab: true,
    lite: true,
    controlsHeight: 0,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Statistics,
    title: "Statistics",
    icon: "📊",
    accelerator: "S",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Console,
    title: "Console",
    icon: "💬",
    accelerator: "C",
    newTab: true,
    lite: true,
    controlsHeight: 0,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Video,
    title: "Video",
    icon: "🎬",
    accelerator: "V",
    newTab: true,
    lite: false,
    controlsHeight: 85,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Trackside,
    title: "Trackside",
    icon: "🚦",
    accelerator: "",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline",
    phoneDefault: true
  },
  {
    type: TabType.Cells,
    title: "Cells",
    icon: "🔋",
    accelerator: "B",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Points,
    title: "Points",
    icon: "📍",
    accelerator: "P",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  },
  {
    type: TabType.DriverInputs,
    title: "Driver Inputs",
    icon: "🎮",
    accelerator: "J",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  },
  {
    type: TabType.CarDynamics,
    title: "Car Dynamics",
    icon: "🏎",
    accelerator: "D",
    newTab: true,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  },
  {
    type: TabType.Metadata,
    title: "Metadata",
    icon: "🔍",
    accelerator: "I",
    newTab: true,
    lite: true,
    controlsHeight: 0,
    phoneFooter: "none",
    single: true
  },
  {
    type: TabType.Documentation,
    title: "Documentation",
    icon: "📖",
    accelerator: "",
    newTab: false,
    lite: true,
    controlsHeight: 0,
    phoneFooter: "none",
    home: true
  },
  {
    type: TabType.Laps,
    title: "Laps",
    icon: "",
    accelerator: "",
    newTab: false,
    lite: true,
    controlsHeight: undefined,
    phoneFooter: "timeline"
  }
];

const DESCRIPTORS = new Map(TAB_DESCRIPTORS.map((descriptor) => [descriptor.type, descriptor]));

/** A type with no descriptor (a reserved value from an old layout) gets an empty one. Restoring filters those out. */
const UNKNOWN: Omit<TabDescriptor, "type"> = {
  title: "",
  icon: "",
  accelerator: "",
  newTab: false,
  lite: false,
  controlsHeight: undefined,
  phoneFooter: "none"
};

export function getTabDescriptor(type: TabType): TabDescriptor {
  return DESCRIPTORS.get(type) ?? { type, ...UNKNOWN };
}

/** The types that can be restored or opened. Reserved values from removed tabs are not among them. */
export function getAllTabTypes(): TabType[] {
  return TAB_DESCRIPTORS.map((descriptor) => descriptor.type);
}

/** The New Tab menu entries, optionally only those Lite can open. */
export function getNewTabDescriptors(lite = false): TabDescriptor[] {
  return TAB_DESCRIPTORS.filter((descriptor) => descriptor.newTab && (!lite || descriptor.lite));
}

export const NEW_TAB_TYPES = getNewTabDescriptors().map((descriptor) => descriptor.type);

/** The tabs a new hub opens with. The second one starts selected. */
export const STARTUP_TABS = [TabType.Documentation, TabType.LineGraph, TabType.TrackMap];

/** The hub template ids that hold a tab type's controls and renderer, and the satellite's renderer template. */
export function controlsTemplateId(type: TabType): string {
  return "controller" + type.toString();
}
export function rendererTemplateId(type: TabType): string {
  return "renderer" + type.toString();
}

/** The title a tab shows in the tab bar when not renamed. The home tab shows only its icon. */
export function getDefaultTabTitle(type: TabType): string {
  const descriptor = getTabDescriptor(type);
  return descriptor.home ? "" : descriptor.title;
}

/** The tab type's full name, including the home tab's. */
export function getTabName(type: TabType): string {
  return getTabDescriptor(type).title;
}

export function getTabIcon(type: TabType): string {
  return getTabDescriptor(type).icon;
}

/** The icon and name, as the New Tab menus show them. */
export function getTabMenuLabel(type: TabType): string {
  return getTabIcon(type) + " " + getTabName(type);
}

/** The Electron accelerator that opens a new tab of this type, or "" for none. */
export function getTabAccelerator(type: TabType): string {
  const letter = getTabDescriptor(type).accelerator;
  return letter ? "Alt+" + letter : "";
}

/**
 * Filters removed tabs and keeps the selected tab or its nearest surviving predecessor. Types in `skip`
 * are dropped too. `grids` are the layout's split views.
 */
export function filterRestorableTabs<T extends { type: TabType; controllerUUID?: string; grid?: GridPosition }>(
  tabs: T[],
  selected: number,
  grids?: unknown,
  skip: TabType[] = []
) {
  const supported = getAllTabTypes().filter((type) => !skip.includes(type));
  const isKept = (tab: T) =>
    supported.includes(tab.type) &&
    (!getTabDescriptor(tab.type).single || tabs.find((other) => other.type === tab.type) === tab);
  const chosen = tabs.slice(0, Math.max(0, selected + 1)).findLast(isKept);
  const restored = restoreGrids(tabs, grids, isKept, (tab) => !getTabDescriptor(tab.type).home);
  let index = restored.tabs.indexOf(chosen!);
  if (index < 0) index = restored.tabs.findIndex((tab) => chosen && tab.controllerUUID === chosen.controllerUUID);
  return {
    tabs: restored.tabs,
    selected: Math.max(0, index),
    ...(restored.grids.length > 0 ? { grids: restored.grids } : {})
  };
}
