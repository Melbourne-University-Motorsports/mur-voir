// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { DriverInputsRendererCommand } from "../../shared/renderers/DriverInputsRenderer";
import LayoutStore from "../LayoutStore";
import SourceList from "../SourceList";
import { numberPreview, sourceNumberAt } from "./DbcFields";
import DriverInputsController_Config from "./DriverInputsController_Config";
import SourceListController from "./SourceListController";

export default class DriverInputsController extends SourceListController {
  // The brake scale is the car profile's. Unfinished input text never reaches it.
  private BRAKE_SCALE: HTMLInputElement;
  private syncedVersion = -1;
  private unsubscribe = () => {};

  constructor(
    root: HTMLElement,
    private layout = new LayoutStore()
  ) {
    super(
      new SourceList(root.firstElementChild as HTMLElement, DriverInputsController_Config, [], undefined, numberPreview)
    );
    let settings = root.getElementsByClassName("driver-inputs-settings")[0] as HTMLElement;
    this.BRAKE_SCALE = settings.getElementsByClassName("brake-scale")[0] as HTMLInputElement;

    // Enforce ranges
    this.BRAKE_SCALE.addEventListener("change", () => {
      this.layout.setCar({ brakeScale: Number(this.BRAKE_SCALE.value) });
      this.syncInputs(true);
    });
    this.syncInputs(true);
    this.unsubscribe = layout.subscribe(() => this.syncInputs());
  }

  /** Shows the car profile, including edits made in another tab. Typing keeps its text. */
  private syncInputs(edited = false) {
    if (!edited && (this.syncedVersion === this.layout.version || document.activeElement === this.BRAKE_SCALE)) return;
    this.syncedVersion = this.layout.version;
    this.BRAKE_SCALE.value = this.layout.getCar().brakeScale.toString();
  }

  dispose() {
    super.dispose();
    this.unsubscribe();
  }

  protected saveSettings() {
    return {};
  }

  // The brake scale is the layout's, which restores before the tabs.
  protected restoreSettings() {
    this.syncInputs(true);
  }

  refresh(): void {
    super.refresh();
    this.syncInputs();
  }

  getCommand(): DriverInputsRendererCommand {
    this.syncInputs();
    let time = window.selection.getRenderTime();
    if (time === null) time = window.log.getTimestampRange()[1];

    let sources = this.sourceList.getState();
    return {
      steering: sourceNumberAt(sources, "steering", time, "degrees"),
      throttle: sourceNumberAt(sources, "throttle", time, "percent"),
      brakeFront: sourceNumberAt(sources, "brakeFront", time, "psi"),
      brakeRear: sourceNumberAt(sources, "brakeRear", time, "psi"),
      brakeScale: this.layout.getCar().brakeScale
    };
  }
}
