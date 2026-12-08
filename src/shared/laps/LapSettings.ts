// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type { LapConfig } from "./LapEngine";

/** Which fields lap detection uses. The lap service owns the live copy; commands carry it. */
export type LapSettings = {
  latitude: string;
  longitude: string;
  frontLeft: string;
  frontRight: string;
  speed: string;
  rpm: string;
  yaw: string;
  counter: string;
  beacon: string;
  config: LapConfig;
};
/** Lap settings with the car constants they convert speeds with. */
export type LapSetup = LapSettings & { radius: number; ratio: number };
