// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// What a main process saves between sessions and reads back when it starts. Desktop saves every window and pop-out
// to a file as a layout file. Lite saves its one hub's state to local storage, as it always has: other pages and
// tools read it there. Both read back through the same code, which takes either form.

import { HubState } from "../../shared/HubState";
import { LayoutFile, LayoutHub, LayoutSatellite, parseHubState, parseLayoutFile, singleHubLayout } from "./layouts";
import { MainStore } from "./store";

/** The saved state: a layout file without a version. Desktop writes every window; Lite writes its hub. */
export type SavedState = Pick<LayoutFile, "hubs" | "satellites">;

/** Saves the windows and pop-outs as they are now. */
export function writeSavedState(store: MainStore, hubs: LayoutHub[], satellites: LayoutSatellite[]) {
  const state: SavedState = { hubs, satellites };
  store.write("state", state);
}

/** Saves a hub's state, for a main process with one hub and no pop-outs (Lite): the bare state, not a layout file. */
export function saveHubState(store: MainStore, state: HubState) {
  store.write("state", state);
}

/**
 * Reads the saved state. Null when nothing is saved. An error when what is saved is not a layout, so the caller can
 * set it aside. Lite saves the hub's bare state.
 */
export function readSavedState(store: MainStore): LayoutFile | { error: string } | null {
  const saved = store.read("state");
  if (saved === null) return null;
  const bare = parseHubState(saved);
  return bare === null ? parseLayoutFile(saved) : singleHubLayout("", bare);
}

/** The first hub's saved state, or null when nothing usable is saved. */
export function readHubState(store: MainStore): HubState | null {
  const saved = readSavedState(store);
  return saved === null || "error" in saved ? null : saved.hubs[0].state;
}
