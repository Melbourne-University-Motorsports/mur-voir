// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

export function validateTopicFilter(topic: string): boolean {
  return (
    topic.length > 0 &&
    !topic.includes("\0") &&
    topic
      .split("/")
      .every(
        (part, i, parts) =>
          (!part.includes("#") || (part === "#" && i === parts.length - 1)) && (!part.includes("+") || part === "+")
      )
  );
}
// Credentials are deliberately session-only and never part of preferences or a layout.
export const mqttCredentials = new Map<string, { username: string; password: string }>();
