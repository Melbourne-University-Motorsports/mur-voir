// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { TabState } from "../shared/HubState";
import { LayoutMode } from "../shared/renderers/RenderContext";
import TabRenderer from "../shared/renderers/TabRenderer";
import { SatelliteEncoding } from "../shared/SatelliteTabs";
import TabType from "../shared/TabType";
import TabController from "./controllers/TabController";
import LayoutStore from "./LayoutStore";

/** One open tab: its controller and renderer, and the elements each shell shows them in. */
export type TabEntry = PhoneSection & {
  type: TabType;
  title: string;
  titleElement: HTMLElement;
  controlsElement: HTMLElement;
  rendererElement: HTMLElement;
  controller: TabController;
  renderer: TabRenderer;
  satelliteEncoding: SatelliteEncoding | undefined;
  controlsHeight: number;
};

/**
 * The section around a tab's renderer, with the phone's tab header, value readouts and measure button. Every tab gets
 * one so either shell can show it; the desktop hides the header and readouts.
 */
export type PhoneSection = {
  sectionElement: HTMLElement;
  sectionTitleElement: HTMLElement;
  sectionTimeElement: HTMLElement;
  sectionReadoutElement: HTMLElement;
  /** The phone measurement controls of a renderer that takes them, shown in the footer above the tabs. */
  measureElement: HTMLElement | null;
  lastReadoutKey: string;
};

/** What a shell may read and do on the tab list. Tabs implements it. */
export interface TabsShellHost {
  readonly tabList: readonly TabEntry[];
  /** What every tab of the layout shares, for a tab the shell adds with its bundled limits. */
  readonly layout: LayoutStore;
  getSelectedTab(): number;
  setSelected(index: number): void;
  addTab(type: TabType): void;
  restoreTab(index: number, state: TabState): void;
  close(index: number): void;
  canCloseSelectedTab(): boolean;
  tabDisplayName(tab: TabEntry): string;
  /** The desktop's docked controls: sized from the tab's saved height and the window. */
  updateDockedControls(): void;
  /** Toggles the desktop's docked controls. */
  toggleDockedControls(): void;
  updateControlsHeight(): void;
}

/**
 * The window chrome around the tabs: the desktop's title bar tabs and docked controls, or the phone's tab strip,
 * controls sheet and drawer. Tabs owns the tab list and asks the shell how to show it.
 */
export interface TabsShell {
  readonly layout: LayoutMode;
  /** Picks the tab to show at startup, after a layout is restored, or when this shell takes over. */
  chooseTab(host: TabsShellHost, reason: "startup" | "restore" | "enter"): void;
  /** The tab the shell shows instead of `index`, or `index` itself. */
  shownTab(host: TabsShellHost, index: number): number;
  /** Whether a tab's title is hidden from the tab strip. */
  hidesTitle(host: TabsShellHost, tab: TabEntry): boolean;
  /** Runs after the tab strip and sections match the tab list. */
  afterElementsUpdate(host: TabsShellHost): void;
  /** Whether shell chrome covers the selected tab, so it can skip drawing. */
  coversTab(): boolean;
  /** Runs after the selected tab draws a frame. */
  afterRender(tab: TabEntry): void;
  /** Changes when the controls need sizing again. */
  controlsKey(): string;
  updateControls(host: TabsShellHost): void;
  controlsVisible(host: TabsShellHost): boolean;
  toggleControls(host: TabsShellHost): void;
  /** Whether a click on a tab title selects it. The desktop selects on press, so it can drag. */
  readonly selectsOnTitleClick: boolean;
  /** Runs after a tab is added; `interactive` when the user added it. */
  afterTabAdded(host: TabsShellHost, tab: TabEntry, interactive: boolean): void;
  /** Whether the timeline shows for the tab, and whether the footer has nothing in it. */
  timeline(tab: TabEntry, hasData: boolean, liveHidden: boolean): { show: boolean; empty: boolean };
}

/** The stock desktop window: tabs in the title bar and resizable controls docked below the tab. */
export class DesktopShell implements TabsShell {
  readonly layout = "desktop";
  readonly selectsOnTitleClick = false;

  chooseTab(host: TabsShellHost, reason: "startup" | "restore" | "enter") {
    if (reason === "startup") host.setSelected(1);
  }
  shownTab(_: TabsShellHost, index: number) {
    return index;
  }
  hidesTitle() {
    return false;
  }
  afterElementsUpdate() {}
  coversTab() {
    return false;
  }
  afterRender() {}
  controlsKey() {
    return "desktop";
  }
  updateControls(host: TabsShellHost) {
    host.updateDockedControls();
  }
  controlsVisible(host: TabsShellHost) {
    return host.tabList[host.getSelectedTab()]?.controlsHeight > 0;
  }
  toggleControls(host: TabsShellHost) {
    host.toggleDockedControls();
  }
  afterTabAdded() {}
  timeline(tab: TabEntry) {
    return { show: tab.controller.showTimeline(), empty: false };
  }
}
