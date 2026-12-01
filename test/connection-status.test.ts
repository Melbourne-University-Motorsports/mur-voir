// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECT_GRACE_MS, connectionState, formatDuration, liveLink } from "../src/shared/ConnectionStatus";

test("a connected source is live or stale by its own fresh data verdict", () => {
  assert.equal(connectionState("connected", true, true, true), "live");
  assert.equal(connectionState("connected", true, true, false), "stale");
  // Connected before the first data: there is no live edge to have left
  assert.equal(connectionState("connected", false, false, false), "stale");
});

test("a live view off the live edge is a replay", () => {
  assert.equal(connectionState("connected", true, false, true), "replay");
});

test("a disconnected source is offline whatever else is true", () => {
  assert.equal(connectionState("disconnected", true, false, true), "offline");
  assert.equal(connectionState("disconnected", false, false, false), "offline");
});

test("an attempt in progress is connecting, with or without data on screen", () => {
  assert.equal(connectionState("connecting", false, false, false), "connecting");
  assert.equal(connectionState("connecting", true, false, true), "connecting");
});

test("an attempt reads as connecting until the grace period ends or the connection is given up", () => {
  assert.equal(liveLink(true, true, 60000), "connected");
  assert.equal(liveLink(false, true, 0), "connecting");
  assert.equal(liveLink(false, true, CONNECT_GRACE_MS - 1), "connecting");
  assert.equal(liveLink(false, true, CONNECT_GRACE_MS), "disconnected");
  assert.equal(liveLink(false, false, 0), "disconnected");
});

test("a log, or nothing open, has no state", () => {
  assert.equal(connectionState(null, true, false, false), null);
  assert.equal(connectionState(null, false, false, false), null);
});

test("durations change unit past 120", () => {
  assert.equal(formatDuration(4.9), "4s");
  assert.equal(formatDuration(120), "120s");
  assert.equal(formatDuration(180), "3m");
  assert.equal(formatDuration(3 * 3600), "3h");
});
