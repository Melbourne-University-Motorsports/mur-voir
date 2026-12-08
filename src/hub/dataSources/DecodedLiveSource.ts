// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { BackendState, Freshness, LiveStatusProvider, LiveStatusSummary } from "../../shared/LiveStatus";
import Log from "../../shared/log/Log";
import { liveClock } from "../FrameScheduler";
import { LiveValue } from "./can/CANFrame";
import { bundledCatalogue } from "./can/SignalCatalogue";
import { LiveDataSource, LiveDataSourceStatus } from "./LiveDataSource";
import { LiveClock, SessionTimeBase } from "./SessionTime";

/**
 * The shared half of the live sources that decode values themselves (MQTT and the 900 MHz radio):
 * writing samples on the session time base, tracking each field's freshness and publishing the log.
 */
export default abstract class DecodedLiveSource extends LiveDataSource implements LiveStatusProvider {
  protected backend: BackendState = "connecting";
  /** A field older than this many seconds is stale, then offline. */
  protected abstract readonly staleAfter: number;
  protected abstract readonly offlineAfter: number;
  /** Keyed without a leading slash. */
  private receipts = new Map<string, { time: number; approximate: boolean }>();
  private types = new Map<string, string>();
  private timeBase = new SessionTimeBase();
  private clock = new LiveClock();
  private dirty = false;
  private outputTimer: ReturnType<typeof setInterval> | null = null;

  connect(
    address: string,
    status: (status: LiveDataSourceStatus) => void,
    output: (log: Log, time: () => number) => void
  ) {
    super.connect(address, status, output);
    this.log = new Log();
    this.outputTimer = setInterval(() => {
      if (!this.dirty || !this.log) return;
      this.dirty = false;
      this.outputCallback?.(this.log, () => this.clock.now(Date.now()) ?? 0);
    }, 1000 / liveClock.fps); // Output to the hub at the live frame pace
  }

  stop() {
    super.stop();
    if (this.outputTimer !== null) clearInterval(this.outputTimer);
  }

  /** Writes one sample. `synchronised` says whether its own timestamp can be trusted. */
  protected put(sample: LiveValue, receivedNs: bigint, now: number, synchronised = sample.tNs !== null) {
    if (!this.log) return;
    const path = sample.path;
    const type = sample.value instanceof Uint8Array ? "raw" : typeof sample.value;
    // A malformed publisher cannot reinterpret a field's existing history.
    if (this.types.has(path) && this.types.get(path) !== type) return;
    const time = this.timeBase.sampleTime({
      t_ns: sample.tNs ?? receivedNs.toString(),
      received_ns: receivedNs.toString(),
      time_quality: synchronised ? "synchronised" : "unsynchronised"
    });
    if (!time || time.seconds < 0) return;
    this.types.set(path, type);
    if (typeof sample.value === "number") this.log.putNumber(path, time.seconds, sample.value);
    else if (typeof sample.value === "boolean") this.log.putBoolean(path, time.seconds, sample.value);
    else if (typeof sample.value === "string") this.log.putString(path, time.seconds, sample.value);
    else this.log.putRaw(path, time.seconds, sample.value);
    const metadata = sample.metadata ?? bundledCatalogue().metadata(path);
    if (metadata && !this.log.getMetadataString(path)) this.log.setMetadataString(path, JSON.stringify(metadata));
    this.receipts.set(path.replace(/^\//, ""), { time: now, approximate: time.approximate });
    this.clock.observe(time.seconds, now);
    this.dirty = true;
  }

  getStatusProvider(): LiveStatusProvider {
    return this;
  }
  getFieldAge(key: string): number | null {
    const receipt = this.receipts.get(key.replace(/^\//, ""));
    return receipt ? Math.max(0, (Date.now() - receipt.time) / 1000) : null;
  }
  getFieldFreshness(key: string): Freshness | null {
    const age = this.getFieldAge(key);
    if (age === null) return null;
    if (this.backend !== "connected" || age > this.offlineAfter) return "offline";
    return age > this.staleAfter ? "stale" : "online";
  }
  isFieldUnsynchronised(key: string): boolean {
    const receipt = this.receipts.get(key.replace(/^\//, ""));
    return !!receipt?.approximate && Date.now() - receipt.time < 5000;
  }
  protected summary(backendDetail: string): LiveStatusSummary {
    return {
      backend: this.backend,
      backendDetail,
      viewedRun: 0,
      runCount: 1,
      hasFreshData: Array.from(this.receipts.keys()).some((key) => this.getFieldFreshness(key) === "online")
    };
  }
  abstract getLiveStatus(): LiveStatusSummary;
}
