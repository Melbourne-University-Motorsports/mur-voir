// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// The title bar's live status control. It takes the place of stock's jump-to-live button: pressed while
// following the live edge, "Go live" in history, and plain text while connecting or offline.

import { connectionState, formatDuration } from "../shared/ConnectionStatus";
import { setHidden, setText } from "../shared/domWrite";
import { SelectionMode } from "../shared/Selection";
import type Session from "./Session";

export default class LiveControl {
  private CONTAINER = document.getElementsByClassName("live-control")[0] as HTMLElement;
  private BUTTON = document.getElementsByClassName("live-button")[0] as HTMLButtonElement;
  private LABEL = document.getElementsByClassName("live-label")[0] as HTMLElement;
  private NOTE = document.getElementsByClassName("live-note")[0] as HTMLElement;
  private CURSOR = document.getElementsByClassName("live-cursor")[0] as HTMLElement;

  constructor(private session: Session) {
    this.BUTTON.addEventListener("click", () => {
      if (window.selection.getMode() === SelectionMode.Locked) {
        window.selection.unlock();
      } else {
        window.selection.lock();
      }
      this.update();
    });
  }

  /** Redraws the control. The hub calls this a few times a second. */
  update() {
    const keys = window.log.getFieldKeys();
    const liveStatus = this.session.liveStatus;
    const summary = liveStatus?.getLiveStatus();
    const locked = window.selection.getMode() === SelectionMode.Locked;
    const state = connectionState(
      this.session.getLiveLink(),
      keys.length > 0,
      locked,
      // Sources without freshness reporting are live while connected
      summary?.hasFreshData ?? true
    );
    setHidden(this.CONTAINER, state === null);
    if (state === null) return;
    if (this.CONTAINER.dataset.state !== state) this.CONTAINER.dataset.state = state;

    const note = state === "offline" ? "✕ OFFLINE" : state === "connecting" ? "Connecting…" : null;
    setHidden(this.BUTTON, note !== null);
    setHidden(this.NOTE, note === null);
    const source = [this.session.address, summary?.backendDetail].filter((line) => line).join("\n");
    if (note !== null) {
      setText(this.NOTE, note);
      this.setTitle(this.NOTE, source);
    } else {
      let label = "LIVE";
      if (state === "replay") {
        label = "Go live";
      } else if (state === "stale") {
        const age = this.getNewestAge(keys);
        if (age !== null) label += " · " + formatDuration(age);
      }
      setText(this.LABEL, label);
      this.BUTTON.setAttribute("aria-pressed", locked ? "true" : "false");
      this.setTitle(this.BUTTON, (locked ? "Unlock playback" : "Lock playback to real-time") + "\n" + source);
    }

    const cursor = state === "replay" ? window.selection.getSelectedTime() : null;
    setHidden(this.CURSOR, cursor === null);
    // Shifted like the graphs' own cursor labels
    if (cursor !== null) setText(this.CURSOR, (cursor + window.log.getTimestampDisplayOffset()).toFixed(1) + "s");
  }

  private setTitle(element: HTMLElement, title: string) {
    if (element.title !== title) element.title = title;
  }

  /** Age of the newest sample of any field, or null before the first one. */
  private getNewestAge(keys: string[]): number | null {
    let newest: number | null = null;
    for (const key of keys) {
      const age = this.session.liveStatus?.getFieldAge(key) ?? null;
      if (age !== null && (newest === null || age < newest)) newest = age;
    }
    return newest;
  }
}
