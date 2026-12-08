// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Reads the capture-time SEI that the car's video relay adds to every H.264 access unit. The format is in
// Wireless-telem's docs/video-livestream.md, and services/video-relay/src/video_relay/sei.py writes it.
// Pure, so the frame transform worker and the tests can both import it.

/** The MUR capture-time stamp of one video frame. */
export interface CaptureStamp {
  /** Capture time on the car Pi's clock, Unix nanoseconds. The live API stamps CAN samples with the same clock. */
  captureTimeNs: bigint;
  frameSeq: number;
  /** Changes when the relay restarts its pipeline. */
  streamId: number;
  /** Bit 0: the Pi clock is NTP-synchronised. Bit 1: the camera latency is calibrated. */
  flags: number;
}

const UUID = [...new TextEncoder().encode("mur-video-time01")];
const PAYLOAD_SIZE = 36;
const NAL_SEI = 6;
const SEI_USER_DATA_UNREGISTERED = 5;

/** Drops emulation prevention bytes: the 03 in 00 00 03. */
export function unescapeRbsp(ebsp: Uint8Array): Uint8Array {
  const out = new Uint8Array(ebsp.length);
  let length = 0;
  let zeros = 0;
  for (const byte of ebsp) {
    if (zeros >= 2 && byte === 3) {
      zeros = 0;
      continue;
    }
    out[length++] = byte;
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, length);
}

/** The index after the next 00 00 01 start code at or after `from`, or -1. */
function nextStartCode(data: Uint8Array, from: number): number {
  for (let i = from; i + 2 < data.length; i++) {
    if (data[i + 2] > 1) {
      i += 2; // No start code can end at i + 2, so skip ahead
    } else if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      return i + 3;
    }
  }
  return -1;
}

/** The stamp in one SEI RBSP (after the NAL header), if it holds one. */
function stampInSei(rbsp: Uint8Array): CaptureStamp | null {
  let i = 0;
  while (i < rbsp.length && !(rbsp[i] === 0x80 && i === rbsp.length - 1)) {
    let type = 0;
    while (i < rbsp.length && rbsp[i] === 0xff) {
      type += 255;
      i++;
    }
    if (i >= rbsp.length) return null;
    type += rbsp[i++];
    let size = 0;
    while (i < rbsp.length && rbsp[i] === 0xff) {
      size += 255;
      i++;
    }
    if (i >= rbsp.length) return null;
    size += rbsp[i++];
    if (i + size > rbsp.length) return null;
    if (type === SEI_USER_DATA_UNREGISTERED && size >= PAYLOAD_SIZE && UUID.every((b, k) => rbsp[i + k] === b)) {
      const view = new DataView(rbsp.buffer, rbsp.byteOffset + i + 16, PAYLOAD_SIZE - 16);
      return {
        flags: view.getUint8(1),
        captureTimeNs: view.getBigInt64(4),
        frameSeq: view.getUint32(12),
        streamId: view.getUint32(16)
      };
    }
    i += size;
  }
  return null;
}

/**
 * The MUR capture-time stamp in an Annex B access unit, or null if it has none. The relay puts the SEI before
 * the first slice, so the scan stops at the first slice and never reads the picture data.
 */
export function findCaptureStamp(data: Uint8Array): CaptureStamp | null {
  let begin = nextStartCode(data, 0);
  while (begin >= 0 && begin < data.length) {
    const type = data[begin] & 0x1f;
    if (type >= 1 && type <= 5) return null;
    const next = nextStartCode(data, begin + 1);
    if (type === NAL_SEI) {
      let end = next < 0 ? data.length : next - 3;
      while (next >= 0 && end > begin && data[end - 1] === 0) end--; // A four-byte start code's leading zero
      const stamp = stampInSei(unescapeRbsp(data.subarray(begin + 1, end)));
      if (stamp !== null) return stamp;
    }
    begin = next;
  }
  return null;
}
