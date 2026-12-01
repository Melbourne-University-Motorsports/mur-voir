// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { DialogText, MainToHub } from "../../shared/MainMessages";
import { MessageSender } from "../../shared/NamedMessage";
import Preferences from "../../shared/Preferences";
import { SourceListConfig } from "../../shared/SourceListConfig";
import { Units } from "../../shared/units";
import { MenuAnchor, MenuEntry } from "./menus";
import { MainStore } from "./store";

/** What the edit range popup (www/editRange.html) asks for: an axis range, or one Trackside critical limit. */
export type EditRangeRequest =
  | { kind: "axis"; range: [number, number] }
  | { kind: "limit"; range: [number | null, number | null]; field: string; unit: string; side: "low" | "high" };

/**
 * What a main process does for one hub window. Electron's main process makes one per window and Lite's main page
 * one for its hub frame; the shared code in this folder only goes through this.
 */
export interface MainHost {
  /** Sends a message to the hub. */
  send: MessageSender<MainToHub>;
  showMenu(items: MenuEntry[], anchor: MenuAnchor): void;
  showMessage(kind: "info" | "error", text: DialogText): void;
  /** Copies text to the clipboard. Resolves to whether that worked. */
  copyText(text: string): Promise<boolean>;
  openLink(url: string): void;
  editRange(request: EditRangeRequest, done: (range: [number | null, number | null]) => void): void;
  editUnitConversion(
    preset: Units.UnitConversionPreset,
    done: (preset: Units.UnitConversionPreset | null) => void
  ): void;
  renameTab(name: string, done: (name: string) => void): void;
  showSourceListHelp(config: SourceListConfig): void;
  store: MainStore;
  /** The saved preferences changed: send them to every page and apply the theme. */
  preferencesChanged(prefs: Preferences): void;
}
