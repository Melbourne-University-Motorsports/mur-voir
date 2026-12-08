// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import VideoRenderer, { VideoRendererCommand } from "../../shared/renderers/VideoRenderer";
import { createUUID } from "../../shared/util";
import { carWhepUrl } from "../../shared/video/whepUrl";
import { CarVideoState, CarVideoStream } from "../video/CarVideoStream";
import TabController from "./TabController";

/** A hidden Video tab closes its session after this long. Each viewer costs about 2.25 GB of egress an hour. */
const HIDDEN_CLOSE_MS = 30000;

/**
 * The car camera's livestream. The source button opens a WHEP session to mediamtx next to the MUR Telemetry
 * backend. While locked (the default), the capture time of the frame on screen becomes the dashboard's live
 * edge, so every tab shows data from the moment the video shows. Play, step, skip and the video timeline
 * don't apply to a live stream and stay disabled.
 */
export default class VideoController implements TabController {
  private events = new AbortController();
  UUID = createUUID();

  private SOURCE_BUTTON: HTMLButtonElement;
  private LOCK_BUTTON: HTMLButtonElement;
  private UNLOCK_BUTTON: HTMLButtonElement;
  private DISABLED_CONTROLS: (HTMLButtonElement | HTMLInputElement)[];

  private stream: CarVideoStream;
  private statusDetail = "";
  /** The user asked to watch. A hidden tab closes the session but keeps this, and reopens when shown. */
  private watching = false;
  private hiddenSinceMs: number | null = null;
  private locked = true;
  private visibilityTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    root: HTMLElement,
    private readonly renderer: VideoRenderer
  ) {
    const sourceSection = root.getElementsByClassName("video-source")[0] as HTMLElement;
    const timelineSection = root.getElementsByClassName("video-timeline-section")[0] as HTMLElement;
    const timelineControlsSection = root.getElementsByClassName("video-timeline-controls")[0] as HTMLElement;

    this.SOURCE_BUTTON = sourceSection.children[0] as HTMLButtonElement;
    this.LOCK_BUTTON = timelineSection.children[0] as HTMLButtonElement;
    this.UNLOCK_BUTTON = timelineSection.children[1] as HTMLButtonElement;
    this.DISABLED_CONTROLS = [
      ...(Array.from(timelineControlsSection.children) as HTMLButtonElement[]),
      timelineSection.lastElementChild?.children[0] as HTMLInputElement
    ];

    this.stream = new CarVideoStream((state, detail) => this.onStreamState(state, detail));

    this.SOURCE_BUTTON.addEventListener("click", () => {
      if (this.watching) this.stopWatching();
      else this.startWatching();
    });
    this.LOCK_BUTTON.addEventListener("click", () => this.toggleLock());
    this.UNLOCK_BUTTON.addEventListener("click", () => this.toggleLock());
    window.addEventListener(
      "keydown",
      (event) => {
        if (
          root.hidden ||
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement ||
          (event.target instanceof HTMLElement && event.target.isContentEditable) ||
          (window.platform === "darwin" ? event.metaKey : event.ctrlKey)
        )
          return;
        if (event.code === "ArrowUp" || event.code === "ArrowDown") this.toggleLock();
      },
      { signal: this.events.signal }
    );
    // Closing the window ends the session now instead of when mediamtx's ICE times out
    window.addEventListener("pagehide", () => this.closeStream(), { signal: this.events.signal });
    this.updateLock();
    this.updateButtons();
  }

  dispose() {
    this.events.abort();
    if (this.visibilityTimer !== null) clearInterval(this.visibilityTimer);
    this.visibilityTimer = null;
    window.selection.setVideoTime(this.UUID, null);
    this.closeStream();
  }

  private startWatching() {
    const url = carWhepUrl(window.getMurAddress());
    if (url === null) {
      this.statusDetail = "No video address for this MUR Telemetry connection";
      this.updateButtons();
      return;
    }
    this.watching = true;
    this.visibilityTimer ??= setInterval(() => this.checkVisibility(), 1000);
    this.hiddenSinceMs = null;
    this.stream.open(url, this.renderer.attachVideo());
    this.updateButtons();
  }

  private stopWatching() {
    this.watching = false;
    if (this.visibilityTimer !== null) clearInterval(this.visibilityTimer);
    this.visibilityTimer = null;
    this.closeStream();
    this.updateButtons();
  }

  private closeStream() {
    this.stream.close();
    this.renderer.detachVideo();
  }

  /** Closes the session while the tab stays hidden, and reopens it when the tab shows again. */
  private checkVisibility() {
    if (!this.watching) return;
    const visible = !document.hidden && this.renderer.container.checkVisibility();
    if (visible) {
      this.hiddenSinceMs = null;
      if (!this.stream.isOpen()) this.startWatching();
    } else {
      this.hiddenSinceMs ??= performance.now();
      if (this.stream.isOpen() && performance.now() - this.hiddenSinceMs > HIDDEN_CLOSE_MS) this.closeStream();
    }
  }

  private onStreamState(state: CarVideoState, detail: string) {
    this.statusDetail = detail;
    if (state === "error" || state === "no-stream") console.warn("Car video:", detail);
    this.updateButtons();
  }

  private toggleLock() {
    this.locked = !this.locked;
    this.updateLock();
    this.updateButtons();
  }

  /** While locked, the frame on screen sets the live edge. */
  private updateLock() {
    window.selection.setVideoTime(this.UUID, this.locked ? () => this.shownFrameTime() : null);
  }

  /** The log time of the frame on screen, or null when no current frame (the live edge then applies). */
  private shownFrameTime(): number | null {
    const captureNs = this.stream.shownCaptureNs();
    if (captureNs === null) return null;
    return window.session.liveStatus?.secondsOfUnixNs?.(captureNs) ?? null;
  }

  private updateButtons() {
    this.SOURCE_BUTTON.title = this.watching ? "Stop watching the car camera" : "Watch the car camera";
    this.LOCK_BUTTON.hidden = this.locked;
    this.UNLOCK_BUTTON.hidden = !this.locked;
    this.LOCK_BUTTON.title = "Sync the dashboard's time to the video";
    this.UNLOCK_BUTTON.title = "Stop syncing the dashboard's time to the video";
    this.DISABLED_CONTROLS.forEach((control) => (control.disabled = true));
  }

  getCommand(): VideoRendererCommand {
    let message = "";
    if (!this.watching) {
      message = "Select the video button to watch the car camera.";
    } else {
      switch (this.stream.getState()) {
        case "connecting":
          message = "Connecting to the car camera…";
          break;
        case "no-stream":
        case "error":
          message = this.statusDetail + " Retrying…";
          break;
      }
    }
    if (!this.watching && this.statusDetail) message = this.statusDetail;
    return { message };
  }

  saveState(): unknown {
    return { locked: this.locked };
  }

  restoreState(state: unknown): void {
    if (typeof state === "object" && state !== null && typeof (state as any).locked === "boolean") {
      this.locked = (state as any).locked;
      this.updateLock();
      this.updateButtons();
    }
  }

  refresh(): void {}

  getActiveFields(): string[] {
    return [];
  }

  showTimeline(): boolean {
    return true;
  }
}
