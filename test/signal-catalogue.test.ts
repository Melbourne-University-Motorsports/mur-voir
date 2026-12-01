// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Every path from a CAN frame to a field must give the signal the key the live backend sends.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { BUNDLED_DBCS } from "../src/hub/dataSources/can/BundledDBCs";
import { createCandumpImporter } from "../src/hub/dataSources/can/CandumpImporter";
import { parseDBC } from "../src/hub/dataSources/can/DBC";
import { migrateSignalKey, migrateSignalKeys } from "../src/hub/dataSources/can/LegacyKeys";
import { PUBLISHER_UNITS } from "../src/hub/dataSources/can/PublisherUnits";
import {
  bundledCatalogue,
  dbcFileBus,
  inferBuses,
  resolveSampleName,
  resolveSignalName
} from "../src/hub/dataSources/can/SignalCatalogue";
import { createMDFImporter } from "../src/hub/dataSources/mf4/MDFImporter";
import { DEFAULT_MQTT_SETTINGS } from "../src/hub/dataSources/mqtt/MQTTConfig";
import { parseMQTTPayload } from "../src/hub/dataSources/mqtt/MQTTPayload";
import { liveDbcUnit } from "../src/hub/dataSources/mur/LiveSentinels";
import { createField, pathToKey } from "../src/hub/dataSources/mur/MURLogAdapter";
import RadioSource from "../src/hub/dataSources/radio/RadioSource";
import { getDefaultLayout } from "../src/shared/DefaultLayouts";
import Log from "../src/shared/log/Log";
import type { SignalDescriptor } from "../src/shared/mur/contract";

// ECU_DashData (0x240) is in the control, telemetry and dashboard DBCs. Rear_Dynamics (0x150) is in
// the control DBC (sent by REAR) and the telemetry DBC (sent by ECU).
const SOC = "/vehicles/mur27/can1/ecu_dashdata/ecu_accusoc";
const SHOCK = "/vehicles/mur27/can1/rear_dynamics/rear_shockpotrearleft";
const VSM = "/vehicles/mur27/can0/inv_internalstates/inv_vsmstate";
const KEYS = [SOC, SHOCK, VSM, VSM + "/raw"];

const FRAMES = [
  { bus: 1, id: 0x240, data: [100, 0, 100, 0, 100, 0, 100, 0] },
  { bus: 1, id: 0x150, data: [100, 0, 100, 0, 1, 0, 0, 0] },
  { bus: 0, id: 0x0aa, data: [5, 0, 5, 0, 0, 0, 0, 0] }
];
// The candump importer reports progress to its worker
const quiet = () => Object.defineProperty(globalThis, "self", { value: { postMessage() {} }, configurable: true });
const hex = (bytes: number[]) => bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");

function assertKeys(found: Iterable<string>, source: string) {
  const keys = new Set(found);
  KEYS.forEach((key) => assert.ok(keys.has(key), `${source} lacks ${key}: ${[...keys].join(", ")}`));
}

/** Runs an importer worker against a stub `self` and returns the fields of its initial log. */
async function workerFields(load: () => Promise<unknown>, file: string): Promise<string[]> {
  const messages: any[] = [];
  const worker = { postMessage: (message: any) => messages.push(message), onmessage: undefined as any };
  Object.defineProperty(globalThis, "self", { value: worker, configurable: true });
  try {
    await load();
    await worker.onmessage({ data: { type: "start", data: [new TextEncoder().encode(file)] } });
    const initial = messages.find((message) => message.type === "initial");
    assert.ok(initial, JSON.stringify(messages));
    return Object.keys(initial.log.fields);
  } finally {
    Reflect.deleteProperty(globalThis, "self");
  }
}

test("candump logs use the live keys whichever way the interfaces are named", () => {
  quiet();
  for (const [control, telemetry] of [
    ["can0", "can1"],
    ["can1", "can0"] // The Pi's own naming
  ]) {
    // Pedal_Status and Dashboard_Speed are each on one bus only, which says what the interfaces are
    const lines = [
      `(1.000000) ${control} 100#0000000000000000`,
      `(1.000000) ${telemetry} 204#0000000000000000`,
      ...FRAMES.map(
        (f) =>
          `(1.100000) ${f.bus === 0 ? control : telemetry} ${hex([f.id >> 8, f.id & 0xff]).slice(1)}#${hex(f.data)}`
      )
    ].join("\n");
    const log = createCandumpImporter().start([new TextEncoder().encode(lines), null, null, null]);
    assertKeys(log.getFieldKeys(), `candump (control on ${control})`);
    assert.ok(!log.getFieldKeys().some((key) => key.includes("can0/ecu_dashdata/")));
  }
});

test("a frame on both buses is one field per bus, as it is live", () => {
  quiet();
  const lines = ["(1.0) can0 100#00", "(1.0) can1 204#00", "(1.1) can0 240#00", "(1.1) can1 240#00"].join("\n");
  const keys = createCandumpImporter()
    .start([new TextEncoder().encode(lines), null, null, null])
    .getFieldKeys();
  assert.ok(keys.includes(SOC) && keys.includes(SOC.replace("can1", "can0")));
});

test("MF4 runs use the live keys", () => {
  quiet();
  const log = createMDFImporter().start([new Uint8Array(fs.readFileSync("test/fixtures/mf4/dbc-none.mf4"))]);
  assert.ok(log.getFieldKeys().includes(SHOCK));
});

test("base-station JSONL uses the live keys", async () => {
  const sample = (signal: string, value: number) => ({ time: 1_000_000_000, signal, value });
  const file = JSON.stringify({
    samples: [
      sample("can1.ECU_DashData.ECU_AccuSOC", 80),
      sample("can1.Rear_Dynamics.REAR_ShockPotRearLeft", 10),
      sample("can0.INV_InternalStates.INV_VSMState", 5),
      sample("lvb1.voltage", 12)
    ]
  });
  const keys = await workerFields(() => import("../src/hub/dataSources/jsonl/jsonlWorker"), file);
  assertKeys(keys, "JSONL");
  assert.ok(keys.includes("/vehicles/mur27/bms/lvb1/voltage"));
});

test("CSV columns that name signals use the live keys, with enum labels and raw numbers", async () => {
  const file =
    "time,ECU/ECU_AccuSOC,REAR_ShockPotRearLeft,can0.INV_InternalStates.INV_VSMState\n0,80,10,5\n1,81,11,6\n";
  const keys = await workerFields(() => import("../src/hub/dataSources/csv/csvWorker"), file);
  assertKeys(keys, "CSV");
});

test("MQTT raw CAN and signal topics use the live keys", () => {
  const raw = FRAMES.flatMap((frame) => {
    const payload = new Uint8Array(13);
    new DataView(payload.buffer).setUint32(0, frame.id);
    payload[4] = 8;
    payload.set(frame.data, 5);
    return parseMQTTPayload("can", payload, { ...DEFAULT_MQTT_SETTINGS, mode: "raw-can" });
  });
  assertKeys(
    raw.map((value) => value.path),
    "MQTT raw CAN"
  );
  const topics = ["ECU/ECU_AccuSOC", SHOCK.slice(1), "INV_VSMState", "INV_VSMState/raw"].flatMap((topic) =>
    parseMQTTPayload("mur/" + topic, new TextEncoder().encode('{"v":1}'), { ...DEFAULT_MQTT_SETTINGS, topic: "mur/#" })
  );
  assertKeys(
    topics.map((value) => value.path),
    "MQTT topics"
  );
});

test("the radio uses the live keys", () => {
  const records = FRAMES.flatMap((frame) => {
    const record = new Uint8Array(17 + 8);
    const view = new DataView(record.buffer);
    record[0] = 1;
    record[1] = frame.bus;
    view.setBigUint64(2, 1_795_000_000_000_000n, true);
    view.setUint32(10, frame.id, true);
    record.set([0, 8, 8], 14);
    record.set(frame.data, 17);
    return [...record];
  });
  const header = new Uint8Array(15);
  header.set([0x57, 0x54, 1]);
  const body = [0x90, 0, 0x13, 0xa2, 0, 0x42, 0x83, 0x8c, 0x43, 0xff, 0xfe, 0xc1, ...header, ...records];
  const checksum = 0xff - (body.reduce((a, b) => a + b, 0) & 0xff);
  const source = new RadioSource() as any;
  source.log = new Log();
  source.handleBytes(Uint8Array.from([0x7e, 0, body.length, ...body, checksum]));
  assertKeys(source.log.getFieldKeys(), "radio");
  // A leading slash doesn't lose the field's freshness
  assert.notEqual(source.getFieldAge(SOC), null);
});

test("live descriptors land on the same keys and find their DBC signal", () => {
  const descriptor: SignalDescriptor = {
    path: SOC.slice(1),
    type: "float64",
    schema_version: 1,
    unit: "1",
    description: "",
    source: "mur27-pi-can",
    nominal_rate_hz: 10,
    stale_after_ms: 3000,
    tags: [],
    dbc: { signal: "ECU_AccuSOC", message: "ECU_DashData", database: "mur_telemetry_can.dbc" }
  };
  const log = new Log();
  createField(log, descriptor);
  assert.equal(pathToKey(descriptor.path), SOC);
  assert.ok(log.getFieldKeys().includes(SOC));
  assert.equal(bundledCatalogue().get(SOC)?.signal.name, "ECU_AccuSOC");
  assert.equal(liveDbcUnit(descriptor), "%");
});

test("catalogue keys follow the publisher's rule for every bus DBC, without clashes", () => {
  const catalogue = bundledCatalogue();
  const keys = new Set(catalogue.signals().map((entry) => entry.key));
  assert.equal(keys.size, catalogue.signals().length);
  Object.entries(BUNDLED_DBCS).forEach(([path, text]) => {
    const bus = dbcFileBus(path);
    assert.notEqual(bus, null, path);
    if (bus === "dashboard") return;
    parseDBC(text, path).messages.forEach((message) =>
      message.signals.forEach((signal) => {
        const key = `/vehicles/mur27/can${bus}/${message.name.toLowerCase()}/${signal.name.toLowerCase()}`;
        assert.ok(keys.has(key), key);
      })
    );
  });
});

test("every field of the bundled layout is a catalogue key", () => {
  const found = JSON.stringify(getDefaultLayout("default")!.state).match(/"\/vehicles\/[^"]+"/g)!;
  found.map((key) => JSON.parse(key)).forEach((key) => assert.ok(bundledCatalogue().get(key), key));
});

test("an interface takes the bus whose own IDs it carries", () => {
  const ids = (iface: string, ...list: number[]) => list.map((id) => ({ iface, id, extended: false }));
  const catalogue = bundledCatalogue();
  const swapped = inferBuses(catalogue, [...ids("can1", 0x100, 0x240), ...ids("can0", 0x240)]);
  assert.deepEqual([swapped.get("can1"), swapped.get("can0")], [0, 1]);
  assert.equal(inferBuses(catalogue, ids("vcan0", 0x240)).get("vcan0"), null);
});

test("a base-station bus the car doesn't have is neither BMS nor an invented live path", () => {
  assert.equal(resolveSampleName("can2.ECU_DashData.ECU_AccuSOC").key, SOC);
  assert.equal(resolveSampleName("can2.Other.Thing").key, "can2/Other/Thing");
  assert.equal(resolveSampleName("can1.New.NEW_Signal").key, "/vehicles/mur27/can1/new/new_signal");
  assert.equal(resolveSampleName("lvb0.voltage").key, "/vehicles/mur27/bms/lvb0/voltage");
});

test("names that aren't CAN signals are left alone", () => {
  for (const name of ["Engine RPM", "bus0.Dashboard_Dynamics.DASH_SteeringAngle", "Car/ECU_AccuSOC", "Time"]) {
    assert.equal(resolveSignalName(name), undefined, name);
  }
});

test("saved layouts move from the old file keys to the live keys", () => {
  assert.equal(migrateSignalKey("ECU/ECU_AccuSOC"), SOC);
  assert.equal(migrateSignalKey("REAR/REAR_ShockPotRearLeft"), SHOCK);
  assert.equal(migrateSignalKey("ECU/REAR_ShockPotRearLeft"), SHOCK);
  assert.equal(migrateSignalKey("INVERTER/INV_VSMState/raw"), VSM + "/raw");
  assert.equal(migrateSignalKey("can0/INV_InternalStates/INV_VSMState"), VSM);
  assert.equal(migrateSignalKey("lvb0/voltage"), "/vehicles/mur27/bms/lvb0/voltage");
  assert.equal(migrateSignalKey("Group8/lvb1.soc"), "/vehicles/mur27/bms/lvb1/soc");
  for (const kept of ["ECU_AccuSOC", SOC, "/ECU/ECU_AccuSOC", "Metadata/Import", "CAN/Unknown/0x123", "Car/Speed"]) {
    assert.equal(migrateSignalKey(kept), null, kept);
  }
  assert.deepEqual(
    migrateSignalKeys({
      tabs: [
        {
          title: "ECU/ECU_AccuSOC",
          controller: {
            sources: [{ logKey: "ECU/ECU_AccuSOC", dbcSignal: "ECU_AccuSOC", visible: true }],
            limits: { "ECU/ECU_AccuSOC": { low: 10 }, "REAR/REAR_ShockPotRearLeft": { high: 1 }, [SHOCK]: { high: 2 } },
            field: null
          }
        }
      ]
    }),
    {
      tabs: [
        {
          title: "ECU/ECU_AccuSOC",
          controller: {
            sources: [{ logKey: SOC, dbcSignal: "ECU_AccuSOC", visible: true }],
            limits: { [SOC]: { low: 10 }, [SHOCK]: { high: 2 } },
            field: null
          }
        }
      ]
    }
  );
});

test("the publisher unit table matches Wireless-telem's, and every other DBC unit is sent unchanged", () => {
  // Wireless-telem services/telem/src/telem/cellular.py UNITS
  assert.deepEqual(PUBLISHER_UNITS, {
    "%": [0.01, 0],
    degC: [1, 273.15],
    deg: [Math.PI / 180, 0],
    rpm: [(2 * Math.PI) / 60, 0],
    "km/h": [1 / 3.6, 0],
    mV: [0.001, 0],
    mm: [0.001, 0],
    ms: [0.001, 0],
    us: [1e-6, 0],
    kHz: [1000, 0],
    kOhm: [1000, 0],
    kW: [1000, 0],
    psi: [6894.757293168, 0],
    raw: [1, 0]
  });
  const unchanged = new Set(
    bundledCatalogue()
      .signals()
      .map((entry) => entry.signal.unit)
      .filter((unit) => !(unit in PUBLISHER_UNITS))
  );
  // Add a unit here only after checking that cellular.py sends it unchanged
  assert.deepEqual([...unchanged].sort(), ["", "A", "Hz", "Nm", "V", "Wb", "g", "m/s", "m/s^2", "rad/s", "s"]);
});
