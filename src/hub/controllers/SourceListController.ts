// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { SourceListState } from "../../shared/SourceListConfig";
import { createUUID } from "../../shared/util";
import SourceList from "../SourceList";
import TabController from "./TabController";

/**
 * A tab whose fields come from one source list, with settings of its own and the timeline shown. The state
 * saves the list as `sources` beside the settings.
 */
export default abstract class SourceListController implements TabController {
  UUID = createUUID();

  constructor(protected sourceList: SourceList) {}

  dispose() {
    this.sourceList.stop();
  }

  saveState(): unknown {
    return { sources: this.sourceList.getState(), ...this.saveSettings() };
  }

  restoreState(state: unknown): void {
    if (typeof state !== "object" || state === null) return;
    if ("sources" in state) this.sourceList.setState(state.sources as SourceListState);
    this.restoreSettings(state);
  }

  /** The tab's settings, saved beside the sources. */
  protected abstract saveSettings(): object;

  /** Restores the settings from a saved state, after the sources. Ignore missing or invalid values. */
  protected abstract restoreSettings(state: object): void;

  refresh(): void {
    this.sourceList.refresh();
  }

  newAssets(): void {}

  getActiveFields(): string[] {
    return this.sourceList.getActiveFields();
  }

  showTimeline(): boolean {
    return true;
  }

  abstract getCommand(): unknown;
}
