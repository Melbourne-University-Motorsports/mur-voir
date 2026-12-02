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
import { LiveValue } from "../src/hub/dataSources/can/CANFrame";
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
import { createField, pathToKey, writeValue } from "../src/hub/dataSources/mur/MURLogAdapter";
import RadioSource from "../src/hub/dataSources/radio/RadioSource";
import { getDefaultLayout } from "../src/shared/DefaultLayouts";
import { tileState } from "../src/shared/Trackside";
import { formatChannelValue } from "../src/shared/display/ChannelProfile";
import Log from "../src/shared/log/Log";
import LoggableType from "../src/shared/log/LoggableType";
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

/** Requests the selected fields from the lazy worker and restores their sample data. */
async function workerLog(load: () => Promise<unknown>, file: string, keys: string[], sidecar?: string): Promise<Log> {
  const messages: any[] = [];
  let complete: (fields: any[]) => void;
  const received = new Promise<any[]>((resolve) => (complete = resolve));
  const worker = {
    postMessage: (message: any) => {
      messages.push(message);
      if (message.type === "fields") complete(message.fields);
    },
    onmessage: undefined as any
  };
  Object.defineProperty(globalThis, "self", { value: worker, configurable: true });
  try {
    await load();
    const encoder = new TextEncoder();
    await worker.onmessage({
      data: { type: "start", data: [encoder.encode(file), sidecar ? encoder.encode(sidecar) : null] }
    });
    const initial = messages.find((message) => message.type === "initial");
    assert.ok(initial, JSON.stringify(messages));
    for (const key of keys) worker.onmessage({ data: { type: "parseField", key } });
    for (const field of await received) initial.log.fields[field.key] = field.data;
    return Log.fromSerialized(initial.log);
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

const SOC_NAME = "can1.ECU_DashData.ECU_AccuSOC";
const VSM_NAME = "can0.INV_InternalStates.INV_VSMState";
const FAULT = "/vehicles/mur27/can0/mur_fault/fault_node";
const PARITY_KEYS = [SOC, VSM, VSM + "/raw"];
const PARITY_FRAMES = [
  { bus: 1, id: 0x240, data: [0, 0, 0, 0, 0, 0, 80, 0] },
  { bus: 0, id: 0x0aa, data: [5, 0, 0, 0, 0, 0, 0, 0] }
];
const encoder = new TextEncoder();

function cellular(log: Log, key: string, value: number, unit: string | null, labels?: Record<string, string>) {
  const entry = bundledCatalogue().get(key)!;
  const descriptor: SignalDescriptor = {
    path: key.slice(1),
    type: labels ? "enum" : "float64",
    schema_version: 1,
    unit,
    description: "",
    source: "mur27-pi-can",
    nominal_rate_hz: 10,
    stale_after_ms: 3000,
    tags: [],
    enum_values: labels,
    dbc: { signal: entry.signal.name, message: entry.message.name, database: entry.message.source }
  };
  createField(log, descriptor);
  assert.ok(writeValue(log, descriptor, 1, value));
}

async function exportCSV(log: Log) {
  const messages: { payload?: string }[] = [];
  const worker = {
    postMessage: (message: { payload?: string }) => messages.push(message),
    onmessage: undefined as any
  };
  Object.defineProperty(globalThis, "self", { value: worker, configurable: true });
  await import("../src/hub/exportWorker");
  const handle = worker.onmessage;
  const run = async (format: "csv-table" | "csv-list") => {
    messages.length = 0;
    await handle({
      data: {
        id: 1,
        payload: {
          options: { format, samplingMode: "changes", includeGenerated: true, prefixes: "" },
          log: log.toSerialized()
        }
      }
    });
    const csv = messages.find(({ payload }) => typeof payload === "string")?.payload;
    assert.ok(csv);
    return csv;
  };
  try {
    return { table: await run("csv-table"), list: await run("csv-list") };
  } finally {
    Reflect.deleteProperty(globalThis, "self");
  }
}

function valuesFromMQTT(samples: LiveValue[]): Log {
  const log = new Log(false);
  for (const { path, value, metadata } of samples) {
    if (typeof value === "number") log.putNumber(path, 1, value);
    if (typeof value === "string") log.putString(path, 1, value);
    log.setMetadataString(path, JSON.stringify(metadata ?? {}));
  }
  return log;
}

function receiveRadio(frames: typeof PARITY_FRAMES): RadioSource {
  const records = frames.flatMap((frame) => {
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
  return source;
}

test("every input gives the same keys, units, types and values for the same CAN samples", async () => {
  quiet();
  const candump = createCandumpImporter();
  const canLog = candump.start([
    encoder.encode("(1.0) can0 0AA#0500000000000000\n(1.0) can1 240#0000000000005000"),
    null,
    null,
    null
  ]);
  candump.decode(PARITY_KEYS);

  // Produced by Wireless-telem LiveRunLog from the same SOC and VSM samples.
  const mf4 = createMDFImporter();
  const mf4Log = mf4.start([new Uint8Array(fs.readFileSync("test/fixtures/mf4/base-station.mf4"))]);
  mf4.decode(PARITY_KEYS);

  const jsonlLog = await workerLog(
    () => import("../src/hub/dataSources/jsonl/jsonlWorker"),
    JSON.stringify({
      samples: [
        { time: 1e9, signal: SOC_NAME, unit: "%", value: 80 },
        { time: 1e9, signal: VSM_NAME, value: 5 }
      ]
    }),
    PARITY_KEYS
  );
  const speed = "/vehicles/mur27/can1/dashboard_speed/dash_speedfl";
  const exportLog = new Log(false);
  cellular(exportLog, speed, 50 / 3.6, "m/s");
  exportLog.putNumber("ECU_AccuSOC", 1, 80);
  exportLog.putNumber(VSM_NAME, 1, 5);
  exportLog.putNumber("can0.MUR_Fault.FAULT_Node", 1, 1);
  exportLog.putNumber("can0.MUR_Fault.FAULT_Node", 2, 3);
  const { table, list } = await exportCSV(exportLog);
  assert.ok(list.includes(`1,${speed},${50 / 3.6},m/s`));
  const csvLog = await workerLog(
    () => import("../src/hub/dataSources/csv/csvWorker"),
    table,
    [...PARITY_KEYS, speed, FAULT, FAULT + "/raw"],
    JSON.stringify({ FAULT_Node: { "1": "Custom node" } })
  );
  const speedValue = csvLog.getNumber(speed, -Infinity, Infinity)?.values[0];
  const speedProfile = csvLog.getChannelProfile(speed);
  assert.equal(speedProfile.rawUnit, "m/s");
  assert.equal(tileState(speed, speedValue, speedProfile, { high: 45 }).severity, "critical");
  assert.equal(csvLog.getString(FAULT, -Infinity, Infinity)?.values[0], "Custom node");
  const legacy = migrateSignalKeys([
    { logKey: "ECU_AccuSOC", logType: "Number", dbcSignal: "ECU_AccuSOC" },
    { logKey: "can0/MUR_Fault/FAULT_Node", logType: "Number", dbcSignal: "FAULT_Node" }
  ]);
  assert.deepEqual(
    legacy.map(({ logKey }) => logKey),
    [SOC, FAULT + "/raw"]
  );
  assert.deepEqual(csvLog.getNumber(legacy[1].logKey, -Infinity, Infinity)?.values, [1, 3]);

  const mqttRaw = valuesFromMQTT(
    PARITY_FRAMES.flatMap(({ id, data }) => {
      const payload = new Uint8Array(13);
      new DataView(payload.buffer).setUint32(0, id);
      payload[4] = 8;
      payload.set(data, 5);
      return parseMQTTPayload("can", payload, { ...DEFAULT_MQTT_SETTINGS, mode: "raw-can" });
    })
  );
  const mqttJSON = valuesFromMQTT(
    [
      [SOC_NAME, 80],
      [VSM_NAME, 5]
    ].flatMap(([topic, v]) =>
      parseMQTTPayload("mur/" + topic, encoder.encode(JSON.stringify({ v })), {
        ...DEFAULT_MQTT_SETTINGS,
        topic: "mur/#"
      })
    )
  );
  const radio = receiveRadio(PARITY_FRAMES);
  assert.notEqual(radio.getFieldAge(SOC), null);
  const cellLog = new Log(false);
  cellular(cellLog, SOC, 0.8, "1");
  cellular(cellLog, VSM, 5, null, { "5": "VSM Ready" });

  for (const [source, log] of Object.entries({
    candump: canLog,
    mf4: mf4Log,
    jsonl: jsonlLog,
    csv: csvLog,
    mqttRaw,
    mqttJSON,
    radio: (radio as any).log,
    cellular: cellLog
  }) as [string, Log][]) {
    for (const [key, unit, type, values] of [
      [SOC, "1", LoggableType.Number, [0.8]],
      [VSM, "", LoggableType.String, ["VSM Ready"]],
      [VSM + "/raw", "", LoggableType.Number, [5]]
    ] as const) {
      assert.equal(log.getType(key), type, source + " " + key);
      assert.equal(log.getChannelProfile(key).rawUnit, unit, source + " " + key);
      assert.deepEqual(log.getRange(key, -Infinity, Infinity)?.values, values, source + " " + key);
    }
  }
});

test("a restored REAR tile uses the Control CAN reading and its saved limit", () => {
  quiet();
  const old = "REAR/REAR_ShockPotRearLeft";
  const state = migrateSignalKeys({ sources: [{ logKey: old }], limits: { [old]: { high: 25 } } });
  const key = state.sources[0].logKey;
  const importer = createCandumpImporter();
  const log = importer.start([
    encoder.encode(
      [
        "(1.0) can0 100#0000000000000000",
        "(1.0) can1 204#0000000000000000",
        "(1.1) can1 150#9001000000000000",
        "(1.2) can0 150#6400000000000000"
      ].join("\n")
    ),
    null,
    null,
    null
  ]);
  importer.decode([key, SHOCK]);
  const severity = (field: string) =>
    tileState(
      field,
      log.getNumber(field, -Infinity, Infinity)?.values[0],
      log.getChannelProfile(field),
      state.limits[key]
    ).severity;
  assert.equal(severity(key), "ok");
  assert.equal(severity(SHOCK), "critical");
});

test("IMD resistance uses Ohm for the same alarm on cellular and candump", () => {
  quiet();
  const key = bundledCatalogue().find("TTCS_IMDResistance", 0)!.key;
  const can = createCandumpImporter();
  const log = can.start([encoder.encode("(1.0) can0 111#6400000000000000"), null, null, null]);
  can.decode([key]);
  const live = new Log(false);
  cellular(live, key, 100000, "Ohm");
  for (const source of [log, live]) {
    const value = source.getNumber(key, -Infinity, Infinity)?.values[0];
    const profile = source.getChannelProfile(key);
    assert.equal(value, 100000);
    assert.equal(profile.rawUnit, "Ohm");
    assert.equal(tileState(key, value, profile, { high: 200 }).severity, "critical");
  }
  const old = "TTCS/TTCS_IMDResistance";
  assert.deepEqual(migrateSignalKeys({ limits: { [old]: { high: 200 } } }).limits, { [key]: { high: 200000 } });
});

test("a signal sent as unit 1 shows its DBC unit, or a bare number, never a guessed percentage", () => {
  quiet();
  const pack = bundledCatalogue().find("BMS_PackSOC", 0)!.key;
  const can = createCandumpImporter();
  const file = can.start([encoder.encode("(1.0) can0 010#0025000000000000"), null, null, null]);
  can.decode([pack]);
  const show = (log: Log, key: string) => {
    const value = log.getNumber(key, -Infinity, Infinity)?.values[0];
    const profile = log.getChannelProfile(key);
    return { value, text: formatChannelValue(value, profile), severity: tileState(key, value, profile, { high: 90 }) };
  };
  // The DBC calls BMS_PackSOC "raw": a count of 37, not 3700 %, and no alarm against a 90 % limit
  const live = new Log(false);
  cellular(live, pack, 37, "1");
  for (const log of [file, live]) {
    const shown = show(log, pack);
    assert.equal(shown.value, 37);
    assert.equal(shown.text, "37.00");
    assert.equal(shown.severity.severity, "ok");
  }
  // The DBC calls ECU_AccuSOC "%": the publisher's fraction shows as a percentage
  const percent = new Log(false);
  cellular(percent, SOC, 0.8, "1");
  assert.equal(show(percent, SOC).text, "80.0 %");
});

test("shared CAN IDs with distinct DLCs identify the buses in a sparse capture", () => {
  quiet();
  const can = createCandumpImporter();
  const log = can.start([
    encoder.encode(
      [
        "(1.0) can0 240#0000000000005000",
        "(1.0) can1 240#0000000000001400",
        "(2.0) can0 202#64006400",
        "(2.0) can1 202#F401640000000000"
      ].join("\n")
    ),
    null,
    null,
    null
  ]);
  const control = SOC.replace("can1", "can0");
  can.decode([SOC, control]);
  assert.deepEqual(log.getNumber(SOC, -Infinity, Infinity)?.values, [0.8]);
  assert.deepEqual(log.getNumber(control, -Infinity, Infinity)?.values, [0.2]);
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
  const controlShock = SHOCK.replace("can1", "can0");
  assert.equal(migrateSignalKey("REAR/REAR_ShockPotRearLeft"), controlShock);
  assert.equal(migrateSignalKey("ECU/REAR_ShockPotRearLeft"), SHOCK);
  assert.equal(migrateSignalKey("INVERTER/INV_VSMState/raw"), VSM + "/raw");
  assert.equal(migrateSignalKey("can0/INV_InternalStates/INV_VSMState"), VSM);
  assert.equal(migrateSignalKey("lvb0/voltage"), "/vehicles/mur27/bms/lvb0/voltage");
  assert.equal(migrateSignalKey("Group1/can1.ECU_DashData.ECU_AccuSOC"), SOC);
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
            limits: { [SOC]: { low: 10 }, [controlShock]: { high: 1 }, [SHOCK]: { high: 2 } },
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
