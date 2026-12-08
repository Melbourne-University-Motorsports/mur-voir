// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/** RTP video timestamps count at 90 kHz. */
const RTP_HZ = 90000;
const NS_PER_TICK = 1e9 / RTP_HZ;

/** The signed difference a - b of two 32-bit RTP timestamps, assuming they are less than half a wrap apart. */
export function rtpDelta(a: number, b: number): number {
  return ((a - b + 0x80000000) >>> 0) - 0x80000000;
}

/**
 * Maps the RTP timestamps of received frames to their capture times, for the last few seconds of video. The
 * frame transform records each stamped frame as it arrives, and the `<video>` element's frame callback looks up
 * the frame on screen.
 */
export class FrameClock {
  /** Received frames in arrival order. RTP timestamps increase with arrival for a stream without B-frames. */
  private entries: { rtp: number; captureNs: bigint }[] = [];

  constructor(private readonly keepTicks = 5 * RTP_HZ) {}

  /** Records a frame's capture time. A timestamp far from the newest entry (a new stream) clears the rest. */
  record(rtp: number, captureNs: bigint) {
    const newest = this.entries.at(-1);
    if (newest !== undefined && Math.abs(rtpDelta(rtp, newest.rtp)) > this.keepTicks) this.entries = [];
    this.entries.push({ rtp: rtp >>> 0, captureNs });
    let drop = 0;
    while (drop < this.entries.length - 1 && rtpDelta(rtp, this.entries[drop].rtp) > this.keepTicks) drop++;
    if (drop > 0) this.entries.splice(0, drop);
  }

  clear() {
    this.entries = [];
  }

  /** The newest recorded frame, or null. */
  newest(): { rtp: number; captureNs: bigint } | null {
    return this.entries.at(-1) ?? null;
  }

  /**
   * The capture time of the frame with this RTP timestamp. A frame without an entry is placed relative to the
   * nearest entry at 90 kHz. Null when nothing is recorded or the nearest entry is over a second away.
   */
  captureTimeOf(rtp: number): bigint | null {
    let nearest: { rtp: number; captureNs: bigint } | null = null;
    let nearestDelta = Infinity;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const delta = rtpDelta(rtp, this.entries[i].rtp);
      if (delta === 0) return this.entries[i].captureNs;
      if (Math.abs(delta) < Math.abs(nearestDelta)) {
        nearest = this.entries[i];
        nearestDelta = delta;
      }
    }
    if (nearest === null || Math.abs(nearestDelta) > RTP_HZ) return null;
    return nearest.captureNs + BigInt(Math.round(nearestDelta * NS_PER_TICK));
  }
}
