// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

export default interface TabRenderer {
  dispose?(): void;

  /** Returns the current state. */
  saveState(): unknown;

  /** Restores to the provided state. */
  restoreState(state: unknown): void;

  /** Get the desired window aspect ratio for satellites. */
  getAspectRatio(): number | null;

  /** Called once per frame. A satellite passes the patch it applied when the tab has a satellite encoding. */
  render(command: unknown, patch?: unknown): void;

  // Optional capabilities. The hub and satellites use these instead of checking the tab type.

  /** False lets a satellite window take any shape. Satellites otherwise keep the renderer's aspect ratio. */
  readonly lockAspectRatio?: boolean;

  /** Identifies this renderer to a controller that loads data for the time range it shows (Table). */
  readonly UUID?: string;

  /** The time range shown, for a controller that loads only that range. Needs `UUID`. */
  getTimestampRange?(): [number, number] | null;

  /** Switches the camera mode (2D Field). */
  set2DCamera?(index: number): void;

  /** Takes the phone footer's measurement button and readout (Line Graph). */
  attachMeasurement?(button: HTMLButtonElement, readout: HTMLOutputElement): void;
}

export class NoopRenderer implements TabRenderer {
  saveState(): unknown {
    return null;
  }

  restoreState(): void {}

  getAspectRatio(): number | null {
    return null;
  }

  render(): void {}
}
