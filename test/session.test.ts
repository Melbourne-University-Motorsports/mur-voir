// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveDataSourceStatus } from "../src/hub/dataSources/LiveDataSource";
import Session from "../src/hub/Session";

const session = (canSave = true) =>
  new Session({ canSave, loadingFields: () => new Set(["/loading"]), requestSave: () => {} });

test("a held session saves nothing until released, then only changed layouts", () => {
  const s = session(false);
  assert.equal(s.takeSave("a"), false);
  s.canSave = true;
  assert.equal(s.takeSave("a"), true);
  assert.equal(s.takeSave("a"), false);
  assert.equal(s.takeSave("b"), true);
});

test("the live link follows the attempt, the active status and the backend", () => {
  const s = session();
  assert.equal(s.getLiveLink(), null);
  let backend = "connected";
  s.startAttempt({} as any, "mur", "http://base");
  assert.equal(s.archiveAddress, "http://base");
  assert.equal(s.status, LiveDataSourceStatus.Connecting);
  s.lostAt = performance.now();
  assert.equal(s.getLiveLink(), "connecting");
  s.status = LiveDataSourceStatus.Active;
  s.active = true;
  s.lostAt = null;
  s.liveStatus = { getLiveStatus: () => ({ backend, hasFreshData: true }) } as any;
  assert.equal(s.getLiveLink(), "connected");
  assert.equal(s.receivingLive(), true);
  backend = "error";
  assert.equal(s.receivingLive(), false);
  s.startAttempt({} as any, "mqtt", "ws://broker");
  assert.equal(s.archiveAddress, "http://base", "only the MUR source sets the archive address");
  assert.deepEqual([...s.getLoadingFields()], ["/loading"]);
});
