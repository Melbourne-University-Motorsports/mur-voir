// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/**
 * The car's cellular publisher converts each DBC value to SI before sending it. This is a copy of its
 * table: DBC unit -> [multiplier, offset]. Units not listed are sent unchanged.
 *
 * Source of truth: Wireless-telem services/telem/src/telem/cellular.py, UNITS, at commit 2b6b8df.
 * test/signal-catalogue.test.ts pins every entry and names every other unit the bundled DBCs use, so a
 * DBC update that adds a unit fails there until someone checks cellular.py.
 */
export const PUBLISHER_UNITS: { [unit: string]: [number, number] } = {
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
};

/** Unit names sent alongside the converted values by cellular.py. */
export const PUBLISHER_UNIT_NAMES: Readonly<Record<string, string>> = {
  "%": "1",
  degC: "K",
  deg: "rad",
  rpm: "rad/s",
  "km/h": "m/s",
  mV: "V",
  mm: "m",
  ms: "s",
  us: "s",
  kHz: "Hz",
  kOhm: "Ohm",
  kW: "W",
  psi: "Pa",
  raw: "1"
};
