// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import Timeline from "../src/hub/Timeline";

test("the timeline shows one marker per scrub position, keeping hover, laps and pinch", () => {
  let hovered: number | null = null;
  let selected: number | null = null;
  let scrolls = 0;
  // Marker lines and lap bands still on the bitmap. reset() leaves them, as a phone appeared to.
  let marks: number[] = [];
  let bands = 0;
  let path: number[] = [];
  const context = new Proxy(
    {
      reset() {},
      clearRect() {
        marks = [];
        bands = 0;
      },
      beginPath: () => (path = []),
      moveTo: (x: number) => path.push(x),
      lineTo() {},
      stroke(this: { lineWidth: number }) {
        if (this.lineWidth === 1) marks.push(path[0]);
      },
      fillRect: () => bands++,
      measureText: () => ({ width: 40 })
    } as any,
    { get: (target, key) => (key in target ? target[key] : () => {}) }
  );
  const window = Object.assign(new EventTarget(), {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: true }),
    log: { getTimestampDisplayOffset: () => 0 },
    selection: {
      getTimelineRange: () => [0, 100],
      getHoveredTime: () => hovered,
      setHoveredTime: (time: number | null) => (hovered = time),
      getSelectedTime: () => selected,
      setSelectedTime: (time: number) => (selected = time),
      getGrabZoomRange: () => null,
      getMode: () => 0,
      getCurrentLiveTime: () => null,
      applyTimelineScroll: () => scrolls++
    }
  });
  Object.assign(globalThis, { window, requestAnimationFrame: () => 0 });
  const canvas = { width: 300, height: 40, getContext: () => context };
  const overlay = Object.assign(new EventTarget(), {
    clientWidth: 300,
    clientHeight: 40,
    children: [{ style: {} }],
    getBoundingClientRect: () => ({ x: 0, width: 300 })
  });
  const container = {
    hidden: false,
    clientWidth: 300,
    clientHeight: 40,
    getElementsByClassName: (name: string) => [name === "timeline-canvas" ? canvas : overlay]
  };
  const timeline = new Timeline(container as unknown as HTMLElement);
  timeline.setBandSupplier(() => [{ start: 10, end: 60, color: "#000", darkColor: "#000" }]);
  const draw = () => timeline.periodic();
  const fire = (type: string, ...xs: number[]) =>
    overlay.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        clientX: xs[0],
        touches: xs.map((clientX) => ({ clientX }))
      })
    );

  // Desktop hover
  fire("mousemove", 90);
  draw();
  assert.deepEqual(marks, [90]);

  // A touch scrub replaces the hover marker, and each position replaces the last
  for (const [type, x] of [
    ["touchstart", 240],
    ["touchmove", 180],
    ["touchmove", 120]
  ] as const) {
    fire(type, x);
    draw();
    assert.deepEqual(marks, [x]);
    assert.equal(bands, 1);
  }
  for (const end of ["touchend", "touchcancel"]) {
    fire(end);
    draw();
    assert.deepEqual(marks, [120]);
    assert.equal(hovered, null);
  }

  // Pinch zooms without moving the scrub position
  fire("touchstart", 100, 200);
  fire("touchmove", 80, 220);
  draw();
  assert.equal(scrolls, 1);
  assert.equal(selected, 40);
});
