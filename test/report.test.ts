// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import descriptor from "protobufjs/ext/descriptor";
import MURSource from "../src/hub/dataSources/mur/MURSource";
import { readCandumpExtras } from "../src/main/electron/importerFiles";
import { clearRunCache } from "../src/main/electron/runFiles";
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

test("plain-text Hoot metadata still supplies a unit without a warning", () => {
  const log = new Log();
  log.putNumber("/speed", 0, 20);
  log.setMetadataString("/speed", "unit: volts");
  const reports = captureReports();
  try {
    assert.equal(log.getChannelProfile("/speed").from, "volts");
    assert.deepEqual(reports.lines, []);
  } finally {
    reports.restore();
  }
});

test("MUR reports distinct errors with the same backend code once each", () => {
  const source = new MURSource() as any;
  const reports = captureReports();
  try {
    for (const [subscription_id, path] of ["voltage", "rpm", "voltage"].entries()) {
      source.handleMessage({
        op: "error",
        code: "unknown_signal",
        message: "Unknown path: " + path,
        subscription_id: String(subscription_id)
      });
    }
    assert.deepEqual(
      reports.lines.map(([, detail]) => detail),
      ["Unknown path: voltage", "Unknown path: rpm"]
    );
  } finally {
    reports.restore();
  }
});

test("run cache listing ignores a missing folder and propagates permission errors", async (t) => {
  const listing = t.mock.method(fs.promises, "readdir", async () => {
    throw Object.assign(new Error("Missing cache"), { code: "ENOENT" });
  });
  await clearRunCache("/cache/123");
  listing.mock.mockImplementation(async () => {
    throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
  });
  await assert.rejects(clearRunCache("/cache/123"), { code: "EACCES" });
});

test("candump reports an unreadable sidecar and ignores a missing one", (t) => {
  t.mock.method(fs, "readFileSync", (file: string) => {
    throw Object.assign(new Error("Cannot read sidecar"), { code: file.endsWith(".json") ? "EACCES" : "ENOENT" });
  });
  const reports = captureReports();
  try {
    assert.deepEqual(readCandumpExtras("/logs/run.log", ""), [null, null, null]);
    assert.deepEqual(
      reports.lines.map(([prefix]) => prefix),
      ["[candump sidecar] /logs/run.json:"]
    );
  } finally {
    reports.restore();
  }
});

test("protobuf queues records before the schema arrives and reports corrupt records once", () => {
  const schema = descriptor.FileDescriptorProto.encode({
    name: "sample.proto",
    package: "test",
    syntax: "proto3",
    messageType: [{ name: "Sample", field: [{ name: "x", number: 1, type: 5, label: 1 }] }]
  }).finish();
  const log = new Log();
  const reports = captureReports();
  try {
    log.putProto("/valid", 1, Uint8Array.of(8, 1), "test.Sample");
    assert.deepEqual(reports.lines, []);
    assert.equal(log.getFieldKeys().includes("/valid/x"), false);
    log.putProto("/descriptor", 2, schema, "FileDescriptorProto");
    assert.equal(log.getFieldKeys().includes("/valid/x"), true);

    log.putProto("/truncated", 3, Uint8Array.of(8), "test.Sample");
    log.putProto("/truncated", 4, Uint8Array.of(8), "test.Sample");
    assert.equal(log.getFieldKeys().includes("/truncated/x"), false);
    assert.deepEqual(
      reports.lines.map(([prefix]) => prefix),
      ["[protobuf field] /truncated:"]
    );
  } finally {
    reports.restore();
  }
});

test("protobuf retries records when a referenced type arrives in a later descriptor", () => {
  const parent = descriptor.FileDescriptorProto.encode({
    name: "parent.proto",
    package: "test",
    syntax: "proto3",
    dependency: ["child.proto"],
    messageType: [
      { name: "Parent", field: [{ name: "child", number: 1, type: 11, label: 1, typeName: ".test.Child" }] }
    ]
  }).finish();
  const child = descriptor.FileDescriptorProto.encode({
    name: "child.proto",
    package: "test",
    syntax: "proto3",
    messageType: [{ name: "Child", field: [{ name: "value", number: 1, type: 5, label: 1 }] }]
  }).finish();
  const log = new Log();
  const reports = captureReports();
  try {
    log.putProto("/parentDescriptor", 0, parent, "FileDescriptorProto");
    log.putProto("/record", 1, Uint8Array.of(10, 2, 8, 5), "test.Parent");
    assert.equal(log.getFieldKeys().includes("/record/child/value"), false);
    log.putProto("/childDescriptor", 2, child, "FileDescriptorProto");
    assert.deepEqual(log.getNumber("/record/child/value", 0, Infinity)?.values, [5]);
    assert.deepEqual(reports.lines, []);
  } finally {
    reports.restore();
  }
});
