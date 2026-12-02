// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import ExportOptions from "./shared/ExportOptions";
import { bindPopupButtons, connectPopup } from "./shared/popup";

const HELP_URL = "https://docs.advantagescope.org/more-features/export/#options";

const FORMAT = document.getElementById("format") as HTMLInputElement;
const SAMPLING_MODE = document.getElementById("samplingMode") as HTMLInputElement;
const SAMPLING_MODE_AKIT = SAMPLING_MODE.children[2] as HTMLOptionElement;
const SAMPLING_PERIOD = document.getElementById("samplingPeriod") as HTMLInputElement;
const PREFIXES = document.getElementById("prefixes") as HTMLInputElement;
const INCLUDE_GENERATED = document.getElementById("includeGenerated") as HTMLInputElement;
const HELP_BUTTON = document.getElementsByClassName("help-div")[0].firstElementChild as HTMLElement;

connectPopup<{ supportsAkit?: boolean }>(
  (data) => {
    if (data.supportsAkit !== undefined) SAMPLING_MODE_AKIT.disabled = !data.supportsAkit;
  },
  (messagePort) => {
    // Close function
    function confirm() {
      let format: "csv-table" | "csv-list" | "wpilog" | "mcap" = "csv-table";
      if (FORMAT.value === "csv-table") format = "csv-table";
      if (FORMAT.value === "csv-list") format = "csv-list";
      if (FORMAT.value === "wpilog") format = "wpilog";
      if (FORMAT.value === "mcap") format = "mcap";

      let samplingMode: "changes" | "fixed" | "akit" = "changes";
      if (SAMPLING_MODE.value === "changes") samplingMode = "changes";
      if (SAMPLING_MODE.value === "fixed") samplingMode = "fixed";
      if (SAMPLING_MODE.value === "akit") samplingMode = "akit";

      let options: ExportOptions = {
        format: format,
        samplingMode: samplingMode,
        samplingPeriod: Number(SAMPLING_PERIOD.value),
        prefixes: PREFIXES.value,
        includeGenerated: INCLUDE_GENERATED.value === "true"
      };
      messagePort.postMessage(options);
    }

    // Update disabled inputs
    let updateDisabled = () => {
      SAMPLING_PERIOD.disabled = SAMPLING_MODE.value !== "fixed";
    };
    SAMPLING_MODE.addEventListener("change", updateDisabled);
    updateDisabled();

    // Enforce range for period
    SAMPLING_PERIOD.addEventListener("change", () => {
      if (Number(SAMPLING_PERIOD.value) <= 0) {
        SAMPLING_PERIOD.value = "1";
      }
    });

    bindPopupButtons(confirm, () => messagePort.postMessage(null));

    // Help button
    HELP_BUTTON.addEventListener("click", () => {
      messagePort.postMessage(HELP_URL);
    });
  }
);
