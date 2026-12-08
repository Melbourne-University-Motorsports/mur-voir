// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import test from "node:test";
import { findCaptureStamp, unescapeRbsp } from "../../src/shared/video/captureStamp";
import { FrameClock, rtpDelta } from "../../src/shared/video/FrameClock";
import { carWhepUrl } from "../../src/shared/video/whepUrl";

const hex = (text: string) => Uint8Array.from(text.match(/../g)!.map((byte) => parseInt(byte, 16)));

// From Wireless-telem's video_relay.sei: insert(au, build(Stamp(1765180800000000003, 0, 0x301, flags=3))) into
// AUD, SPS, PPS and an IDR slice. The zero frame number, reserved bytes and stream ID need emulation prevention.
const RELAY_AU = hex(
  "0000000109f0000000016742001f00000168ce3c80000000010605246d75722d766964656f2d74696d65303101030000187f2e95d4" +
    "57000300000300000300000303018000000165888400000301"
);

test("reads the relay's capture stamp, removing emulation prevention", () => {
  assert.deepEqual(findCaptureStamp(RELAY_AU), {
    captureTimeNs: 1765180800000000003n,
    frameSeq: 0,
    streamId: 0x301,
    flags: 3
  });
});

test("an access unit without the stamp has none, and the slice is never read", () => {
  const withoutSei = hex("0000000109f00000000165888400000301");
  assert.equal(findCaptureStamp(withoutSei), null);
  // The stamp after a slice is not the relay's: it always comes first
  const sei = RELAY_AU.subarray(21, RELAY_AU.length - 11);
  const late = new Uint8Array([...hex("00000165888400"), ...sei]);
  assert.equal(findCaptureStamp(late), null);
  assert.equal(findCaptureStamp(new Uint8Array()), null);
  assert.equal(findCaptureStamp(RELAY_AU.subarray(0, 60)), null, "a truncated SEI is ignored");
});

test("unescapes 00 00 03 only", () => {
  assert.deepEqual([...unescapeRbsp(hex("0000030100000300000304"))], [0, 0, 1, 0, 0, 0, 0, 4]);
});

test("the frame clock finds shown frames and extrapolates at 90 kHz", () => {
  const clock = new FrameClock();
  const base = 0xffffff00; // Wraps past 2^32 between frames
  for (let i = 0; i < 10; i++) clock.record((base + i * 3000) >>> 0, 1_000_000_000n + BigInt(i) * 33_333_333n);
  assert.equal(clock.captureTimeOf((base + 3000 * 4) >>> 0), 1_133_333_332n);
  // A frame without a stamp, 1000 ticks (11.1 ms) after the fifth
  assert.equal(clock.captureTimeOf((base + 3000 * 4 + 1000) >>> 0), 1_133_333_332n + 11_111_111n);
  assert.equal(clock.captureTimeOf((base + 200000) >>> 0), null, "over a second from any entry");
  assert.equal(rtpDelta(5, 0xfffffffb), 10);

  // A new stream far away in RTP time replaces the old entries
  clock.record(0x40000000, 5n);
  assert.equal(clock.captureTimeOf(0x40000000), 5n);
  assert.equal(clock.captureTimeOf(base), null);
});

test("the frame clock keeps only the last few seconds", () => {
  const clock = new FrameClock(90000);
  for (let i = 0; i <= 90; i++) clock.record(i * 3000, BigInt(i));
  assert.equal(clock.captureTimeOf(0), null);
  assert.equal(clock.captureTimeOf(3000 * 60), 60n);
});

test("the WHEP URL follows the MUR Telemetry address", () => {
  assert.equal(carWhepUrl("http://mur-base:8080"), "http://mur-base:8889/video/car/whep");
  assert.equal(
    carWhepUrl("http://mur-base.tailnet.internal:8080/"),
    "http://mur-base.tailnet.internal:8889/video/car/whep"
  );
  assert.equal(carWhepUrl("https://voir.melbourneuniracing.com"), "https://voir.melbourneuniracing.com/video/car/whep");
  assert.equal(carWhepUrl("http://localhost:5808"), "http://localhost:5808/video/car/whep");
  assert.equal(carWhepUrl("900 MHz radio"), null);
});
