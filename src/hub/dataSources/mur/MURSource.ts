// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Live source for the MUR telemetry backend (spec 01 §5: HTTP catalogue/history + WebSocket live).
// Contract types come from src/shared/mur/contract.ts, generated from the pinned live API schema.
//
// - Catalogue: hello -> catalogue_snapshot builds the tree; upserts/removes update it live. The descriptor
//   unit goes into field metadata so Log.getUnit and unit conversion work (MURLogAdapter).
// - Subscriptions: one subscription ("mur-voir-active") holding exactly the active fields of the tabs and
//   sidebar, replaced atomically whenever that set changes (same diff as NT4Source.periodic()).
// - History: fetched when a field becomes active in a tab; a 501 response disables later history requests.
// - Dedup on (path, stream_id, seq) (MURDedup). Time: BigInt session-relative seconds (MURTime).
// - Segments: a clock rewind starts a new segment (MURSegments): the Log is replaced and the hub
//   resets the selection, so the new run never mixes with the old one.
// - Reconnect: automatic with backoff; fresh snapshot, then the subscription is replayed by periodic().

import Log from "../../../shared/log/Log";
import LoggableType from "../../../shared/log/LoggableType";
import type {
  AvailabilityState,
  CatalogueSnapshotOp,
  CoreServerOp,
  CurrentRun,
  HistoryBatchResponse,
  HistoryResponse,
  SignalDescriptor,
  TelemetrySample
} from "../../../shared/mur/contract";
import { logInfo, reportOnce } from "../../../shared/report";
import { SelectionMode } from "../../../shared/Selection";
import { LiveDataSource, LiveDataSourceStatus } from "../LiveDataSource";
import { BackendState, Freshness, LiveStatusProvider, LiveStatusSummary } from "../LiveStatus";
import { SampleDeduplicator } from "./MURDedup";
import { LoadedRanges, planDiscard, planRequest, requestResolution, type RangeRequest } from "./MURLoadedRanges";
import {
  createField,
  deleteField,
  getLayoutSignature,
  getMetadataString,
  keyToPath,
  pathToKey,
  writeValue
} from "./MURLogAdapter";
import { SegmentTracker } from "./MURSegments";
import { LiveClock, parseNs, sessionSecondsToNs, SessionTimeBase } from "./MURTime";

const API_VERSION = 1;
const SUBSCRIPTION_ID = "mur-voir-active";
const MAX_RATE_HZ = 50;
/** Output to the hub at the live frame pace (FrameScheduler LIVE_FPS). */
const OUTPUT_PERIOD_MS = 1000 / 20;
/** How often the subscription is checked against the fields the tabs and sidebar show. */
const SUBSCRIPTION_PERIOD_MS = 250;
const HISTORY_MAX_POINTS = 2000;
const HISTORY_WINDOW_S = 300;
const HISTORY_BATCH_MAX_PATHS = 64;
const HISTORY_RANGE_SETTLE_MS = 200;
const ONE_NS = 1e-9;
const HISTORY_RESUME_MAX_POINTS = 20000;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 5000;
const UNSYNC_HOLD_MS = 3000; // How long a signal stays flagged after its last unsynchronised sample

/** Turns a user-entered address into an HTTP base URL ("localhost:8090" -> "http://localhost:8090"). */
export function normaliseBaseUrl(address: string): string {
  let url = address.trim();
  if (url.startsWith("ws://")) url = "http://" + url.slice(5);
  if (url.startsWith("wss://")) url = "https://" + url.slice(6);
  if (!/^https?:\/\//.test(url)) url = "http://" + url;
  url = url.replace(/\/+$/, "");
  url = url.replace(/\/api\/v1(\/live)?$/, "");
  return url;
}

interface RunState {
  name: string;
  startNs: bigint;
  storedToNs: bigint | null;
}

interface RangeFetch {
  request: RangeRequest;
  controller: AbortController;
}

export default class MURSource extends LiveDataSource implements LiveStatusProvider {
  private baseUrl = "";
  private socket: WebSocket | null = null;
  private reconnectTimeout: number | null = null;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private periodicActive = false;
  private periodicTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSubscriptionCheck = -Infinity;
  private shouldRunOutputCallback = false;
  /** Paths written since the hub last asked, or null after a change to the catalogue or the log. */
  private changedFields: Set<string> | null = null;

  private receiptTimes = new Map<string, number>();
  /** Backend time of the newest sample per path, where a later history request resumes. */
  private lastSampleNs = new Map<string, bigint>();
  /**
   * Where history resumes for a path that stopped streaming (its tab was hidden, or the socket dropped):
   * its newest sample at that moment. Kept until a backfill merges, so samples that arrive later (e.g.
   * for the sidebar) cannot move it past the gap.
   */
  private resumeFrom = new Map<string, bigint>();
  private backend: BackendState = "connecting";
  private backendDetail = "";

  private descriptors = new Map<string, SignalDescriptor>();
  private layouts = new Map<string, string>();
  private catalogue: { epoch: string; revision: number } | null = null;
  private availability = new Map<string, { state: AvailabilityState; lastSeenNs: string | null }>();
  private unsynchronised = new Map<string, number>(); // path -> wall time of the last unsynchronised sample

  private timeBase = new SessionTimeBase();
  private clock = new LiveClock();
  private dedup = new SampleDeduplicator();
  private segments = new SegmentTracker();

  private requests = new AbortController();
  private subscribedPaths: string[] = [];
  private historyRequested = new Map<string, number>();
  private historyGeneration = 0;
  private historyAvailable: boolean | null = null;
  private batchHistoryAvailable = true;
  private currentRun: RunState | null = null;
  private lastRunName: string | null = null;
  private runStart: number | null = null;
  private runRevision = 0;
  private loadedRanges = new LoadedRanges();
  private liveCoveredThrough: number | null = null;
  private historyPending = new Map<string, number>();
  private rangeFetch: RangeFetch | null = null;
  private visibleRange: [number, number] | null = null;
  private visibleWidth = 0;
  private visibleAtMaxZoom = false;
  private visibleCursor: number | null = null;
  private hasNarrowedView = false;
  private viewChangedAt = -Infinity;
  private lastRangeCheck = -Infinity;
  // One attempt per batch of paths until the viewport, shown paths or recording watermark changes.
  private attemptedBatches = new Set<number>();
  private rangePaths: string[] = [];

  connect(
    address: string,
    statusCallback: (status: LiveDataSourceStatus) => void,
    outputCallback: (log: Log, timeSupplier: () => number) => void
  ) {
    // The base class trims with clearBeforeTime(max(0, now - discard)), which pins the range start to 0 even
    // when the session starts later. Trim here instead, only once there is data older than the discard window.
    super.connect(address, statusCallback, outputCallback, false);
    this.baseUrl = normaliseBaseUrl(address);
    this.log = new Log();
    this.openSocket();

    // Periodic subscription updates and output. A timer, not an idle callback: idle callbacks run
    // every display frame, and output faster than the live frame pace is never seen.
    this.periodicActive = true;
    const periodic = () => {
      if (!this.periodicActive) return;
      this.periodic();
      this.periodicTimer = setTimeout(periodic, OUTPUT_PERIOD_MS);
    };
    periodic();
  }

  stop() {
    super.stop();
    this.requests.abort();
    this.cancelRangeFetch();
    this.periodicActive = false;
    if (this.periodicTimer !== null) clearTimeout(this.periodicTimer);
    this.periodicTimer = null;
    if (this.reconnectTimeout !== null) window.clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = null;
    if (this.socket !== null) {
      this.socket.onopen = this.socket.onmessage = this.socket.onerror = this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
  }

  // ------------------------------------------------------------------------------------------
  // Connection

  private openSocket() {
    if (this.status === LiveDataSourceStatus.Stopped) return;
    this.backend = this.backendDetail === "" ? "connecting" : this.backend;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.baseUrl.replace(/^http/, "ws") + "/api/v1/live");
    } catch (error) {
      this.backend = "error";
      this.backendDetail = "Invalid address: " + this.baseUrl;
      this.setStatus(LiveDataSourceStatus.Error);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.reconnectDelayMs = RECONNECT_MIN_MS;
      socket.send(JSON.stringify({ op: "hello", api_version: API_VERSION }));
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let message: CoreServerOp;
      try {
        message = JSON.parse(event.data);
      } catch {
        reportOnce("MUR", "Ignoring a message that is not JSON", "non-JSON message");
        return;
      }
      this.handleMessage(message);
    };
    socket.onerror = () => {
      this.backend = "error";
      this.backendDetail = "Cannot reach " + this.baseUrl;
      this.setStatus(LiveDataSourceStatus.Error);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.cancelRangeFetch();
      this.attemptedBatches.clear();
      this.liveCoveredThrough = null;
      this.catalogue = null;
      this.subscribedPaths.forEach((path) => this.retireHistory(path));
      this.subscribedPaths = [];
      this.lastSubscriptionCheck = -Infinity;
      if (this.backend === "connected") {
        this.backend = "connecting";
        this.backendDetail = "Connection lost, reconnecting";
      }
      this.setStatus(LiveDataSourceStatus.Error);
      this.setStatus(LiveDataSourceStatus.Connecting);
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.status === LiveDataSourceStatus.Stopped || this.reconnectTimeout !== null) return;
    this.reconnectTimeout = window.setTimeout(() => {
      this.reconnectTimeout = null;
      this.openSocket();
    }, this.reconnectDelayMs);
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, RECONNECT_MAX_MS);
  }

  private send(message: object) {
    if (this.socket !== null && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  // ------------------------------------------------------------------------------------------
  // Server messages

  private handleMessage(message: CoreServerOp) {
    switch (message.op) {
      case "catalogue_snapshot":
        this.handleSnapshot(message);
        break;
      case "current_run":
        this.updateCurrentRun(message.current_run);
        break;
      case "catalogue_upsert":
        if (!this.isNextRevision(message.catalogue_epoch, message.revision)) return;
        this.upsertDescriptor(message.signal);
        this.changedFields = null;
        this.shouldRunOutputCallback = true;
        break;
      case "catalogue_remove":
        if (!this.isNextRevision(message.catalogue_epoch, message.revision)) return;
        this.forgetPathHistory(message.path);
        this.descriptors.delete(message.path);
        this.layouts.delete(message.path);
        this.availability.delete(message.path);
        if (this.log) deleteField(this.log, message.path);
        this.changedFields = null;
        this.shouldRunOutputCallback = true;
        break;
      case "availability":
        this.availability.set(message.path, { state: message.state, lastSeenNs: message.last_seen_ns });
        this.changedFields?.add(message.path); // Its freshness mark changes
        this.shouldRunOutputCallback = true;
        break;
      case "samples": {
        const now = Date.now();
        for (const sample of message.samples) this.handleSample(sample, now);
        break;
      }
      case "error":
        reportOnce("MUR backend error " + message.code, message.message, message.message);
        break;
      default:
        // Unknown ops are ignored (spec 01 extensions)
        break;
    }
  }

  private isNextRevision(epoch: string, revision: number): boolean {
    if (this.catalogue === null || epoch !== this.catalogue.epoch) return false;
    if (revision <= this.catalogue.revision) return false;
    this.catalogue.revision = revision;
    return true;
  }

  private handleSnapshot(snapshot: CatalogueSnapshotOp) {
    // Discard the old epoch/revision and reconcile the tree with the fresh snapshot (spec 01 §5.2 reconnect)
    this.updateCurrentRun(snapshot.current_run ?? null);
    this.catalogue = { epoch: snapshot.catalogue_epoch, revision: snapshot.revision };
    const newPaths = new Set(snapshot.signals.map((signal) => signal.path));
    Array.from(this.descriptors.keys()).forEach((path) => {
      if (!newPaths.has(path)) {
        this.forgetPathHistory(path);
        this.descriptors.delete(path);
        this.layouts.delete(path);
        if (this.log) deleteField(this.log, path);
      }
    });
    snapshot.signals.forEach((signal) => this.upsertDescriptor(signal));
    this.availability.clear();

    // Subscriptions are not durable across sockets: periodic() replays them. Refetch history to fill the gap.
    this.subscribedPaths = [];
    this.liveCoveredThrough = null;
    this.lastSubscriptionCheck = -Infinity;
    this.historyRequested.clear();

    this.backend = "connected";
    this.backendDetail = "";
    this.setStatus(LiveDataSourceStatus.Active);
    this.changedFields = null;
    this.shouldRunOutputCallback = true;
  }

  private upsertDescriptor(descriptor: SignalDescriptor) {
    if (!this.log) return;
    const layout = getLayoutSignature(descriptor);
    const oldLayout = this.layouts.get(descriptor.path);
    if (oldLayout !== undefined && oldLayout !== layout) {
      // Incompatible type or schema change: never interpret old data with the new schema
      this.forgetPathHistory(descriptor.path);
      deleteField(this.log, descriptor.path);
    }
    this.descriptors.set(descriptor.path, descriptor);
    this.layouts.set(descriptor.path, layout);
    createField(this.log, descriptor);
    const metadata = getMetadataString(descriptor);
    if (this.log.getMetadataString("/" + descriptor.path) !== metadata) {
      this.log.setMetadataString("/" + descriptor.path, metadata);
    }
  }

  private handleSample(sample: TelemetrySample, now: number) {
    if (!this.log) return;
    const descriptor = this.descriptors.get(sample.path);
    if (descriptor === undefined) return;

    // A run change can arrive before the last live batch from the previous run.
    let time = this.timeBase.sampleTime(sample);
    if (time === null || (this.runStart !== null && time.seconds < this.runStart)) return;
    let decision = this.segments.observe(sample.path, sample.stream_id, sample.seq, time.seconds, !time.approximate);
    if (decision === "drop") return;
    if (decision === "new-segment") {
      this.startNewSegment();
      time = this.timeBase.sampleTime(sample)!;
      this.segments.observe(sample.path, sample.stream_id, sample.seq, time.seconds, !time.approximate);
    }
    if (time.seconds < 0 || !this.dedup.accept(sample.path, sample.stream_id, sample.seq, time.seconds)) return;

    const key = pathToKey(sample.path);
    const field = this.log.getField(key);
    const previousVersion = field?.getDataVersion();
    if (!writeValue(this.log, descriptor, time.seconds, sample.value)) {
      reportOnce("MUR", { expected: descriptor.type, value: sample.value }, "wrong value type for " + sample.path);
      return;
    }

    // A new subscription replays a quiet signal's last sample. That is not a new receipt, and counting it
    // as one would show the stale value as seconds old.
    const known = this.availability.get(sample.path);
    const replayed =
      known !== undefined &&
      known.state !== "online" &&
      known.lastSeenNs !== null &&
      BigInt(sample.t_ns) <= BigInt(known.lastSeenNs);
    if (!replayed) this.receiptTimes.set(sample.path, now);
    const lastNs = this.lastSampleNs.get(sample.path);
    if (lastNs === undefined || time.timestampNs > lastNs) this.lastSampleNs.set(sample.path, time.timestampNs);
    const becameAvailable = !this.availability.has(sample.path);
    if (becameAvailable) {
      this.availability.set(sample.path, { state: "online", lastSeenNs: sample.t_ns });
    }
    if (time.approximate) {
      this.unsynchronised.set(sample.path, now);
    } else {
      this.unsynchronised.delete(sample.path);
    }
    this.clock.observe(time.seconds, now);
    if (this.runStart !== null && this.liveCoveredThrough === null) this.liveCoveredThrough = time.seconds;
    const structured = field?.getType() === LoggableType.Empty;
    if (becameAvailable || field === null || structured || field.getDataVersion() !== previousVersion) {
      this.changedFields?.add(sample.path);
      this.shouldRunOutputCallback = true;
    }
  }

  private updateCurrentRun(run: CurrentRun | null | undefined) {
    if (run === undefined) return;
    const startNs = parseNs(run?.start_ns);
    if (run === null || startNs === null) {
      if (this.currentRun !== null) {
        this.runRevision++;
        this.currentRun = null;
        this.runStart = null;
        this.log?.setRunStart(null);
        this.changedFields = null;
        this.shouldRunOutputCallback = true;
        this.cancelRangeFetch();
        this.loadedRanges.clear();
        this.visibleRange = null;
        this.hasNarrowedView = false;
        this.liveCoveredThrough = null;
      }
      return;
    }

    const storedToNs = parseNs(run.stored_to_ns);
    if (this.lastRunName !== null && this.lastRunName !== run.name) {
      this.startNewSegment({ name: run.name, startNs, storedToNs });
    } else if (this.currentRun === null) {
      this.applyRun({ name: run.name, startNs, storedToNs });
      this.liveCoveredThrough = this.clock.now(Date.now());
    } else if (
      storedToNs !== null &&
      (this.currentRun.storedToNs === null || storedToNs > this.currentRun.storedToNs)
    ) {
      this.currentRun.storedToNs = storedToNs;
      this.attemptedBatches.clear();
    }
  }

  private applyRun(run: RunState) {
    this.runRevision++;
    this.currentRun = run;
    this.lastRunName = run.name;
    this.timeBase.setEpochFromRunStart(run.startNs);
    this.runStart = Math.max(0, this.timeBase.secondsOf(run.startNs)!);
    this.log?.setRunStart(this.runStart);
    this.changedFields = null;
    this.shouldRunOutputCallback = true;
    this.attemptedBatches.clear();
    this.lastDiscard = -Infinity;
  }

  /** Replaces the Log after a clock rewind or a change of recording. */
  private startNewSegment(run?: RunState) {
    // The publisher can keep its stream ID across a recording change. The new run start fences off old samples.
    this.segments.startNewSegment(run === undefined);
    this.cancelRangeFetch();
    this.loadedRanges.clear();
    this.currentRun = null;
    this.runStart = null;
    this.runRevision++;
    this.visibleRange = null;
    this.hasNarrowedView = false;
    this.liveCoveredThrough = null;
    // Deduplication and history progress belong to this run's time base.
    this.dedup.clear();
    this.timeBase.resetSegment();
    this.clock.reset();
    this.unsynchronised.clear();
    this.historyRequested.clear();
    this.historyPending.clear();

    this.log = new Log();
    this.receiptTimes.clear();
    this.lastSampleNs.clear();
    this.resumeFrom.clear();
    // Keep availability from the snapshot that preceded this stream.
    this.descriptors.forEach((descriptor) => createField(this.log!, descriptor));
    if (run !== undefined) {
      this.availability.clear();
      this.applyRun(run);
    }
    logInfo("MUR", "Starting segment " + this.segments.getSegmentIndex().toString());
    this.changedFields = null;
    this.runOutputCallback();
    this.newSegmentCallback?.();
  }

  // ------------------------------------------------------------------------------------------
  // Subscriptions, history and output

  private periodic() {
    if (this.status === LiveDataSourceStatus.Stopped || !this.log) return;

    // The subscription check walks the shown tabs' fields, so it runs a few times a second, and at once
    // when another tab is shown
    const now = Date.now();
    const liveEdge = this.clock.now(now);
    if (
      this.catalogue !== null &&
      (now - this.lastSubscriptionCheck >= SUBSCRIPTION_PERIOD_MS ||
        window.tabs.getVisibleTabsKey() !== this.lastVisibleTabs)
    ) {
      this.lastSubscriptionCheck = now;
      this.lastVisibleTabs = window.tabs.getVisibleTabsKey();
      // Stream only the shown tabs, visible sidebar fields and background features. A hidden tab's
      // fields unsubscribe, and their history is fetched again when the tab is shown.
      const isKnownPath = (path: string) => this.descriptors.has(path);
      const tabPaths = new Set<string>();
      // Without backend history, hidden tabs keep streaming so they have data when shown.
      window.tabs.getActiveFields(this.historyAvailable !== false).forEach((key) => {
        const path = keyToPath(key, isKnownPath);
        if (path !== null) tabPaths.add(path);
      });
      const activePaths = new Set(tabPaths);
      window.sidebar.getActiveFields().forEach((key) => {
        const path = keyToPath(key, isKnownPath);
        if (path !== null) activePaths.add(path);
      });

      if (this.runStart !== null && liveEdge !== null) {
        if (this.liveCoveredThrough !== null) {
          this.loadedRanges.addAll(this.subscribedPaths, this.liveCoveredThrough, liveEdge, 0);
        }
        this.liveCoveredThrough = liveEdge;
      }

      if (this.runStart !== null) {
        const shown = [...tabPaths].sort();
        if (shown.join("\n") !== this.rangePaths.join("\n")) {
          this.rangePaths = shown;
          this.cancelRangeFetch();
          this.attemptedBatches.clear();
        }
      }

      // Replace the subscription atomically when the set changes
      const paths = Array.from(activePaths).sort();
      if (paths.join("\n") !== this.subscribedPaths.join("\n")) {
        if (paths.length > 0) {
          this.send({
            op: "subscribe",
            subscription_id: SUBSCRIPTION_ID,
            paths: paths,
            max_rate_hz: MAX_RATE_HZ,
            include_latest: true
          });
        } else if (this.subscribedPaths.length > 0) {
          this.send({ op: "unsubscribe", subscription_id: SUBSCRIPTION_ID });
        }
        this.subscribedPaths.forEach((path) => {
          if (!activePaths.has(path)) {
            this.retireHistory(path);
          }
        });
        this.subscribedPaths = paths;
      }

      // Backfill history for fields that just became active in a tab
      for (const path of this.historyRequested.keys()) {
        if (!tabPaths.has(path)) this.retireHistory(path);
      }
      tabPaths.forEach((path) => {
        if (!this.historyRequested.has(path)) {
          const generation = ++this.historyGeneration;
          this.historyRequested.set(path, generation);
          if (this.historyAvailable === false) return;
          this.historyPending.set(path, generation);
          void this.fetchHistory(path, generation).finally(() => {
            if (this.historyPending.get(path) === generation) this.historyPending.delete(path);
          });
        }
      });
    }

    // Discard old data (Preferences -> live discard)
    const discardS = window.preferences?.liveDiscard;
    if (this.runStart !== null) {
      const runEdge = liveEdge ?? this.log.getTimestampRange()[1];
      this.checkVisibleRange(now, runEdge);
      if (now - this.lastDiscard >= 1000) {
        this.lastDiscard = now;
        this.discardRunData(discardS ?? -1, runEdge);
      }
    } else if (
      discardS !== undefined &&
      discardS !== -1 &&
      liveEdge !== null &&
      Date.now() - this.lastDiscard >= 1000
    ) {
      this.lastDiscard = Date.now();
      const minTime = liveEdge - discardS;
      if (minTime > this.log.getTimestampRange()[0]) {
        this.log.clearBeforeTime(minTime, false);
        this.dedup.discardBefore(minTime);
      }
    }

    if (this.shouldRunOutputCallback) {
      this.shouldRunOutputCallback = false;
      this.runOutputCallback();
    }
  }

  private lastDiscard = -Infinity;
  private lastVisibleTabs = "";

  takeChangedFields(): ReadonlySet<string> | null {
    const changed = this.changedFields;
    this.changedFields = new Set();
    if (changed === null) return null;
    const keys = new Set<string>();
    changed.forEach((path) => keys.add(pathToKey(path)));
    return keys;
  }

  private runOutputCallback() {
    if (this.status === LiveDataSourceStatus.Stopped || !this.outputCallback || !this.log) return;
    this.outputCallback(this.log, () => {
      const now = this.clock.now(Date.now());
      return now !== null ? now : this.log!.getTimestampRange()[1];
    });
  }

  private async fetchHistory(path: string, generation: number) {
    if (this.historyAvailable === false) return;
    const segmentIndex = this.segments.getSegmentIndex();
    const runRevision = this.runRevision;
    const runAtRequest = this.currentRun;
    const layout = this.layouts.get(path);
    // A field seen before (its tab was hidden) resumes from its newest sample, so the whole gap fills in
    const resumeNs = this.resumeFrom.get(path);
    const liveEdge = this.currentRun === null ? null : this.clock.now(Date.now());
    const recentStart =
      liveEdge === null ? undefined : sessionSecondsToNs(liveEdge - HISTORY_WINDOW_S, this.timeBase.getEpochNs()!);
    const fromNs =
      resumeNs !== undefined && recentStart !== undefined && resumeNs < recentStart ? recentStart : resumeNs;
    const maxPoints = resumeNs === undefined || fromNs !== resumeNs ? HISTORY_MAX_POINTS : HISTORY_RESUME_MAX_POINTS;
    const url =
      this.baseUrl +
      "/api/v1/history?path=" +
      encodeURIComponent(path) +
      (fromNs === undefined ? "" : "&from_ns=" + fromNs) +
      "&max_points=" +
      maxPoints;
    let response: Response;
    try {
      response = await fetch(url, { signal: this.requests.signal });
    } catch {
      // stop() aborted the request, or the network is down. The path is asked for again later.
      if (this.historyRequested.get(path) === generation) this.historyRequested.delete(path);
      return;
    }
    if (response.status === 501) {
      this.historyAvailable = false;
      this.cancelRangeFetch();
      return;
    }
    if (!response.ok) return;
    if (this.historyAvailable === null) this.historyAvailable = true;
    let body: HistoryResponse;
    try {
      body = await response.json();
    } catch {
      // stop() aborted the request, or the connection dropped while the body was arriving
      if (this.historyRequested.get(path) === generation) this.historyRequested.delete(path);
      return;
    }

    // Drop responses that belong to an earlier segment or a retired stream
    if (this.requests.signal.aborted || !this.log || segmentIndex !== this.segments.getSegmentIndex()) return;
    if (
      runRevision !== this.runRevision &&
      (runAtRequest !== null || this.currentRun === null || this.currentRun.name !== body.current_run?.name)
    )
      return;
    if (layout !== this.layouts.get(path)) return;
    if (this.currentRun !== null && this.historyRequested.get(path) !== generation) return;
    this.updateCurrentRun(body.current_run);
    if (segmentIndex !== this.segments.getSegmentIndex()) return;
    const descriptor = this.descriptors.get(path);
    if (descriptor === undefined) return;
    let first = Infinity;
    let last = -Infinity;
    let wrote = false;
    const loaded = this.loadedRanges.get(path);
    for (const sample of body.samples.sort((a, b) => a.seq - b.seq)) {
      if (!this.segments.acceptHistory(sample.stream_id)) continue;
      const time = this.timeBase.sampleTime(sample);
      if (time === null || time.seconds < (this.runStart ?? 0) || !this.matchesRunStream(sample.stream_id)) continue;
      first = Math.min(first, time.seconds);
      last = Math.max(last, time.seconds);
      const unseen = this.dedup.accept(path, sample.stream_id, sample.seq, time.seconds);
      // A previously seen sample may have been evicted. Its deduplication entry can outlive the data.
      if (
        !unseen &&
        (this.currentRun === null || loaded.some(({ start, end }) => time.seconds >= start && time.seconds <= end))
      ) {
        continue;
      }
      if (writeValue(this.log, descriptor, time.seconds, sample.value)) wrote = true;
    }
    if (this.runStart !== null && last >= first) {
      const start = Math.max(
        this.runStart,
        body.truncated ? first : fromNs === undefined ? last - HISTORY_WINDOW_S : this.timeBase.secondsOf(fromNs)!
      );
      const resolution = body.downsampled ? requestResolution({ start, end: last, maxPoints }) : 0;
      for (const span of this.loadedRanges.getReplaceable(path, start, last, resolution)) {
        this.loadedRanges.add(path, span.start, span.end, resolution);
      }
    }
    if (resumeNs !== undefined && this.historyRequested.get(path) === generation) this.resumeFrom.delete(path);
    if (wrote) {
      this.changedFields?.add(path);
      this.shouldRunOutputCallback = true;
    }
  }

  private checkVisibleRange(now: number, liveEdge: number) {
    const selection = window.selection;
    const visible = selection.getTimelineRange();
    const previous = this.visibleRange;
    this.visibleRange = visible;
    if (selection.getMode() === SelectionMode.Locked) {
      if (this.rangeFetch !== null && !this.rangeFetch.controller.signal.aborted) this.cancelRangeFetch();
      this.viewChangedAt = now;
      this.visibleCursor = null;
      return;
    }
    const width = window.innerWidth;
    const atMaxZoom = selection.getTimelineIsMaxZoom();
    const cursor = atMaxZoom && selection.getMode() === SelectionMode.Static ? selection.getSelectedTime() : null;
    if (!atMaxZoom) this.hasNarrowedView = true;
    if (
      previous === null ||
      visible[0] !== previous[0] ||
      (!atMaxZoom && visible[1] !== previous[1]) ||
      atMaxZoom !== this.visibleAtMaxZoom ||
      cursor !== this.visibleCursor ||
      width !== this.visibleWidth
    ) {
      this.visibleAtMaxZoom = atMaxZoom;
      this.visibleCursor = cursor;
      this.visibleWidth = width;
      this.viewChangedAt = now;
      this.attemptedBatches.clear();
      const request = this.rangeFetch?.request;
      if (
        request !== undefined &&
        (Math.max(visible[0], this.runStart!) < request.start || Math.min(visible[1], liveEdge) > request.end)
      ) {
        this.cancelRangeFetch();
      }
    }
    if (
      this.catalogue === null ||
      this.historyAvailable !== true ||
      !this.batchHistoryAvailable ||
      // The initial viewport follows the entire run. Wait until the user starts exploring it.
      (atMaxZoom && !this.hasNarrowedView && (cursor === null || cursor >= liveEdge - HISTORY_WINDOW_S)) ||
      this.rangeFetch !== null ||
      now - this.viewChangedAt < HISTORY_RANGE_SETTLE_MS ||
      now - this.lastRangeCheck < SUBSCRIPTION_PERIOD_MS
    )
      return;

    this.lastRangeCheck = now;
    for (let start = 0; start < this.rangePaths.length; start += HISTORY_BATCH_MAX_PATHS) {
      if (this.attemptedBatches.has(start)) continue;
      const paths = this.rangePaths.slice(start, start + HISTORY_BATCH_MAX_PATHS);
      if (paths.some((path) => this.historyPending.has(path))) continue;
      const request = planRequest(this.loadedRanges, {
        visible,
        pixelWidth: width,
        paths,
        runStart: this.runStart!,
        liveEdge
      });
      if (request !== null) {
        this.attemptedBatches.add(start);
        void this.fetchVisibleRange(request, start);
        break;
      }
    }
  }

  private cancelRangeFetch() {
    this.rangeFetch?.controller.abort();
  }

  private async fetchVisibleRange(request: RangeRequest, batchStart: number) {
    const controller = new AbortController();
    this.rangeFetch = { request, controller };
    const epoch = this.timeBase.getEpochNs()!;
    const runRevision = this.runRevision;
    request.maxPoints = Math.min(request.maxPoints, HISTORY_RESUME_MAX_POINTS);
    const query = new URLSearchParams({
      paths: request.paths.join(","),
      from_ns: sessionSecondsToNs(request.start, epoch).toString(),
      to_ns: sessionSecondsToNs(request.end, epoch).toString(),
      max_points: request.maxPoints.toString()
    });
    try {
      let body: HistoryBatchResponse;
      try {
        const response = await fetch(this.baseUrl + "/api/v1/history?" + query, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 400 || response.status === 501) {
          this.batchHistoryAvailable = false;
          return;
        }
        if (!response.ok) {
          this.attemptedBatches.delete(batchStart);
          return;
        }
        body = await response.json();
      } catch (error) {
        if (!controller.signal.aborted) {
          reportOnce("MUR", error, "visible range request failed");
          this.attemptedBatches.delete(batchStart);
        }
        return;
      }

      if (controller.signal.aborted || runRevision !== this.runRevision) return;
      if (!Array.isArray(body.results)) {
        this.batchHistoryAvailable = false;
        return;
      }
      this.updateCurrentRun(body.current_run);
      if (runRevision !== this.runRevision) return;
      const storedToNs = parseNs(body.current_run?.stored_to_ns);
      const storedTo = storedToNs === null ? -Infinity : this.timeBase.secondsOf(storedToNs)!;
      for (const result of body.results) {
        if (request.paths.includes(result.path)) this.mergeVisibleHistory(result, request, storedTo);
      }
    } finally {
      this.rangeFetch = null;
    }
  }

  private mergeVisibleHistory(result: HistoryResponse, request: RangeRequest, storedTo: number) {
    const path = result.path;
    const descriptor = this.descriptors.get(path);
    if (!this.log || !descriptor) return;
    const samples: [time: number, value: unknown][] = [];
    let first = Infinity;
    let firstRing = Infinity;
    let lastRing = -Infinity;
    for (const sample of result.samples) {
      if (!this.segments.acceptHistory(sample.stream_id) || !this.matchesRunStream(sample.stream_id)) continue;
      const time = this.timeBase.sampleTime(sample);
      if (time === null || time.seconds < Math.max(0, request.start - ONE_NS) || time.seconds > request.end + ONE_NS) {
        continue;
      }
      samples.push([time.seconds, sample.value]);
      first = Math.min(first, time.seconds);
      if (!sample.stream_id.startsWith("recording:")) {
        firstRing = Math.min(firstRing, time.seconds);
        lastRing = Math.max(lastRing, time.seconds);
      }
    }
    if (result.samples.length > 0 && samples.length === 0) return;
    const start = result.truncated ? Math.max(request.start, first) : request.start;
    const resolution = result.downsampled ? requestResolution(request) : 0;
    // The recording store may still be catching up. Its watermark and the returned ring samples describe
    // separate spans, with a possible hole in between.
    const spans = [
      [start, Math.min(request.end, storedTo)],
      [Math.max(start, firstRing, storedTo), Math.min(request.end, lastRing)]
    ];
    for (const [start, end] of spans) {
      for (const { start: lo, end: hi, ...endpoints } of this.loadedRanges.getReplaceable(
        path,
        start,
        end,
        resolution
      )) {
        const staging = new Log(false);
        for (const [time, value] of samples) {
          if (
            time < lo ||
            time > hi ||
            (time === lo && endpoints.excludeStart) ||
            (time === hi && endpoints.excludeEnd)
          )
            continue;
          writeValue(staging, descriptor, time, value);
        }
        this.log.replaceRange(staging, lo, hi, [pathToKey(path)], endpoints);
        this.loadedRanges.add(path, lo, hi, resolution);
        this.changedFields?.add(path);
        this.shouldRunOutputCallback = true;
      }
    }
  }

  private matchesRunStream(streamId: string): boolean {
    return (
      this.currentRun === null || !streamId.startsWith("recording:") || streamId === "recording:" + this.currentRun.name
    );
  }

  private discardRunData(liveDiscard: number, liveEdge: number) {
    const log = this.log!;
    const plan = planDiscard({
      ranges: this.loadedRanges,
      runStart: this.runStart,
      liveEdge,
      liveDiscard,
      visible: this.visibleRange
    });
    if (plan.clearBefore !== null && log.getTimestampRange()[0] < plan.clearBefore) {
      log.clearBeforeTime(plan.clearBefore, false);
    }
    if (liveDiscard !== -1) this.dedup.discardBefore(Math.max(this.runStart!, liveEdge - liveDiscard));
    if (plan.evict.length === 0) return;
    // Range replay bypasses the live deduplicator, so these older sequence blocks are no longer needed.
    this.dedup.discardBefore(liveEdge - liveDiscard);
    const empty = new Log();
    for (const { start, end, paths, ...endpoints } of plan.evict) {
      log.replaceRange(empty, start, end, paths.map(pathToKey), endpoints);
      for (const path of paths) {
        this.loadedRanges.remove(path, start, end);
        this.changedFields?.add(path);
      }
    }
    this.shouldRunOutputCallback = true;
  }

  private forgetPathHistory(path: string) {
    if (this.runStart === null) return;
    this.loadedRanges.removePath(path);
    this.historyRequested.delete(path);
    this.historyPending.delete(path);
    this.resumeFrom.delete(path);
    this.lastSampleNs.delete(path);
    this.attemptedBatches.clear();
    if (this.rangeFetch?.request.paths.includes(path)) this.cancelRangeFetch();
  }

  private retireHistory(path: string) {
    this.historyRequested.delete(path);
    this.rememberResume(path);
  }

  private rememberResume(path: string) {
    const newest = this.lastSampleNs.get(path);
    if (newest !== undefined && !this.resumeFrom.has(path)) this.resumeFrom.set(path, newest);
  }

  // ------------------------------------------------------------------------------------------
  // LiveStatusProvider

  getStatusProvider(): LiveStatusProvider {
    return this;
  }

  getLiveStatus(): LiveStatusSummary {
    let hasFreshData = false;
    if (this.backend === "connected") {
      for (const [path, { state, lastSeenNs }] of this.availability) {
        if (state === "online" && lastSeenNs !== null && this.descriptors.has(path)) {
          hasFreshData = true;
          break;
        }
      }
    }
    return {
      backend: this.backend,
      backendDetail: this.backendDetail,
      viewedRun: 0,
      runCount: 1,
      hasFreshData
    };
  }

  getTraceCoverage(key: string) {
    if (this.runStart === null) return null;
    const path = keyToPath(key, (candidate) => this.descriptors.has(candidate));
    return path === null ? null : this.loadedRanges.get(path);
  }

  getFieldFreshness(key: string): Freshness | null {
    const path = key.startsWith("/") ? key.slice(1) : key;
    if (!this.descriptors.has(path)) return null;
    if (this.backend !== "connected") return "offline";
    const availability = this.availability.get(path);
    if (!availability || availability.lastSeenNs === null) return "unknown";
    return availability.state;
  }

  getFieldAge(key: string): number | null {
    const path = key.startsWith("/") ? key.slice(1) : key;
    const received = this.receiptTimes.get(path);
    if (received !== undefined) return Math.max(0, (Date.now() - received) / 1000);
    const lastSeen = this.availability.get(path)?.lastSeenNs;
    if (!lastSeen) return null;
    // Subtract whole milliseconds. In float seconds, an age of exactly 60 s can come out just under 60
    const seenMs = Number(BigInt(lastSeen) / 1000000n);
    return Math.max(0, (Date.now() - seenMs) / 1000);
  }

  isFieldUnsynchronised(key: string): boolean {
    const path = key.startsWith("/") ? key.slice(1) : key;
    const time = this.unsynchronised.get(path);
    return time !== undefined && Date.now() - time < UNSYNC_HOLD_MS;
  }
}
