// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { FrameClock } from "../../shared/video/FrameClock";
import { FrameStampMessage, stampTransform } from "./frameStamps";

export type CarVideoState = "off" | "connecting" | "no-stream" | "error" | "playing";

/** Frames older than this release video-driven time back to the live edge. */
const STALE_MS = 2000;
/** A connected session with no frames for this long is replaced: the source probably restarted. */
const SILENT_RECONNECT_MS = 10000;
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 10000;
/** Non-trickle WHEP: the offer waits for local candidates, but no longer than this. */
const GATHER_TIMEOUT_MS = 1500;
/** The frame callback counts as current when it fired this recently. Otherwise the shown frame is estimated. */
const FRAME_CALLBACK_FRESH_MS = 250;

/** Frame transforms in a worker: Safari, Firefox and newer Chromium. */
const hasScriptTransform = () => typeof (globalThis as any).RTCRtpScriptTransform === "function";
/** Frame transforms on the page: Chromium and Electron. */
const hasEncodedStreams = () =>
  typeof RTCRtpReceiver !== "undefined" && "createEncodedStreams" in (RTCRtpReceiver.prototype as any);

let latestLatencyText: string | null = null;
let latestLatencyAt = 0;

/** "video 1.02 s behind" while a car video plays, for the window title. Null when no video is current. */
export function carVideoLatencyText(): string | null {
  return performance.now() - latestLatencyAt < STALE_MS ? latestLatencyText : null;
}

/**
 * One viewer of the car camera over WHEP (mediamtx). It plays into a `<video>`, reconnects with backoff when
 * the stream is missing or ICE fails, and knows the capture time of the frame on screen from the timestamp
 * SEI in every frame.
 */
export class CarVideoStream {
  private url: string | null = null;
  private video: HTMLVideoElement | null = null;
  private frameCallback: number | null = null;
  private state: CarVideoState = "off";
  private pc: RTCPeerConnection | null = null;
  private worker: Worker | null = null;
  private sessionUrl: string | null = null;
  /** Bumped for each connection attempt, so callbacks from an old one are ignored. */
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = BACKOFF_MIN_MS;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  private clock = new FrameClock();
  private streamId: number | null = null;
  private lastArrivalMs = -Infinity;
  private connectedAtMs = 0;
  private shown: { rtp: number; atMs: number } | null = null;
  /** How far the frame on screen trails the newest received frame, in ns, measured while the frame callback runs. */
  private displayLagNs: number | null = null;
  /** The jitter buffer's average delay in ns, from receiver stats, used before the lag is measured. */
  private jitterDelayNs: number | null = null;
  private jitterTotals: { delay: number; count: number } | null = null;
  private lastLogMs = 0;

  constructor(private readonly onStateChange: (state: CarVideoState, detail: string) => void) {}

  getState(): CarVideoState {
    return this.state;
  }

  /** Whether a session is open or being opened. */
  isOpen(): boolean {
    return this.url !== null;
  }

  /** Plays a WHEP stream in the supplied element and reconnects until `close`. */
  open(url: string, video: HTMLVideoElement) {
    if (this.url === url && this.video === video) return;
    this.close();
    this.url = url;
    this.video = video;
    this.backoffMs = BACKOFF_MIN_MS;
    this.connect();
    this.watchdog = setInterval(() => this.checkHealth(), 1000);
  }

  /** Ends the session (WHEP DELETE) and stops reconnecting. */
  close() {
    this.url = null;
    if (this.watchdog !== null) clearInterval(this.watchdog);
    this.watchdog = null;
    this.teardown();
    this.video = null;
    this.setState("off", "");
  }

  /**
   * The capture time of the frame on screen, Unix ns on the car's clock, or null without a current frame
   * (none received for 2 s, or none stamped).
   */
  shownCaptureNs(): bigint | null {
    if (this.state !== "playing" || performance.now() - this.lastArrivalMs > STALE_MS) return null;
    const now = performance.now();
    if (this.shown !== null && now - this.shown.atMs < FRAME_CALLBACK_FRESH_MS) {
      const shown = this.clock.captureTimeOf(this.shown.rtp);
      if (shown !== null) return shown;
    }
    // The video isn't drawn (a hidden tab) or the browser gives no RTP timestamp: estimate from the newest frame
    const newest = this.clock.newest();
    if (newest === null) return null;
    const lagNs = this.displayLagNs ?? this.jitterDelayNs ?? 0;
    return newest.captureNs - BigInt(Math.round(lagNs));
  }

  private setState(state: CarVideoState, detail: string) {
    if (state === this.state) return;
    this.state = state;
    this.onStateChange(state, detail);
  }

  private teardown() {
    this.attempt++;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.sessionUrl !== null) {
      // keepalive lets the DELETE finish when the window is closing
      fetch(this.sessionUrl, { method: "DELETE", keepalive: true }).catch(() => {});
      this.sessionUrl = null;
    }
    this.pc?.close();
    this.pc = null;
    this.worker?.terminate();
    this.worker = null;
    if (this.video !== null) {
      if (this.frameCallback !== null) this.video.cancelVideoFrameCallback(this.frameCallback);
      this.video.srcObject = null;
    }
    this.frameCallback = null;
    this.clock.clear();
    this.streamId = null;
    this.shown = null;
    this.jitterTotals = null;
    this.lastArrivalMs = -Infinity;
  }

  private retry(state: CarVideoState, detail: string) {
    const url = this.url;
    this.teardown();
    if (url === null) return;
    this.setState(state, detail);
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.url === url) this.connect();
    }, delay);
  }

  private async connect() {
    const { url, video } = this;
    if (url === null || video === null) return;
    const attempt = ++this.attempt;
    const current = () => attempt === this.attempt;
    this.watchFrames(video, current);
    if (this.state !== "no-stream" && this.state !== "error") this.setState("connecting", "");

    // Chromium's insertable streams need the flag before any receiver exists
    const config: RTCConfiguration & { encodedInsertableStreams?: boolean } = {};
    if (!hasScriptTransform() && hasEncodedStreams()) config.encodedInsertableStreams = true;
    const pc = new RTCPeerConnection(config);
    this.pc = pc;
    const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
    this.attachStampReader(transceiver.receiver);

    pc.ontrack = (event) => {
      if (!current()) return;
      video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      video.play().catch(() => {
        // Autoplay of a muted video is allowed; a rejection here means a newer source replaced this one
      });
    };
    pc.onconnectionstatechange = () => {
      if (!current()) return;
      if (pc.connectionState === "connected") this.connectedAtMs = performance.now();
      if (pc.connectionState === "failed") this.retry("error", "ICE failed. Is this computer on the tailnet?");
    };

    try {
      await pc.setLocalDescription(await pc.createOffer());
      await gatheringComplete(pc);
      if (!current()) return;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/sdp" },
        body: pc.localDescription!.sdp
      });
      if (!current()) {
        if (response.ok) deleteSession(url, response);
        return;
      }
      if (response.status === 404) return this.retry("no-stream", "No car video. Is the car camera on?");
      if (!response.ok) {
        const text = (await response.text().catch(() => "")).trim();
        if (current()) this.retry("error", `Video server: ${response.status} ${text}`.trim());
        return;
      }
      const location = response.headers.get("Location");
      if (location !== null) this.sessionUrl = new URL(location, url).href;
      const answer = await response.text();
      if (!current()) return;
      await pc.setRemoteDescription({ type: "answer", sdp: answer });
      if (!current()) return;
      this.connectedAtMs = performance.now();
      this.setState("playing", "");
    } catch (error) {
      if (!current()) return;
      this.retry("error", `Video server unreachable (${url})`);
      console.warn("Car video connection failed", error);
    }
  }

  /** Reads each received frame's capture stamp in a frame transform. */
  private attachStampReader(receiver: RTCRtpReceiver) {
    const attempt = this.attempt;
    const onMessage = (message: FrameStampMessage) => {
      if (attempt === this.attempt) this.onFrame(message);
    };
    try {
      if (hasScriptTransform()) {
        const worker = new Worker("../bundles/frameStampWorker.js", { type: "module" });
        worker.onmessage = (event: MessageEvent<FrameStampMessage>) => onMessage(event.data);
        this.worker = worker;
        (receiver as any).transform = new (window as any).RTCRtpScriptTransform(worker, {});
      } else if (hasEncodedStreams()) {
        const { readable, writable } = (receiver as any).createEncodedStreams();
        readable
          .pipeThrough(stampTransform(onMessage))
          .pipeTo(writable)
          .catch(() => {});
      } else {
        console.warn("This browser can't read video frame timestamps. The video won't drive the dashboard's time.");
      }
    } catch (error) {
      console.warn("Video frame timestamps unavailable", error);
    }
  }

  private onFrame({ rtp, stamp }: FrameStampMessage) {
    this.lastArrivalMs = performance.now();
    this.backoffMs = BACKOFF_MIN_MS;
    if (stamp === null) return;
    if (stamp.streamId !== this.streamId) {
      this.streamId = stamp.streamId;
      this.clock.clear();
      this.displayLagNs = null;
    }
    this.clock.record(rtp, stamp.captureTimeNs);
  }

  /** Follows the frame on screen with requestVideoFrameCallback, where the browser has it. */
  private watchFrames(video: HTMLVideoElement, current: () => boolean) {
    if (!("requestVideoFrameCallback" in video)) return;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata & { rtpTimestamp?: number }) => {
      if (!current()) return;
      this.frameCallback = null;
      if (!video.isConnected) return;
      if (meta.rtpTimestamp !== undefined) {
        this.shown = { rtp: meta.rtpTimestamp, atMs: performance.now() };
        const shown = this.clock.captureTimeOf(meta.rtpTimestamp);
        const newest = this.clock.newest();
        if (shown !== null && newest !== null) {
          const lag = Number(newest.captureNs - shown);
          this.displayLagNs = this.displayLagNs === null ? lag : this.displayLagNs * 0.9 + lag * 0.1;
        }
      }
      this.frameCallback = video.requestVideoFrameCallback(onFrame);
    };
    this.frameCallback = video.requestVideoFrameCallback(onFrame);
  }

  private checkHealth() {
    if (this.url === null || this.state !== "playing") return;
    const now = performance.now();
    const lastSign = Math.max(this.lastArrivalMs, this.connectedAtMs);
    if (now - lastSign > SILENT_RECONNECT_MS) {
      if (this.pc?.connectionState === "connected") this.retry("no-stream", "The car video stopped");
      else this.retry("error", "No video connection. Is this computer on the tailnet?");
      return;
    }
    this.updateJitterDelay();
    const shown = this.shownCaptureNs();
    if (shown !== null) {
      const lagS = (Date.now() - Number(shown / 1000000n)) / 1000;
      latestLatencyText = `video ${lagS.toFixed(2)} s behind`;
      latestLatencyAt = now;
      if (now - this.lastLogMs > 5000) {
        this.lastLogMs = now;
        console.info(
          `Car video: frame on screen captured ${new Date(Number(shown / 1000000n)).toISOString()}, ` +
            `${lagS.toFixed(3)} s before now`
        );
      }
    }
  }

  private updateJitterDelay() {
    const pc = this.pc;
    if (pc === null) return;
    pc.getStats()
      .then((report) => {
        if (this.pc !== pc) return;
        report.forEach((stats: any) => {
          if (stats.type !== "inbound-rtp" || stats.kind !== "video") return;
          const delay = stats.jitterBufferDelay as number | undefined;
          const count = stats.jitterBufferEmittedCount as number | undefined;
          if (delay === undefined || count === undefined) return;
          const last = this.jitterTotals;
          this.jitterTotals = { delay, count };
          if (last !== null && count > last.count) {
            this.jitterDelayNs = ((delay - last.delay) / (count - last.count)) * 1e9;
          }
        });
      })
      .catch(() => {});
  }
}

/** Resolves once ICE gathering finishes or the timeout passes. Tailnet host candidates gather quickly. */
function gatheringComplete(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    const timer = setTimeout(done, GATHER_TIMEOUT_MS);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

/** Ends a session that was answered after its attempt was abandoned. */
function deleteSession(url: string, response: Response) {
  const location = response.headers.get("Location");
  if (location !== null) fetch(new URL(location, url).href, { method: "DELETE", keepalive: true }).catch(() => {});
}
