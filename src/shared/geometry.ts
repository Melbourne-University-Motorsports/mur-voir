// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import Log from "./log/Log";
import { getOrDefault } from "./log/LogUtil";
import LoggableType from "./log/LoggableType";
import { indexArray } from "./util";

export type Translation2d = [number, number]; // meters (x, y)
export type Rotation2d = number; // radians
export type RobotVelocities = { vx: number; vy: number; omega: number };

/** Reads the points of a "Translation2d" or "Translation2d[]" field. */
export function grabTranslations(
  log: Log,
  key: string,
  logType: string,
  timestamp: number,
  uuid?: string
): Translation2d[] {
  const point = (pointKey: string, pointUuid?: string): Translation2d => [
    getOrDefault(log, pointKey + "/x", LoggableType.Number, timestamp, 0, pointUuid),
    getOrDefault(log, pointKey + "/y", LoggableType.Number, timestamp, 0, pointUuid)
  ];
  switch (logType) {
    case "Translation2d":
      return [point(key, uuid)];
    case "Translation2d[]": {
      // A corrupt length cannot allocate more than there are fields
      const length = getOrDefault(log, key + "/length", LoggableType.Number, timestamp, 0, uuid);
      return indexArray(Math.min(length, log.getFieldKeys().length)).map((index) => point(key + "/" + index));
    }
    default:
      return [];
  }
}
