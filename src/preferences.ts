// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { bindPopupButtons, connectPopup } from "./shared/popup";
import Preferences from "./shared/Preferences";

const THEME = document.getElementById("theme") as HTMLInputElement;
const COLOR_SCHEME = document.getElementById("colorScheme") as HTMLInputElement;
const ROBOT_ADDRESS = document.getElementById("robotAddress") as HTMLInputElement;
const DBC_FOLDER = document.getElementById("dbcFolder") as HTMLInputElement;
const LIVE_SUBSCRIBE_MODE = document.getElementById("liveSubscribeMode") as HTMLInputElement;
const LIVE_DISCARD = document.getElementById("liveDiscard") as HTMLInputElement;
const TIMESTAMPS = document.getElementById("timestamps") as HTMLInputElement;

connectPopup<{ platform: string; prefs: Preferences }>((data, messagePort) => {
  let platform = data.platform;
  let oldPrefs = data.prefs;

  // Update values
  switch (platform) {
    case "linux":
      (THEME.children[0] as HTMLElement).hidden = true;
      break;

    case "lite":
      document.body.classList.add("lite");
      break;
  }
  THEME.value = oldPrefs.theme;
  COLOR_SCHEME.value = oldPrefs.colorScheme;
  ROBOT_ADDRESS.value = oldPrefs.robotAddress;
  DBC_FOLDER.value = oldPrefs.dbcFolder;
  LIVE_SUBSCRIBE_MODE.value = oldPrefs.liveSubscribeMode;
  LIVE_DISCARD.value = oldPrefs.liveDiscard.toString();
  TIMESTAMPS.value = oldPrefs.timestamps;

  // Close function
  function close(useNewPrefs: boolean) {
    if (useNewPrefs) {
      let theme: "light" | "dark" | "system" = "system";
      if (THEME.value === "light") theme = "light";
      if (THEME.value === "dark") theme = "dark";
      if (THEME.value === "system") theme = "system";

      let liveSubscribeMode: "low-bandwidth" | "logging" = "low-bandwidth";
      if (LIVE_SUBSCRIBE_MODE.value === "low-bandwidth") liveSubscribeMode = "low-bandwidth";
      if (LIVE_SUBSCRIBE_MODE.value === "logging") liveSubscribeMode = "logging";

      let timestamps: "start-zero" | "original" = "start-zero";
      if (TIMESTAMPS.value === "start-zero") timestamps = "start-zero";
      if (TIMESTAMPS.value === "original") timestamps = "original";

      let newPrefs: Preferences = {
        theme: theme,
        colorScheme: COLOR_SCHEME.value === "outdoor" ? "outdoor" : "standard",
        robotAddress: ROBOT_ADDRESS.value,
        liveMode: oldPrefs.liveMode,
        liveSubscribeMode: liveSubscribeMode,
        liveDiscard: Number(LIVE_DISCARD.value),
        mqttConnections: oldPrefs.mqttConnections ?? {},
        userAssetsFolder: oldPrefs.userAssetsFolder,
        dbcFolder: DBC_FOLDER.value.trim(),
        hasScrolledLineGraph: oldPrefs.hasScrolledLineGraph,
        hasScrolledTimeline: oldPrefs.hasScrolledTimeline,
        prefersFTC: oldPrefs.prefersFTC,
        timestamps: timestamps
      };
      messagePort.postMessage(newPrefs);
    } else {
      messagePort.postMessage(oldPrefs);
    }
  }

  bindPopupButtons(
    () => close(true),
    () => close(false)
  );
});
