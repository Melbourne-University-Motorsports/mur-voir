// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/** The mediamtx path of the car camera. */
export const CAR_VIDEO_PATH = "/video/car/whep";
/** The port of mediamtx's WebRTC server, next to the telemetry backend on mur-base. */
const WHEP_PORT = "8889";
/** The port the telemetry backend listens on directly, without a proxy in front. */
const BACKEND_PORT = "8080";

/**
 * The car camera's WHEP endpoint for a MUR Telemetry address. A direct backend address (`http://host:8080`)
 * maps to mediamtx on the same host (`http://host:8889/video/car/whep`). Any other address is a proxy (hosted
 * Lite, lite-serve) that serves `/video/` on the same origin.
 */
export function carWhepUrl(murAddress: string): string | null {
  let url: URL;
  try {
    url = new URL(murAddress);
  } catch {
    return null;
  }
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.port === BACKEND_PORT) url.port = WHEP_PORT;
  return url.origin + CAR_VIDEO_PATH;
}
