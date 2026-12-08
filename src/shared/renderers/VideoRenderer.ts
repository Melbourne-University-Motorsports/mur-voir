// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { inlineStatus } from "../RenderGuard";
import TabRenderer from "./TabRenderer";

export type VideoRendererCommand = { message: string };

/** Shows the car camera in the hub and renders status text in both windows. */
export default class VideoRenderer implements TabRenderer {
  private ROOT: HTMLElement;
  readonly container: HTMLElement;
  private video: HTMLVideoElement | null = null;

  constructor(root: HTMLElement) {
    this.ROOT = root;
    this.container = root.getElementsByClassName("video-container")[0] as HTMLElement;
  }

  attachVideo(): HTMLVideoElement {
    if (this.video === null) {
      const video = document.createElement("video");
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      this.container.appendChild(video);
      this.video = video;
    }
    return this.video;
  }

  detachVideo(): void {
    if (this.video === null) return;
    this.video.srcObject = null;
    this.video.remove();
    this.video = null;
  }

  getAspectRatio(): number | null {
    if (this.video === null) return null;
    const { videoWidth: width, videoHeight: height } = this.video;
    return width > 0 && height > 0 ? width / height : null;
  }

  render(command: unknown): void {
    const message = (command as VideoRendererCommand | null)?.message;
    inlineStatus(this.ROOT, typeof message === "string" ? message : "");
  }

  saveState(): unknown {
    return null;
  }

  restoreState(state: unknown): void {}
}
