// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Which state a live session is in, and how a data age reads.

export type ConnectionState = "live" | "stale" | "replay" | "connecting" | "offline";

/** The window's live session: null when it has none (nothing open, or a log). */
export type LiveLink = "connected" | "connecting" | "disconnected" | null;

/** How long an attempt to connect or reconnect runs before it reads as offline. */
export const CONNECT_GRACE_MS = 10000;

/**
 * The link of an open live session. Sources retry for as long as they are open, so an attempt that has
 * run past the grace period counts as disconnected until it succeeds.
 *
 * @param connected The source is active and its backend is connected
 * @param open The connection still exists, so it can still succeed
 * @param attemptMs How long since the attempt began, or since the link was lost
 */
export function liveLink(connected: boolean, open: boolean, attemptMs: number): LiveLink {
  if (connected) return "connected";
  return open && attemptMs < CONNECT_GRACE_MS ? "connecting" : "disconnected";
}

/**
 * `hasFreshData` is the live source's own verdict, from the same thresholds as each field's freshness.
 * Returns null without a live session, when there is no live edge to report or go to.
 */
export function connectionState(
  link: LiveLink,
  hasFields: boolean,
  atLiveEdge: boolean,
  hasFreshData: boolean
): ConnectionState | null {
  if (link === null) return null;
  if (link === "connecting") return "connecting";
  if (link === "disconnected") return "offline";
  // Before the first data there is no live edge to leave
  if (hasFields && !atLiveEdge) return "replay";
  return hasFreshData ? "live" : "stale";
}

/** Whole seconds, then minutes and hours past 120 of the smaller unit: "4s", "3m", "2h". */
export function formatDuration(seconds: number): string {
  let unit = "s";
  if (seconds > 120) {
    seconds /= 60;
    unit = "m";
  }
  if (seconds > 120) {
    seconds /= 60;
    unit = "h";
  }
  return Math.floor(seconds).toString() + unit;
}
