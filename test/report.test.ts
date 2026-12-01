// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import test from "node:test";
import Log from "../src/shared/log/Log";
import { captureReports, logInfo, reportOnce } from "../src/shared/report";

test("reports once per context and key", () => {
  const reports = captureReports();
  try {
    reportOnce("a", "first");
    reportOnce("a", "again");
    reportOnce("a", "keyed", "key");
    reportOnce("b", "other context");
    logInfo("a", "progress");
    logInfo("a", "progress");
    assert.deepEqual(reports.lines, [
      ["[a]", "first"],
      ["[a] key:", "keyed"],
      ["[b]", "other context"],
      ["[a] progress"],
      ["[a] progress"]
    ]);
  } finally {
    reports.restore();
  }
});

test("malformed channel metadata is reported once per field", () => {
  const log = new Log();
  log.putNumber("/bad", 0, 1);
  log.putNumber("/list", 0, 1);
  log.putNumber("/none", 0, 1);
  log.setMetadataString("/bad", "{nope");
  log.setMetadataString("/list", "[1]");
  const reports = captureReports();
  try {
    for (const unit of ["V", "A"]) {
      log.getChannelProfile("/bad", unit);
      log.getChannelProfile("/list", unit);
      log.getChannelProfile("/none", unit);
    }
    assert.deepEqual(
      reports.lines.map(([prefix]) => prefix),
      ["[channel metadata] /bad:", "[channel metadata] /list:"]
    );
  } finally {
    reports.restore();
  }
});
