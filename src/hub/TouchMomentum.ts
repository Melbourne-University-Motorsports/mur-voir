// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { clampValue } from "../shared/util";

const RELEASE_TIMEOUT_MS = 70;
const DECAY_MS = 110;
const MIN_SPEED = 0.04;

/** Continues the last movement of a touch gesture with a decaying velocity. */
export default class TouchMomentum {
  private frame: number | null = null;
  private samples: { time: number; dx: number; dy: number }[] = [];

  stop() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.samples = [];
  }

  move(dx: number, dy: number) {
    const time = performance.now();
    this.samples = this.samples.filter((sample) => time - sample.time <= 50);
    this.samples.push({ time, dx, dy });
  }

  release(scroll: (dx: number, dy: number) => boolean) {
    const start = performance.now();
    const last = this.samples.at(-1);
    if (
      !last ||
      start - last.time > RELEASE_TIMEOUT_MS ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;

    const interval = last.time - this.samples[0].time + 16;
    let velocityX = clampValue(this.samples.reduce((total, sample) => total + sample.dx, 0) / interval, -2, 2);
    let velocityY = clampValue(this.samples.reduce((total, sample) => total + sample.dy, 0) / interval, -3, 3);
    if (Math.hypot(velocityX, velocityY) < MIN_SPEED) return;

    let previousTime = start;
    const step = (now: number) => {
      const elapsed = Math.max(0, now - previousTime);
      const decay = Math.exp(-elapsed / DECAY_MS);
      const distance = DECAY_MS * (1 - decay);
      this.frame = null;
      if (now - start >= 420 || !scroll(velocityX * distance, velocityY * distance)) {
        this.stop();
        return;
      }
      velocityX *= decay;
      velocityY *= decay;
      if (Math.hypot(velocityX, velocityY) >= MIN_SPEED) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
}
