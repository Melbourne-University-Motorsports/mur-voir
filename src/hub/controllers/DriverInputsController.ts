// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { DriverInputsRendererCommand } from "../../shared/renderers/DriverInputsRenderer";
import SourceList from "../SourceList";
import { numberPreview, sourceNumberAt } from "./DbcFields";
import DriverInputsController_Config from "./DriverInputsController_Config";
import SourceListController from "./SourceListController";

export default class DriverInputsController extends SourceListController {
  // Last valid brake scale, so unfinished input text never reaches a command or layout
  private brakeScale = 1000;
  private BRAKE_SCALE: HTMLInputElement;

  constructor(root: HTMLElement) {
    super(
      new SourceList(root.firstElementChild as HTMLElement, DriverInputsController_Config, [], undefined, numberPreview)
    );
    let settings = root.getElementsByClassName("driver-inputs-settings")[0] as HTMLElement;
    this.BRAKE_SCALE = settings.getElementsByClassName("brake-scale")[0] as HTMLInputElement;

    // Enforce ranges
    this.brakeScale = Number(this.BRAKE_SCALE.value);
    this.BRAKE_SCALE.addEventListener("change", () => {
      if (!Number.isFinite(Number(this.BRAKE_SCALE.value)) || Number(this.BRAKE_SCALE.value) <= 0)
        this.BRAKE_SCALE.value = "1000";
      this.brakeScale = Number(this.BRAKE_SCALE.value);
    });
  }

  protected saveSettings() {
    return { brakeScale: this.brakeScale };
  }

  protected restoreSettings(state: object) {
    if (
      "brakeScale" in state &&
      typeof state.brakeScale === "number" &&
      Number.isFinite(state.brakeScale) &&
      state.brakeScale > 0
    ) {
      this.BRAKE_SCALE.value = state.brakeScale.toString();
    }
    this.brakeScale = Number(this.BRAKE_SCALE.value);
  }

  getCommand(): DriverInputsRendererCommand {
    let time = window.selection.getRenderTime();
    if (time === null) time = window.log.getTimestampRange()[1];

    let sources = this.sourceList.getState();
    return {
      steering: sourceNumberAt(sources, "steering", time, "degrees"),
      throttle: sourceNumberAt(sources, "throttle", time, "percent"),
      brakeFront: sourceNumberAt(sources, "brakeFront", time, "psi"),
      brakeRear: sourceNumberAt(sources, "brakeRear", time, "psi"),
      brakeScale: this.brakeScale
    };
  }
}
