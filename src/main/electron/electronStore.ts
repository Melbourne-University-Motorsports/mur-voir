// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import fs from "fs";
import jsonfile from "jsonfile";
import { MainStore, StoreKey } from "../common/store";
import { PREFS_FILENAME, RECENT_UNITS_FILENAME, STATE_FILENAME, TYPE_MEMORY_FILENAME } from "./ElectronConstants";

/** Desktop keeps what the main process saves in JSON files in the user data folder. */
const STORE_FILES: Record<StoreKey, string> = {
  prefs: PREFS_FILENAME,
  "type-memory": TYPE_MEMORY_FILENAME,
  "recent-units": RECENT_UNITS_FILENAME,
  state: STATE_FILENAME
};

export const electronStore: MainStore = {
  read(key) {
    try {
      return fs.existsSync(STORE_FILES[key]) ? jsonfile.readFileSync(STORE_FILES[key]) : null;
    } catch {
      return null;
    }
  },
  write(key, value) {
    jsonfile.writeFileSync(STORE_FILES[key], value);
  }
};
