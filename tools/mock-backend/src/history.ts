// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Bounded per-signal rolling history with columnar storage, plus spec 01 §5.3 query/downsampling.

import type {
  HistoryResponse,
  HistorySample,
  IngressLink,
  SignalType,
  TelemetrySample,
  TimeQuality
} from "../../../src/shared/mur/contract.ts";

const TQ: TimeQuality[] = ["synchronised", "estimated", "unsynchronised"];
const LINKS: (IngressLink | undefined)[] = [undefined, "rf", "cellular", "lan"];

type Kind = "num" | "i64" | "bool" | "obj";

function kindOf(type: string): Kind {
  if (type === "float64" || type === "enum") return "num";
  if (type === "int64") return "i64";
  if (type === "bool") return "bool";
  return "obj";
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
/** Default history window when from_ns is omitted (5 min). */
export const DEFAULT_WINDOW_NS = 300_000_000_000n;

/** JSON encoding of an int64 per spec §3.2: number when safe, else decimal string. */
export function encodeInt64(v: bigint): number | string {
  return v <= MAX_SAFE && v >= -MAX_SAFE ? Number(v) : v.toString();
}

interface RunClock {
  startNs: bigint;
  tickNs: bigint;
  skewNs: bigint;
  driftPpm: bigint;
  streamId: string;
  quality: TimeQuality;
  link: IngressLink;
}

function growColumn<T extends Uint32Array | Float64Array | BigInt64Array>(
  column: T | null,
  capacity: number,
  Column: new (length: number) => T
): T | null {
  if (!column) return null;
  const grown = new Column(capacity);
  grown.set(column as never);
  return grown;
}

export interface Recording {
  streamId: string;
  storedTick: number;
}

export class HistoryBuffer {
  readonly type: string;
  private capacity: number;
  private readonly run?: RunClock;
  private ticks: Uint32Array | null = null;
  private latencyNs: Uint32Array | null = null;
  private runSeq: Uint32Array | null = null;
  private readonly kind: Kind;
  private tNs: BigInt64Array;
  private recvNs: BigInt64Array;
  private seq: Float64Array;
  private stream: Uint16Array;
  private tq: Uint8Array;
  private link: Uint8Array;
  private num: Float64Array | null = null;
  private i64: BigInt64Array | null = null;
  private obj: unknown[] | null = null;
  private head = 0; // next write index
  private count = 0;
  private static streams: string[] = [];
  private static streamIdx = new Map<string, number>();

  constructor(type: string, capacity: number, run?: RunClock) {
    this.run = run;
    this.type = type;
    this.capacity = Math.max(4, Math.ceil(capacity));
    this.kind = kindOf(type);
    const n = run ? 0 : this.capacity;
    if (run) {
      this.ticks = new Uint32Array(this.capacity);
      this.latencyNs = new Uint32Array(this.capacity);
      this.runSeq = new Uint32Array(this.capacity);
    }
    this.tNs = new BigInt64Array(n);
    this.recvNs = new BigInt64Array(n);
    this.seq = new Float64Array(n);
    this.stream = new Uint16Array(n);
    this.tq = new Uint8Array(n);
    this.link = new Uint8Array(n);
    if (this.kind === "num" || this.kind === "bool")
      this.num = run ? new Float64Array(this.capacity) : new Float64Array(n);
    else if (this.kind === "i64") this.i64 = new BigInt64Array(this.capacity);
    else this.obj = new Array(n);
  }

  pushRun(tick: number, latencyNs: number, seq: number, value: unknown): void {
    if (this.count === this.capacity) {
      this.capacity += Math.max(32, Math.ceil(this.capacity / 8));
      this.ticks = growColumn(this.ticks, this.capacity, Uint32Array);
      this.latencyNs = growColumn(this.latencyNs, this.capacity, Uint32Array);
      this.runSeq = growColumn(this.runSeq, this.capacity, Uint32Array);
      this.num = growColumn(this.num, this.capacity, Float64Array);
      this.i64 = growColumn(this.i64, this.capacity, BigInt64Array);
    }
    const i = this.count++;
    this.ticks![i] = tick;
    this.latencyNs![i] = latencyNs;
    this.runSeq![i] = seq;
    this.storeValue(i, value);
  }

  private timestampAt(i: number, recorded = false): bigint {
    if (!this.run) return this.tNs[i];
    const elapsed = BigInt(this.ticks![i]) * this.run.tickNs;
    if (recorded) return this.run.startNs + elapsed;
    return this.run.startNs + elapsed + this.run.skewNs + (elapsed * this.run.driftPpm) / 1_000_000n;
  }

  latestSample(): HistorySample | null {
    return this.count === 0 ? null : this.sampleAt(this.idx(this.count - 1));
  }

  private static streamIndex(id: string): number {
    let i = HistoryBuffer.streamIdx.get(id);
    if (i === undefined) {
      i = HistoryBuffer.streams.length;
      HistoryBuffer.streams.push(id);
      HistoryBuffer.streamIdx.set(id, i);
    }
    return i;
  }

  get size(): number {
    return this.count;
  }

  push(s: TelemetrySample): void {
    const i = this.head;
    this.tNs[i] = BigInt(s.t_ns);
    this.recvNs[i] = BigInt(s.received_ns);
    this.seq[i] = s.seq;
    this.stream[i] = HistoryBuffer.streamIndex(s.stream_id);
    this.tq[i] = Math.max(0, TQ.indexOf(s.time_quality));
    this.link[i] = Math.max(0, LINKS.indexOf(s.ingress_link));
    this.storeValue(i, s.value);
    this.head = (i + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  private storeValue(i: number, value: unknown): void {
    if (this.kind === "num") this.num![i] = value as number;
    else if (this.kind === "bool") this.num![i] = value ? 1 : 0;
    else if (this.kind === "i64") this.i64![i] = BigInt(value as number | string);
    else this.obj![i] = value;
  }

  /** Physical index of the k-th oldest retained sample. */
  private idx(k: number): number {
    return this.run ? k : (this.head - this.count + k + this.capacity) % this.capacity;
  }

  /** Stream id of the newest sample, or null. */
  latestStream(): string | null {
    if (this.count === 0) return null;
    return this.run?.streamId ?? HistoryBuffer.streams[this.stream[this.idx(this.count - 1)]];
  }

  private sampleAt(i: number, recording?: Recording): HistorySample {
    let value: unknown;
    if (this.kind === "num") value = this.num![i];
    else if (this.kind === "bool") value = this.num![i] !== 0;
    else if (this.kind === "i64") value = encodeInt64(this.i64![i]);
    else {
      const stored = this.obj![i];
      value = typeof stored === "function" ? stored() : stored;
    }
    if (this.run) {
      const tick = this.ticks![i];
      if (recording && tick <= recording.storedTick) {
        // The synthetic recording is decoded in 10-second parts ending at the store watermark.
        const partEnd = recording.storedTick - Math.floor((recording.storedTick - tick) / 1000) * 1000;
        return {
          stream_id: recording.streamId,
          seq: i,
          t_ns: this.timestampAt(i, true).toString(),
          received_ns: (this.run.startNs + BigInt(partEnd) * this.run.tickNs).toString(),
          time_quality: "synchronised",
          value
        };
      }
      return {
        stream_id: this.run.streamId,
        seq: this.runSeq![i],
        t_ns: this.timestampAt(i).toString(),
        received_ns: (
          this.run.startNs +
          BigInt(this.ticks![i]) * this.run.tickNs +
          BigInt(this.latencyNs![i])
        ).toString(),
        time_quality: this.run.quality,
        ingress_link: this.run.link,
        value
      };
    }
    const out: HistorySample = {
      stream_id: HistoryBuffer.streams[this.stream[i]],
      seq: this.seq[i],
      t_ns: this.tNs[i].toString(),
      received_ns: this.recvNs[i].toString(),
      time_quality: TQ[this.tq[i]],
      value
    };
    const link = LINKS[this.link[i]];
    if (link) out.ingress_link = link;
    return out;
  }

  private numericAt(i: number): number {
    if (this.kind === "i64") return Number(this.i64![i]);
    return this.num![i];
  }

  /**
   * Query a time range of one stream.
   * - float64/int64: min/max-preserving bucket downsampling (each bucket keeps its min and max sample)
   * - bool/enum: keep state changes (+ first/last), then min/max buckets if still too many
   * - string: newest `maxPoints` (truncated)
   * - geometry/other: evenly strided raw samples (never averaged)
   */
  query(
    path: string,
    fromNs: bigint | null,
    toNs: bigint | null,
    maxPoints: number,
    streamId?: string,
    recording?: Recording
  ): HistoryResponse {
    const sid = streamId ?? this.latestStream();
    let length = 0;
    let index: (k: number) => number;
    if (this.run) {
      const last = this.count - 1;
      const to = toNs ?? (last >= 0 ? this.timestampAt(last, this.isRecorded(last, recording)) : 0n);
      const from = fromNs ?? to - DEFAULT_WINDOW_NS;
      const low = this.bound(from, false, recording);
      let high = this.bound(to, true, recording);
      if (sid !== this.run.streamId) {
        // The stream filter selects the live stream. The recording covers its own time span.
        high = Math.min(
          high,
          this.bound(
            recording ? this.run.startNs + BigInt(recording.storedTick) * this.run.tickNs : from,
            !!recording,
            recording
          )
        );
      }
      length = Math.max(0, high - low);
      index = (k) => low + k;
    } else {
      const sidIdx = sid === null ? -1 : HistoryBuffer.streamIdx.get(sid);
      const inStream: number[] = [];
      if (sidIdx !== undefined && sidIdx >= 0) {
        for (let k = 0; k < this.count; k++) {
          const i = this.idx(k);
          if (this.stream[i] === sidIdx) inStream.push(i);
        }
      }
      const to = toNs ?? (inStream.length ? this.tNs[inStream[inStream.length - 1]] : 0n);
      const from = fromNs ?? to - DEFAULT_WINDOW_NS;
      const sel = inStream.filter((i) => this.tNs[i] >= from && this.tNs[i] <= to);
      length = sel.length;
      index = (k) => sel[k];
    }
    let chosen: number[];
    let downsampled = false;
    let truncated = false;
    if (length > maxPoints) {
      const type = this.type as SignalType;
      if (type === "float64" || type === "int64") {
        chosen = this.minMax(length, index, maxPoints, !!this.run);
        downsampled = true;
      } else if (type === "bool" || type === "enum") {
        chosen = this.changes(length, index);
        if (this.run) {
          truncated = chosen.length > maxPoints;
          if (truncated) chosen = chosen.slice(-maxPoints);
        } else {
          if (chosen.length > maxPoints) {
            const changes = chosen;
            chosen = this.minMax(changes.length, (k) => changes[k], maxPoints);
          }
          downsampled = true;
        }
      } else if (type === "string") {
        chosen = Array.from({ length: maxPoints }, (_, k) => index(length - maxPoints + k));
        truncated = true;
      } else {
        chosen = this.stride(length, index, maxPoints);
        downsampled = true;
      }
    } else {
      chosen = Array.from({ length }, (_, k) => index(k));
    }
    return {
      path,
      samples: chosen.map((i) => this.sampleAt(i, recording)),
      truncated,
      downsampled,
      stream_id: sid
    };
  }

  private isRecorded(i: number, recording?: Recording): boolean {
    return recording !== undefined && this.ticks![i] <= recording.storedTick;
  }

  private bound(time: bigint, inclusive: boolean, recording?: Recording): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const value = this.timestampAt(mid, this.isRecorded(mid, recording));
      if (value < time || (inclusive && value === time)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private minMax(n: number, index: (k: number) => number, maxPoints: number, keepNewest = false): number[] {
    if (maxPoints === 1 && keepNewest) return [index(n - 1)];
    const bucketPoints = keepNewest && maxPoints > 2 ? maxPoints - 1 : maxPoints;
    const buckets = Math.max(1, Math.floor(bucketPoints / 2));
    const out: number[] = [];
    for (let b = 0; b < buckets; b++) {
      const lo = Math.floor((b * n) / buckets);
      const hi = Math.floor(((b + 1) * n) / buckets);
      if (hi <= lo) continue;
      let iMin = lo;
      let iMax = lo;
      let min = this.numericAt(index(lo));
      let max = min;
      for (let k = lo + 1; k < hi; k++) {
        const v = this.numericAt(index(k));
        if (v < min) {
          min = v;
          iMin = k;
        }
        if (v > max) {
          max = v;
          iMax = k;
        }
      }
      out.push(index(Math.min(iMin, iMax)));
      if (iMin !== iMax) out.push(index(Math.max(iMin, iMax)));
    }
    const newest = index(n - 1);
    if (keepNewest && out.at(-1) !== newest) {
      if (out.length === maxPoints) out.pop();
      out.push(newest);
    }
    return out;
  }

  private changes(n: number, index: (k: number) => number): number[] {
    const out: number[] = [];
    for (let k = 0; k < n; k++) {
      if (k === 0 || k === n - 1 || this.num![index(k)] !== this.num![index(k - 1)]) out.push(index(k));
    }
    return out;
  }

  private stride(n: number, index: (k: number) => number, maxPoints: number): number[] {
    if (maxPoints <= 1) return [index(n - 1)];
    const out: number[] = [];
    for (let k = 0; k < maxPoints; k++) out.push(index(Math.round((k * (n - 1)) / (maxPoints - 1))));
    return out;
  }
}
