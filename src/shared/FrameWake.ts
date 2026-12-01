// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/**
 * Lets shared code ask for smooth frames after input without importing the hub's frame scheduler. The hub registers
 * its scheduler; a satellite registers nothing, since it draws on each message from the hub.
 */
let wake: (durationMs?: number) => void = () => {};

export function setFrameWake(callback: (durationMs?: number) => void) {
  wake = callback;
}

/** Keeps frames at display rate for a while after input. */
export function wakeFrames(durationMs?: number) {
  wake(durationMs);
}
