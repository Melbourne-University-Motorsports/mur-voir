// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type LineGraphFilter from "../../shared/LineGraphFilter";
import type { Limits } from "../../shared/Trackside";
import type { Units } from "../../shared/units";
import { createUUID } from "../../shared/util";
import type { TimelineBand } from "../Timeline";
import type { TracksideAlertSource } from "../TracksideAlerts";

/** A controller for a single tab. Updates user controls and produces commands to be used by renderers. */
export default interface TabController {
  UUID: string;

  dispose?(): void;

  /** Returns the current state. */
  saveState(): unknown;

  /** Restores to the provided state. */
  restoreState(state: unknown): void;

  /** Refresh based on new log data. */
  refresh(): void;

  /** Notify that the set of assets was updated. */
  newAssets(): void;

  /**
   * Returns the list of fields currently being displayed. This is
   * used to selectively request fields from live sources, and all
   * keys matching the provided prefixes will be made available.
   **/
  getActiveFields(): string[];

  /** Returns whether to display the timeline. */
  showTimeline(): boolean;

  /** Whether the view draws a time axis that scrolls with the live edge (default false). */
  followsLiveTime?(): boolean;

  /** Returns data required by renderers. */
  getCommand(): unknown;

  // Optional capabilities. `Tabs` asks for these instead of checking the tab type.

  /**
   * Fields the tab needs whenever it is open, even while another tab is shown (lap detection inputs).
   * Live sources keep these subscribed even when the tab is hidden. Tabs with the same background
   * inputs return the same supplier function so the host reads it once per query.
   */
  getBackgroundFieldSupplier?(): (() => string[]) | undefined;

  /** Bands drawn behind the timeline (laps). The first open tab that returns some supplies them. */
  getTimelineBands?(): TimelineBand[] | undefined;

  /** Limits and labels for the window-wide alert banner. */
  getAlertConfiguration?(): TracksideAlertSource[];

  /** Sets a field's critical limits, from the limit editor popup. */
  editLimits?(key: string, limits: Limits): void;

  /** Sets an axis's locked range, units and filter, from the axis editor popup. */
  editAxis?(
    legend: string,
    lockedRange: [number, number] | null,
    unitConversion: Units.UIUnitOptions,
    filter: LineGraphFilter
  ): void;

  /** Removes an axis's fields. */
  clearAxis?(legend: string): void;

  /** Shows or hides the enabled-state bands. */
  setRobotModeVisible?(visible: boolean): void;

  /** Receives the time range a renderer shows, or null when it closes, so only that range is loaded. */
  addRendererRange?(uuid: string, range: [number, number] | null): void;

  /** Whether the tab uses the left and right arrow keys itself, so they don't step the selection. */
  capturesArrowKeys?(): boolean;

  /** Receives video decoding progress from the main process. */
  processVideoData?(data: unknown): void;

  /** The selected time and current values, shown in the phone's section header. */
  getHeaderReadouts?(): TabHeaderReadouts;
}

export type TabHeaderReadouts = {
  timeText: string | null;
  items: { label: string; value: string; color: string }[];
};

export class NoopController implements TabController {
  UUID = createUUID();

  saveState(): unknown {
    return null;
  }

  restoreState(): void {}

  refresh(): void {}

  newAssets(): void {}

  getActiveFields(): string[] {
    return [];
  }

  showTimeline(): boolean {
    return false;
  }

  getCommand(): unknown {
    return null;
  }
}

/** Sets up keyboard activation (Enter / Space) for a focusable custom element. */
export function setupKeyboardControls(element: HTMLElement) {
  element.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      element.click();
    }
  });
}
