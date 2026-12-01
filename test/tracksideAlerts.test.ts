// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { updateTracksideAlerts } from "../src/hub/TracksideAlerts";
import { SelectionMode } from "../src/shared/Selection";
import { dbcDefinition, tileFaultRows, tileState } from "../src/shared/Trackside";
import Log from "../src/shared/log/Log";

/** Just enough of an element for the mobile fault strip. */
class FakeElement {
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  className = "";
  id = "";
  title = "";
  hidden = false;
  disabled = false;
  private own = "";
  private click_ = () => {};

  constructor(readonly tag = "div") {}

  get textContent(): string {
    return this.own + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.own = value;
    this.children = [];
  }
  append(...children: FakeElement[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: FakeElement[]) {
    this.own = "";
    this.children = children;
  }
  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if ("." + child.className === selector) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  addEventListener(_: string, listener: () => void) {
    this.click_ = listener;
  }
  click() {
    this.click_();
  }
}

test("the mobile fault strip expands to only the faults behind +N, worst first", () => {
  const before = { window: globalThis.window, document: globalThis.document };
  const log = new Log();
  const signals = ["a", "b", "c"];
  signals.forEach((name) => log.putNumber("/" + name, 0, 0));
  let time = 1;
  globalThis.window = {
    log,
    selection: { getCurrentLiveTime: () => time },
    session: {
      getLiveLink: () => null,
      liveStatus: {
        getLiveStatus: () => ({ backend: "connected", hasFreshData: true, viewedRun: 0, runCount: 1 }),
        getFieldFreshness: () => "online"
      }
    }
  } as any;
  globalThis.document = {
    body: { classList: { contains: (name: string) => name === "mobile-layout", toggle: () => {} } },
    createElement: (tag: string) => new FakeElement(tag)
  } as any;
  try {
    const element = new FakeElement();
    const config = [signals.map((name) => ({ key: "/" + name, dbcSignal: "Signal " + name, high: 5 }))];
    const set = (...values: number[]) => {
      signals.forEach((name, i) => log.putNumber("/" + name, time + 0.5, values[i]));
      time++;
      updateTracksideAlerts(element as any, config, (globalThis as any).window.session);
    };
    const summary = () => element.querySelector(".trackside-alerts-summary")!;
    const detail = () => element.querySelector(".trackside-alerts-detail")!;
    const listed = () => detail().children.map((item) => item.children[1].textContent);
    const assertSingle = () => {
      assert.equal(summary().textContent, "CriticalSignal a 10.00, above 5");
      assert.equal(summary().disabled, true);
      assert.deepEqual(summary().attributes, {});
      assert.equal(detail().hidden, true);
      assert.deepEqual(listed(), []);
      summary().click();
      assert.equal(detail().hidden, true);
    };

    set(10, 0, 0);
    assertSingle();

    set(10, 10, 10);
    assert.equal(summary().textContent, "CriticalSignal a 10.00, above 5+2");
    assert.equal(summary().disabled, false);
    assert.equal(summary().attributes["aria-expanded"], "false");
    assert.equal(detail().hidden, true);
    summary().click();
    assert.equal(detail().hidden, false);
    assert.equal(summary().attributes["aria-expanded"], "true");
    assert.deepEqual(listed(), ["Signal b 10.00, above 5", "Signal c 10.00, above 5"]);

    set(10, 0, 0);
    assertSingle();

    set(10, 10, 10);
    assert.equal(summary().disabled, false);
    assert.equal(summary().attributes["aria-expanded"], "false");
    assert.equal(detail().hidden, true);
    assert.deepEqual(listed(), ["Signal b 10.00, above 5", "Signal c 10.00, above 5"]);
  } finally {
    Object.assign(globalThis, before);
  }
});

test("the mobile fault strip lists each fault bit with the tile's full text, and says when the car is silent", () => {
  const before = { window: globalThis.window, document: globalThis.document };
  const log = new Log();
  log.putNumber("/ECU/FaultFlags", 0, 0);
  log.setMetadataString(
    "/ECU/FaultFlags",
    JSON.stringify({
      dbcSignal: "ECU_FaultFlags",
      comment:
        "bit 0: Pump; Coolant pump not running; warning\nbit 3: HV overcurrent; HV overcurrent measured by the TTCS; shutdown"
    })
  );
  let hasFreshData = true;
  globalThis.window = {
    log,
    selection: { getCurrentLiveTime: () => 1, getMode: () => SelectionMode.Locked },
    session: {
      getLiveLink: () => "connected",
      liveStatus: {
        getLiveStatus: () => ({ backend: "connected", hasFreshData, viewedRun: 0, runCount: 1 }),
        getFieldFreshness: () => "online"
      }
    }
  } as any;
  globalThis.document = {
    body: { classList: { contains: (name: string) => name === "mobile-layout", toggle: () => {} } },
    createElement: (tag: string) => new FakeElement(tag)
  } as any;
  try {
    const element = new FakeElement();
    log.putNumber("/ECU/FaultFlags", 0.5, 1 + 8 + 64);
    updateTracksideAlerts(element as any, [], (globalThis as any).window.session);
    const summary = element.querySelector(".trackside-alerts-summary")!;
    const detail = element.querySelector(".trackside-alerts-detail")!;
    assert.equal(summary.textContent, "CriticalHV overcurrent measured by the TTCS+2");
    assert.deepEqual(
      detail.children.map((item) => [item.dataset.severity, item.children[1].textContent]),
      [
        ["critical", "Bit 6 (0x40): no name in the DBC"],
        ["warn", "Coolant pump not running"]
      ]
    );

    // The Trackside tile for the same field grades each fault as the strip does, and alarms for the worst one
    const path = "/ECU/FaultFlags";
    const tile = tileState(
      path,
      1 + 8 + 64,
      log.getChannelProfile(path),
      {},
      dbcDefinition(log.getMetadataString(path), path)
    );
    assert.equal(tile.severity, "critical");
    assert.deepEqual(
      tileFaultRows(tile).map((row) => [row.severity, row.text]),
      [
        ["warn", "Warning: Coolant pump not running"],
        ["critical", "HV overcurrent measured by the TTCS"],
        ["critical", "Bit 6 (0x40): no name in the DBC"]
      ]
    );

    hasFreshData = false;
    updateTracksideAlerts(element as any, [], (globalThis as any).window.session);
    assert.equal(element.textContent, "Base connected, no car data");
  } finally {
    Object.assign(globalThis, before);
  }
});
