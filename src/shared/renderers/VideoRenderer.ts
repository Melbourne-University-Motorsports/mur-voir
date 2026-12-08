// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { inlineStatus } from "../RenderGuard";
import TabRenderer from "./TabRenderer";

export type VideoRendererCommand = { message: string };

/** Shows the car camera. The hub's Video controller plays the stream into this renderer's `<video>`. */
export default class VideoRenderer implements TabRenderer {
  private ROOT: HTMLElement;
  readonly VIDEO: HTMLVideoElement;

  constructor(root: HTMLElement) {
    this.ROOT = root;
    this.VIDEO = root.getElementsByTagName("video")[0] as HTMLVideoElement;
  }

  getAspectRatio(): number | null {
    const width = this.VIDEO.videoWidth;
    const height = this.VIDEO.videoHeight;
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
