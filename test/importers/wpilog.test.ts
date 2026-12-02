// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { WPILOGEncoder, WPILOGEncoderRecord } from "../../src/hub/dataSources/wpilog/WPILOGEncoder";
import Log from "../../src/shared/log/Log";

/** Encodes a small file with a number, a string array and a struct field. Timestamps are microseconds. */
function encode(): Uint8Array {
  const encoder = new WPILOGEncoder("mur-voir test");
  const entries: [string, string][] = [
    ["/car/speed", "double"],
    ["/car/faults", "string[]"],
    ["/.schema/struct:Wheels", "structschema"],
    ["/car/wheels", "struct:Wheels"]
  ];
  entries.forEach(([name, type], index) => {
    encoder.add(WPILOGEncoderRecord.makeControlStart(0, { entry: index + 1, name, type, metadata: "" }));
  });
  const wheels = new DataView(new ArrayBuffer(16));
  wheels.setFloat64(0, 1.5, true);
  wheels.setFloat64(8, 2.5, true);
  encoder.add(WPILOGEncoderRecord.makeString(3, 1_000_000, "double left;double right"));
  encoder.add(WPILOGEncoderRecord.makeDouble(1, 1_000_000, 10));
  encoder.add(WPILOGEncoderRecord.makeStringArray(2, 1_000_000, ["none"]));
  encoder.add(WPILOGEncoderRecord.makeRaw(4, 1_000_000, new Uint8Array(wheels.buffer)));
  encoder.add(WPILOGEncoderRecord.makeDouble(1, 2_000_000, 12));
  return encoder.getEncoded();
}

test("WPILOG worker opens a file and decodes fields on request", async () => {
  const messages: any[] = [];
  const worker = { postMessage: (message: any) => messages.push(message), onmessage: undefined as any };
  Object.defineProperty(globalThis, "self", { value: worker, configurable: true });
  try {
    await import("../../src/hub/dataSources/wpilog/wpilogWorker");
    await worker.onmessage({ data: { type: "start", data: [encode()] } });
    const initial = messages.find((m) => m.type === "initial");
    const log = Log.fromSerialized(initial.log);
    assert.deepEqual(log.getTimestampRange(), [1, 2]);
    assert.ok(log.getFieldKeys().includes("/car/speed"));

    for (const key of ["/car/speed", "/car/faults", "/car/wheels"]) {
      await worker.onmessage({ data: { type: "parseField", key } });
    }
    const fields = messages.filter((m) => m.type === "fields").flatMap((m) => m.fields);
    const field = (key: string) => fields.find((f) => f.key === key).data;
    assert.deepEqual(field("/car/speed").timestamps, [1, 2]);
    assert.deepEqual(field("/car/speed").values, [10, 12]);
    assert.deepEqual(field("/car/faults").values, [["none"]]);
    assert.deepEqual(field("/car/wheels/left").values, [1.5]);
    assert.deepEqual(field("/car/wheels/right").values, [2.5]);
  } finally {
    Reflect.deleteProperty(globalThis, "self");
  }
});
