// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { BUNDLED_DBCS } from "./BundledDBCs";
import { DBCDatabase, DBCMessage, DBCSet, DBCSignal, parseDBC, sortDBCFiles } from "./DBC";
import { PUBLISHER_UNITS, PUBLISHER_UNIT_NAMES } from "./PublisherUnits";

/**
 * The one place that turns DBC definitions into field keys, enum fields and metadata. Candump, MF4,
 * JSONL, CSV, MQTT, radio and the live MUR source all use it. Saved layouts store these keys.
 *
 * KEY RULE: a signal's key is the path the live MUR backend sends for it, with a leading slash:
 *
 *   /vehicles/mur27/can<bus>/<message>/<signal>      message and signal names in lower case
 *   /vehicles/mur27/can<bus>/<message>/<signal>/raw  the number behind an enum (value-table) signal;
 *                                                    the signal's own field holds the label
 *   /vehicles/mur27/bms/<name>                       BMS values, dots in the name becoming slashes
 *
 * The path is built by the car's publisher (Wireless-telem services/telem/src/telem/cellular.py),
 * and <bus> is its logical bus, not a Linux interface name: 0 is Control CAN and 1 is Telemetry CAN,
 * each with the DBCs that Wireless-telem config/telem.toml lists for it. The dashboard DBC describes
 * the screen link, which is not logged; it only supplies IDs neither logged bus defines, as bus 1.
 *
 * ONE KEY PER FRAME AND SIGNAL: the key depends on the bus, the CAN ID and the signal, never on which
 * DBC copy matched. The control, telemetry and dashboard DBCs repeat frames, sometimes with another
 * transmitter (Rear_Dynamics is REAR's in one and ECU's in another); the transmitter is not part of
 * the key. A frame on both buses (ECU_DashData, Rear_Dynamics, MUR_Fault) is two fields, one per bus,
 * as it is live.
 *
 * WHICH BUS: the one the source names (radio records, JSONL `can<bus>`), or for candump and MF4 the
 * one inferred from what each interface carries (see `inferBuses`). If that bus doesn't define the ID,
 * the bus that does. With no bus to go on, Telemetry CAN if it defines the ID.
 *
 * UNITS: numeric fields use the publisher's units. Files and decoded CAN convert DBC values
 * at ingestion. Metadata retains the DBC unit for display when the unit table supports it.
 * CLASHES: the publisher refuses two signals with one path, so the bundled DBCs have none. An importer
 * that meets one (snapshots that disagree) appends "_" to the later key.
 *
 * Other keys the importers add, which have no live equivalent:
 *   CAN/Unknown/0x<ID>       raw bytes of frames with no DBC definition (3 hex digits for 11-bit IDs,
 *                            8 for 29-bit)
 *   CAN/<iface>/ErrorFrame   error frames (value = error class bits of the ID)
 *   Markers                  text from the <stem>.markers.csv sidecar
 *   Metadata/Run, Metadata/Import   the <stem>.json sidecar and an import summary
 */

export const VEHICLE = "mur27";
export const RAW_SUFFIX = "/raw";

/** The car's logical buses: 0 = Control CAN, 1 = Telemetry CAN. */
export type Bus = 0 | 1;

export interface CatalogueSignal {
  bus: Bus;
  message: DBCMessage;
  signal: DBCSignal;
  key: string;
}

export function signalKey(bus: Bus, message: string, signal: string): string {
  return `/vehicles/${VEHICLE}/can${bus}/${message.toLowerCase()}/${signal.toLowerCase()}`;
}

export function bmsKey(name: string): string {
  return `/vehicles/${VEHICLE}/bms/${name.replace(/\./g, "/").toLowerCase()}`;
}

export function unknownFrameKey(id: number, extended: boolean): string {
  return (
    "CAN/Unknown/0x" +
    id
      .toString(16)
      .toUpperCase()
      .padStart(extended ? 8 : 3, "0")
  );
}

/** A raw value as the value table indexes it. */
export function signedRaw(signal: DBCSignal, raw: number): number {
  return signal.signed && raw >= 2 ** (signal.length - 1) ? raw - 2 ** signal.length : raw;
}

/** The string an enum field holds for a raw value. */
export function enumLabel(signal: DBCSignal | undefined, raw: number, labels?: Record<string, string>): string {
  return labels?.[raw] ?? signal?.valueTable?.get(raw) ?? raw.toString();
}

/** A supplied unit overrides the assumed DBC unit. Convert only values in the DBC unit. */
export function signalValue(signal: DBCSignal, value: number, unit = signal.unit): number {
  const conversion = !signal.valueTable && unit === signal.unit ? PUBLISHER_UNITS[unit] : undefined;
  return conversion ? value * conversion[0] + conversion[1] : value;
}

/**
 * Metadata for a signal's field. An enum signal is a pair: a string field with the label, given this
 * without `unit`, and a numeric `/raw` child given all of it.
 */
export function signalMetadata(message: DBCMessage, signal: DBCSignal, inputUnit = signal.unit) {
  const publisherUnit = PUBLISHER_UNIT_NAMES[signal.unit] ?? signal.unit;
  const unit = signal.valueTable || inputUnit !== signal.unit ? inputUnit : publisherUnit;
  const conversion = !signal.valueTable && inputUnit === signal.unit;
  return {
    dbcSignal: signal.name,
    unit,
    dbcUnit: !signal.valueTable && unit === publisherUnit && publisherUnit !== signal.unit ? signal.unit : undefined,
    message: message.name,
    id: "0x" + message.id.toString(16).toUpperCase() + (message.extended ? " (extended)" : ""),
    node: message.transmitter,
    dbc: message.source,
    comment: signal.comment,
    scale: conversion ? signal.factor * (PUBLISHER_UNITS[signal.unit]?.[0] ?? 1) : undefined,
    min: conversion ? signalValue(signal, signal.min) : undefined,
    max: conversion ? signalValue(signal, signal.max) : undefined,
    values: signal.valueTable ? Object.fromEntries(signal.valueTable) : undefined,
    sentinels:
      signal.sentinels.size > 0
        ? [...signal.sentinels].map((value) => "0x" + value.toString(16).toUpperCase())
        : undefined
  };
}

/** The logical bus a DBC file describes, from its name. */
export function dbcFileBus(path: string): Bus | "dashboard" | null {
  const name = path.toLowerCase();
  if (name.includes("dashboard")) return "dashboard";
  if (/control|cascadia|ennoid|orion|valeo/.test(name)) return 0;
  if (/telemetry|sbg/.test(name)) return 1;
  return null;
}

/** Every signal of a set of DBC files: the bundled ones, or a DBC folder's. */
export class SignalCatalogue {
  private readonly buses: [DBCSet, DBCSet] = [new DBCSet(), new DBCSet()];
  /** All files merged by ID, for files whose names don't say which bus they describe. */
  private readonly merged = new DBCSet();
  private readonly byKey = new Map<string, CatalogueSignal>();
  private readonly byName = new Map<string, CatalogueSignal[]>();
  /** Signal name → every transmitter any DBC copy gives it. */
  private readonly senders = new Map<string, Set<string>>();

  constructor(files: { [path: string]: string }) {
    const databases = sortDBCFiles(Object.keys(files)).map((path) => ({
      bus: dbcFileBus(path),
      database: parseDBC(files[path], path)
    }));
    databases.forEach(({ bus, database }) => {
      this.merged.add(database);
      if (bus === 0 || bus === 1) this.buses[bus].add(database);
      database.messages.forEach((message) => {
        const sender = message.transmitter === "Vector__XXX" ? "CAN" : message.transmitter;
        message.signals.forEach((signal) => {
          const senders = this.senders.get(signal.name) ?? new Set(["CAN"]);
          this.senders.set(signal.name, senders.add(sender));
        });
      });
    });
    databases
      .filter(({ bus }) => bus === "dashboard")
      .forEach(({ database }) =>
        this.buses[1].add({
          messages: database.messages.filter((message) => !this.buses[0].get(message.id, message.extended))
        })
      );
    ([0, 1] as const).forEach((bus) =>
      this.buses[bus].getAll().forEach((message) =>
        message.signals.forEach((signal) => {
          const entry = { bus, message, signal, key: signalKey(bus, message.name, signal.name) };
          this.byKey.set(entry.key, entry);
          this.byName.set(signal.name, [...(this.byName.get(signal.name) ?? []), entry]);
        })
      )
    );
  }

  /** Every signal on each logged bus. */
  signals(): CatalogueSignal[] {
    return [...this.byKey.values()];
  }

  /** The signal with this key, if it is a DBC signal. */
  get(key: string): CatalogueSignal | undefined {
    return this.byKey.get(key);
  }

  /** The metadata of the field with this key, if it is a DBC signal. */
  metadata(key: string) {
    const entry = this.byKey.get(key);
    return entry === undefined ? undefined : signalMetadata(entry.message, entry.signal);
  }

  /** A signal by name, preferring the given message, then the given bus, then Telemetry CAN. */
  find(name: string, bus: Bus | null = null, message?: string, sender?: string): CatalogueSignal | undefined {
    const candidates = this.byName.get(name) ?? [];
    const named = candidates.filter((entry) => entry.message.name === message);
    const qualified = named.length > 0 ? named : candidates;
    const sent = qualified.filter((entry) => entry.message.transmitter === sender);
    const pool = sent.length > 0 ? sent : qualified;
    return pool.find((entry) => entry.bus === bus) ?? pool.find((entry) => entry.bus === 1) ?? pool[0];
  }

  isSender(signal: string, node: string): boolean {
    return this.senders.get(signal)?.has(node) ?? false;
  }

  defines(bus: Bus, id: number, extended: boolean): boolean {
    return this.buses[bus].get(id, extended) !== undefined;
  }

  /** The bus a frame belongs to (see WHICH BUS above), or null if neither bus defines its ID. */
  frameBus(id: number, extended: boolean, hint: Bus | null = null): Bus | null {
    if (hint !== null && this.defines(hint, id, extended)) return hint;
    if (this.defines(1, id, extended)) return 1;
    return this.defines(0, id, extended) ? 0 : null;
  }

  /** The definition that decodes a frame, and the bus it is on. */
  definition(id: number, extended: boolean, hint: Bus | null = null): { bus: Bus; message: DBCMessage } | undefined {
    const bus = this.frameBus(id, extended, hint);
    if (bus !== null) return { bus, message: this.buses[bus].get(id, extended)! };
    const message = this.merged.get(id, extended);
    return message === undefined ? undefined : { bus: hint ?? 1, message };
  }

  /**
   * The key for a signal decoded with any definition (a DBC folder or a run's snapshot may differ from
   * this catalogue): this catalogue's message name when it has the signal under the same ID, so layouts
   * keep working, else the decoding definition's.
   */
  keyFor(message: DBCMessage, signal: DBCSignal, bus: Bus): string {
    const known = this.definition(message.id, message.extended, bus);
    if (known?.message.signals.some((other) => other.name === signal.name)) {
      return signalKey(known.bus, known.message.name, signal.name);
    }
    return signalKey(known?.bus ?? bus, message.name, signal.name);
  }

  /** One database holding each logged bus's messages. */
  database(): DBCDatabase {
    return { messages: [...this.buses[0].getAll(), ...this.buses[1].getAll()] };
  }
}

let bundled: SignalCatalogue | null = null;

/** The catalogue of the bundled mur-msgs DBCs, built on first use. */
export function bundledCatalogue(): SignalCatalogue {
  return (bundled ??= new SignalCatalogue(BUNDLED_DBCS));
}

/**
 * Which logical bus each interface of a log is. Interface names can't say: the Pi's can1 is Control CAN,
 * and bench and radio logs name the buses the other way round. So an interface takes the bus whose DBCs
 * alone define most of its IDs or match the payload length for shared IDs. An interface that carries only shared or unknown IDs takes the bus no
 * other interface has, or stays null.
 */
export function inferBuses(
  catalogue: SignalCatalogue,
  ids: { iface: string; id: number; extended: boolean; length?: number }[],
  known: Map<string, Bus> = new Map()
): Map<string, Bus | null> {
  const votes = new Map<string, { ids: [number, number]; lengths: [number, number] }>();
  ids.forEach(({ iface, id, extended, length }) => {
    const count = votes.get(iface) ?? { ids: [0, 0], lengths: [0, 0] };
    votes.set(iface, count);
    const control = catalogue.defines(0, id, extended);
    const telemetry = catalogue.defines(1, id, extended);
    if (control !== telemetry) count.ids[control ? 0 : 1]++;
    if (control && telemetry && length !== undefined) {
      const controlMatches = catalogue.definition(id, extended, 0)?.message.dlc === length;
      const telemetryMatches = catalogue.definition(id, extended, 1)?.message.dlc === length;
      if (controlMatches !== telemetryMatches) count.lengths[controlMatches ? 0 : 1]++;
    }
  });
  const result = new Map<string, Bus | null>();
  votes.forEach(({ ids, lengths }, iface) => {
    const difference = ids[0] - ids[1] || lengths[0] - lengths[1];
    result.set(iface, known.get(iface) ?? (difference === 0 ? null : difference > 0 ? 0 : 1));
  });
  const taken = new Set([...result.values()].filter((bus) => bus !== null));
  if (taken.size === 1) {
    const other: Bus = taken.has(0) ? 1 : 0;
    result.forEach((bus, iface) => bus === null && result.set(iface, other));
  }
  return result;
}

const LIVE_PATH = /^\/?(vehicles\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)+)$/;

export interface ResolvedName {
  key: string;
  /** The bundled signal the name refers to, when there is one. */
  field?: CatalogueSignal;
  /** True if the name was already a live path, whose values are in the publisher's SI units. */
  isLivePath: boolean;
}

/**
 * The key for a signal named in a file or topic: a live path, `can<bus>.<Message>.<Signal>`,
 * `<Message>.<Signal>`, `<NODE>/<Signal>`, or a bare signal name, with dots or slashes and an optional
 * `/raw`. Returns undefined for a name that isn't recognisably a CAN signal.
 */
export function resolveSignalName(name: string, catalogue = bundledCatalogue()): ResolvedName | undefined {
  const raw = name.endsWith(RAW_SUFFIX) ? RAW_SUFFIX : "";
  const base = name.slice(0, name.length - raw.length);
  const live = base.match(LIVE_PATH);
  if (live) {
    const key = "/" + live[1];
    return { key: key + raw, field: catalogue.get(key), isLivePath: true };
  }
  const parts = base.split(/[./]/);
  const signal = parts[parts.length - 1];
  const done = (key: string, field?: CatalogueSignal) => ({ key: key + raw, field, isLivePath: false });
  const bus = parts[0].match(/^can(\d+)$/);
  if (bus && parts.length === 3) {
    const hint = bus[1] === "0" ? 0 : bus[1] === "1" ? 1 : null;
    const field = catalogue.find(signal, hint, parts[1]);
    if (field !== undefined) return done(field.key, field);
    return hint === null ? undefined : done(signalKey(hint, parts[1], signal));
  }
  const field = catalogue.find(signal, null, parts[parts.length - 2], parts[0]);
  if (field === undefined || parts.length > 3) return undefined;
  const prefixes = parts.slice(0, -1);
  const matches =
    prefixes.length === 0 ||
    (prefixes.length === 1 && (prefixes[0] === field.message.name || catalogue.isSender(signal, prefixes[0]))) ||
    (prefixes.length === 2 && prefixes[1] === field.message.name && catalogue.isSender(signal, prefixes[0]));
  return matches ? done(field.key, field) : undefined;
}

/**
 * The key for a base-station sample name, as JSONL logs and the radio bridge give them:
 * `can<bus>.<Message>.<Signal>`, or else a BMS value's name.
 */
export function resolveSampleName(name: string): { key: string; field?: CatalogueSignal } {
  if (!/^can\d+\./.test(name)) return { key: bmsKey(name) };
  return resolveSignalName(name) ?? { key: name.replace(/\./g, "/") };
}
