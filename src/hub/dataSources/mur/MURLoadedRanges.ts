// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Which stretches of the current run are loaded into the live Log, per path and at what resolution, plus the
// pure planning that decides what to fetch and what to evict (issue #78). No DOM or Log access, so it can be
// unit tested with node:test. Times are session seconds.

/** A loaded stretch. `resolution` is seconds per point; 0 means full rate. */
export interface LoadedRange {
  start: number;
  end: number;
  resolution: number;
}

/** One multi-path history request over [start, end], at most `maxPoints` points per path. */
export interface RangeRequest {
  start: number;
  end: number;
  maxPoints: number;
  paths: string[];
}

export interface PlanInput {
  /** Visible time range of the graph. */
  visible: [number, number];
  /** Pixel width of the graph. */
  pixelWidth: number;
  /** Paths shown in the graph. */
  paths: readonly string[];
  /** Start of the current run, in session seconds. */
  runStart: number;
  /** The live edge ("now"), in session seconds. */
  liveEdge: number;
}

/** Fraction of the visible span requested beyond each side, so small scrolls do not refetch. */
export const PAD_FRACTION = 0.5;
/** Points requested per pixel of graph width. */
export const POINTS_PER_PIXEL = 2;
/** A stored range is refetched only when coarser than this multiple of the wanted resolution. */
export const COARSE_TOLERANCE = 2;
/** Lower bound for maxPoints. */
export const MIN_POINTS = 32;

const EPSILON = 1e-9;

/** Seconds per point of a request, as recorded for the loaded range when the reply is downsampled. */
export function requestResolution(request: Pick<RangeRequest, "start" | "end" | "maxPoints">): number {
  return (request.end - request.start) / request.maxPoints;
}

export class LoadedRanges {
  private paths = new Map<string, LoadedRange[]>();

  /** Forgets everything (new run). */
  clear() {
    this.paths.clear();
  }

  /** Sorted, disjoint ranges of a path. Do not modify. */
  get(path: string): readonly LoadedRange[] {
    return this.paths.get(path) ?? [];
  }

  /** Paths that have any ranges. */
  getPaths(): IterableIterator<string> {
    return this.paths.keys();
  }

  /** Marks [start, end] loaded at `resolution`, overriding whatever it overlaps. */
  add(path: string, start: number, end: number, resolution: number) {
    if (!(end >= start)) return;
    let ranges = this.paths.get(path);
    if (!ranges) this.paths.set(path, (ranges = []));
    // Fast path for the live stream, which extends the last full-rate range on every batch.
    const last = ranges[ranges.length - 1];
    if (last && resolution === 0 && last.resolution === 0 && start >= last.start && start <= last.end + EPSILON) {
      if (end > last.end) last.end = end;
      return;
    }
    cut(ranges, start, end);
    // Insert in order, then merge touching neighbours of equal resolution.
    let index = ranges.length;
    while (index > 0 && ranges[index - 1].start > start) index--;
    ranges.splice(index, 0, { start, end, resolution });
    if (index + 1 < ranges.length && mergeable(ranges[index], ranges[index + 1])) {
      ranges[index].end = ranges[index + 1].end;
      ranges.splice(index + 1, 1);
    }
    if (index > 0 && mergeable(ranges[index - 1], ranges[index])) {
      ranges[index - 1].end = ranges[index].end;
      ranges.splice(index, 1);
    }
  }

  /** Marks [start, end] of every path loaded at `resolution`. */
  addAll(paths: Iterable<string>, start: number, end: number, resolution: number) {
    for (const path of paths) this.add(path, start, end, resolution);
  }

  /** Marks [start, end] as not loaded (evicted), cutting the ranges that overlap it. */
  remove(path: string, start: number, end: number) {
    const ranges = this.paths.get(path);
    if (!ranges) return;
    cut(ranges, start, end);
    if (ranges.length === 0) this.paths.delete(path);
  }

  /** Forgets one path (e.g. its field was deleted or its history is being refetched from scratch). */
  removePath(path: string) {
    this.paths.delete(path);
  }

  /** Parts of a reply that can replace history without overwriting equally fine or finer samples. */
  getReplaceable(path: string, start: number, end: number, resolution: number) {
    const protectedRanges = this.get(path).filter((range) => range.resolution <= resolution);
    return uncovered(protectedRanges, start, end).map(([lo, hi]) => ({
      start: lo,
      end: hi,
      excludeStart: protectedRanges.some((range) => range.end === lo),
      excludeEnd: protectedRanges.some((range) => range.start === hi)
    }));
  }
}

function mergeable(a: LoadedRange, b: LoadedRange): boolean {
  return a.resolution === b.resolution && b.start <= a.end + EPSILON;
}

/** Removes [start, end] from the sorted disjoint ranges, splitting where needed. */
function cut(ranges: LoadedRange[], start: number, end: number) {
  let first = 0;
  while (first < ranges.length && ranges[first].end < start) first++;
  let last = first;
  const keep: LoadedRange[] = [];
  while (last < ranges.length && ranges[last].start <= end) {
    const range = ranges[last];
    if (range.start < start) keep.push({ start: range.start, end: start, resolution: range.resolution });
    if (range.end > end) keep.push({ start: end, end: range.end, resolution: range.resolution });
    last++;
  }
  if (last > first) ranges.splice(first, last - first, ...keep);
}

/** Wanted resolution (seconds per point) for a visible span at a pixel width. */
export function wantedResolution(span: number, pixelWidth: number): number {
  return span / (POINTS_PER_PIXEL * Math.max(1, pixelWidth));
}

/** Parts of [lo, hi] not covered by the sorted `good` ranges. */
function uncovered(good: readonly LoadedRange[], lo: number, hi: number): [number, number][] {
  const out: [number, number][] = [];
  let cursor = lo;
  for (const range of good) {
    if (range.end <= cursor) continue;
    if (range.start >= hi) break;
    if (range.start > cursor) out.push([cursor, range.start]);
    cursor = Math.max(cursor, range.end);
    if (cursor >= hi) break;
  }
  if (cursor < hi) out.push([cursor, hi]);
  return out;
}

/**
 * Plans the next history request, or returns null when the visible range is covered well enough.
 *
 * A path is covered where a loaded range is full rate or no coarser than COARSE_TOLERANCE times the wanted
 * resolution. Only stretches that touch the visible range trigger a request, but the request also fetches
 * the missing parts of the padded window, so small scrolls do not refetch. All paths share one request over
 * the span of their missing stretches.
 */
export function planRequest(ranges: LoadedRanges, input: PlanInput): RangeRequest | null {
  const { visible, pixelWidth, paths, runStart, liveEdge } = input;
  const span = visible[1] - visible[0];
  if (paths.length === 0 || !(span > 0) || !(liveEdge > runStart)) return null;
  const wanted = wantedResolution(span, pixelWidth);
  const visibleLo = Math.max(visible[0], runStart);
  const visibleHi = Math.min(visible[1], liveEdge);
  if (!(visibleHi > visibleLo)) return null;
  const windowLo = Math.max(visible[0] - span * PAD_FRACTION, runStart);
  const windowHi = Math.min(visible[1] + span * PAD_FRACTION, liveEdge);
  let start = Infinity;
  let end = -Infinity;
  let triggered = false;
  const worth = Math.min(wanted, (visibleHi - visibleLo) / 2);
  const needed: LoadedRange[] = [];
  for (const path of paths) {
    needed.length = 0;
    for (const range of ranges.get(path)) {
      if (range.resolution === 0 || range.resolution <= wanted * COARSE_TOLERANCE) needed.push(range);
    }
    for (const [lo, hi] of uncovered(needed, windowLo, windowHi)) {
      if (hi - lo <= EPSILON) continue;
      start = Math.min(start, lo);
      end = Math.max(end, hi);
      if (Math.min(hi, visibleHi) - Math.max(lo, visibleLo) > worth) triggered = true;
    }
  }
  if (!triggered) return null;
  const maxPoints = Math.max(
    MIN_POINTS,
    Math.ceil((POINTS_PER_PIXEL * Math.max(1, pixelWidth) * (end - start)) / span)
  );
  return { start, end, maxPoints, paths: [...paths] };
}

export interface Eviction {
  start: number;
  end: number;
  excludeStart?: boolean;
  excludeEnd?: boolean;
  paths: string[];
}

export interface DiscardPlan {
  /** Drop everything before this time (always the run start when a run is reported); null for nothing. */
  clearBefore: number | null;
  /** Loaded stretches to clear and remove from the tracker. */
  evict: Eviction[];
}

export interface DiscardInput {
  ranges: LoadedRanges;
  /** Run start in session seconds, or null when no run is reported. */
  runStart: number | null;
  liveEdge: number;
  /** Preference liveDiscard in seconds, -1 for never. */
  liveDiscard: number;
  /** Visible range of the graph that looks furthest back, or null. Several graphs: pass the union. */
  visible: [number, number] | null;
}

/**
 * Smallest stretch worth evicting: the fraction of liveDiscard (and floor in seconds) below which a stretch is
 * left alone, so the rolling live window does not rewrite every field each second.
 */
export const MIN_EVICT_FRACTION = 0.1;
export const MIN_EVICT_SECONDS = 10;

/**
 * What to drop from the live Log. Without a run this is today's rule (everything older than liveDiscard
 * before the live edge, nothing evicted). With a run, data before the run start always goes. Inside the run,
 * the last liveDiscard seconds and anything overlapping the visible range (plus its padding) stay; the other
 * loaded stretches are evicted, so memory stays bounded however far the user scrolls. liveDiscard -1 keeps
 * the whole run.
 */
export function planDiscard(input: DiscardInput): DiscardPlan {
  const { ranges, runStart, liveEdge, liveDiscard, visible } = input;
  if (runStart === null) {
    return { clearBefore: liveDiscard === -1 ? null : liveEdge - liveDiscard, evict: [] };
  }
  const plan: DiscardPlan = { clearBefore: runStart, evict: [] };
  if (liveDiscard === -1) return plan;

  const keep: [number, number][] = [[liveEdge - liveDiscard, Infinity]];
  if (visible !== null && visible[1] > visible[0]) {
    const pad = (visible[1] - visible[0]) * PAD_FRACTION;
    keep.push([visible[0] - pad, visible[1] + pad]);
  }
  keep.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const interval of keep) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push([interval[0], interval[1]]);
  }
  const minLength = Math.max(MIN_EVICT_SECONDS, liveDiscard * MIN_EVICT_FRACTION);
  const grouped = new Map<string, Eviction>();
  for (const path of ranges.getPaths()) {
    for (const range of ranges.get(path)) {
      let cursor = range.start;
      const pieces: [number, number][] = [];
      for (const [lo, hi] of merged) {
        if (hi <= cursor) continue;
        if (lo >= range.end) break;
        if (lo > cursor) pieces.push([cursor, Math.min(lo, range.end)]);
        cursor = Math.max(cursor, hi);
      }
      if (cursor < range.end) pieces.push([cursor, range.end]);
      for (const [start, end] of pieces) {
        const excludeStart = merged.some(([lo, hi]) => lo <= start && start <= hi);
        const excludeEnd = merged.some(([lo, hi]) => lo <= end && end <= hi);
        const wholeRange = start === range.start && end === range.end;
        if (!wholeRange && end - start < minLength) continue;
        const key = [start, end, excludeStart, excludeEnd].join(":");
        let group = grouped.get(key);
        if (!group) {
          group = {
            start,
            end,
            paths: [],
            ...(excludeStart ? { excludeStart } : {}),
            ...(excludeEnd ? { excludeEnd } : {})
          };
          grouped.set(key, group);
        }
        group.paths.push(path);
      }
    }
  }
  plan.evict = [...grouped.values()].sort((a, b) => a.start - b.start);
  return plan;
}
