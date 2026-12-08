// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type { LayoutState } from "./LayoutState";
import type TabType from "./TabType";

export interface HubState {
  sidebar: SidebarState;
  tabs: TabsState;
  /** Missing from layouts saved before layout-level state, which kept these values in each tab. */
  layout?: Partial<LayoutState>;
}

export interface SidebarState {
  width: number;
  expanded: string[];
}

export interface TabsState {
  selected: number;
  tabs: TabState[];
  grids?: GridState[];
}

export interface TabState {
  type: TabType;
  title: string;
  controller: unknown;
  controllerUUID: string;
  renderer: unknown;
  controlsHeight: number;
  grid?: GridPosition;
}

export interface GridPosition {
  id: string;
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
}

export interface GridState {
  id: string;
  columns: number[];
  rows: number[];
  focused: string;
  fullScreen: string | null;
  title?: string;
}
