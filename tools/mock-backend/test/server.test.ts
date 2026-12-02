// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Integration tests over real HTTP + WebSocket (Node's built-in WebSocket client).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CoreServerOp } from "../../../src/shared/mur/contract.ts";
import { startServer } from "../src/server.ts";
import { P, START_NS } from "./helpers.ts";

class Client {
  ws: WebSocket;
  msgs: CoreServerOp[] = [];
  private waiters: (() => void)[] = [];
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.onmessage = (ev) => {
      this.msgs.push(JSON.parse(String(ev.data)));
      this.waiters.splice(0).forEach((w) => w());
    };
  }
  open(): Promise<void> {
    return new Promise((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = (e) => rej(e);
    });
  }
  send(op: object) {
    this.ws.send(JSON.stringify(op));
  }
  async until(pred: (m: CoreServerOp[]) => boolean, timeoutMs = 3000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (!pred(this.msgs)) {
      if (Date.now() > end) throw new Error("timeout");
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
  }
  close(): Promise<void> {
    return new Promise((res) => {
      this.ws.onclose = () => res();
      this.ws.close();
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("HTTP catalogue + history; reconnect yields a fresh snapshot and no data until re-subscribe", async () => {
  const h = await startServer({ port: 0, host: "127.0.0.1", startTimeNs: START_NS });
  try {
    const base = `http://127.0.0.1:${h.port}`;
    const cat = await (await fetch(`${base}/api/v1/catalogue`)).json();
    assert.equal(cat.api_version, 1);
    assert.equal("current_run" in cat, false);
    assert.equal(cat.signals.length, h.backend.catalogue.size);

    await sleep(300);
    const hist = await fetch(`${base}/api/v1/history?path=${encodeURIComponent(`${P}/driver/throttle`)}&max_points=10`);
    assert.equal(hist.status, 200);
    const hb = await hist.json();
    assert.ok(hb.samples.length > 0 && hb.samples.length <= 10);
    assert.equal(typeof hb.samples[0].t_ns, "string");
    assert.equal("current_run" in hb, false);
    assert.equal((await fetch(`${base}/api/v1/history?paths=${P}/driver/throttle`)).status, 400);
    assert.equal((await fetch(`${base}/api/v1/history?path=nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/v1/history?path=${P}/driver/throttle&from_ns=1.5`)).status, 400);

    const url = `ws://127.0.0.1:${h.port}/api/v1/live`;
    const c1 = new Client(url);
    await c1.open();
    c1.send({ op: "hello", api_version: 1 });
    c1.send({ op: "subscribe", subscription_id: "g", paths: [`${P}/driver/throttle`], max_rate_hz: 20 });
    await c1.until((m) => m.some((o) => o.op === "samples"));
    await c1.close();

    const c2 = new Client(url);
    await c2.open();
    c2.send({ op: "hello", api_version: 1 });
    await c2.until((m) => m.filter((o) => o.op === "availability").length >= cat.signals.length);
    await sleep(200);
    assert.equal(c2.msgs[0].op, "catalogue_snapshot");
    assert.equal((c2.msgs[0] as any).catalogue_epoch, cat.catalogue_epoch);
    assert.ok(c2.msgs.slice(1, 1 + cat.signals.length).every((o) => o.op === "availability"));
    assert.equal(c2.msgs.filter((o) => o.op === "samples").length, 0, "subscriptions are not durable across sockets");
    c2.send({ op: "subscribe", subscription_id: "g", paths: [`${P}/driver/throttle`] });
    await c2.until((m) => m.some((o) => o.op === "samples"));
    await c2.close();
  } finally {
    await h.close();
  }
});

test("--no-history -> 501 not_implemented", async () => {
  const h = await startServer({ port: 0, host: "127.0.0.1", history: false });
  try {
    const r = await fetch(`http://127.0.0.1:${h.port}/api/v1/history?path=${P}/driver/throttle`);
    assert.equal(r.status, 501);
    assert.equal((await r.json()).error, "not_implemented");
  } finally {
    await h.close();
  }
});

test("aged history batches span the recording and live join at full or reduced rate", async () => {
  const h = await startServer({ port: 0, host: "127.0.0.1", runAge: 2, startTimeNs: START_NS });
  h.backend.stop();
  h.backend.advance(10);
  try {
    const base = `http://127.0.0.1:${h.port}/api/v1`;
    const paths = [`${P}/powertrain/inverter/motor_speed`, `${P}/driver/throttle`];
    const unknown = `${P}/missing`;
    const cat = await (await fetch(`${base}/catalogue`)).json();
    const run = cat.current_run;
    assert.match(run.name, /^\d{4}-\d\d-\d\d_[a-z]{3}_\d\d-\d\d-\d\d$/);
    assert.equal(run.start_ns, String(START_NS - 2_000_000_000n));
    assert.equal(run.stored_to_ns, String(START_NS - 10_000_000n));
    const search = new URLSearchParams({
      paths: [paths[0], unknown, paths[1]].join(","),
      from_ns: run.start_ns,
      to_ns: String(START_NS + 80_000_000n)
    });
    const query = async (limit: number) => {
      search.set("max_points", String(limit));
      const response = await fetch(`${base}/history?${search}`);
      assert.equal(response.status, 200);
      return response.json();
    };
    const full = await query(200);
    assert.deepEqual(full.current_run, run);
    assert.deepEqual(full.unknown_paths, [unknown]);
    assert.deepEqual(
      full.results.map((result: { path: string }) => result.path),
      paths
    );
    for (const result of full.results) {
      assert.equal(result.downsampled, false);
      assert.equal(result.truncated, false);
      assert.equal(result.samples.length, 105);
      for (const [i, sample] of result.samples.entries()) {
        assert.equal(sample.t_ns, String(BigInt(run.start_ns) + BigInt(i) * 20_000_000n));
        if (i < 100) {
          assert.equal(sample.stream_id, `recording:${run.name}`);
          assert.equal(sample.seq, i);
          assert.equal(sample.time_quality, "synchronised");
          assert.equal("ingress_link" in sample, false);
        } else {
          assert.equal(sample.stream_id, result.stream_id);
          assert.equal(sample.ingress_link, "cellular");
        }
      }
    }
    const reduced = await query(12);
    for (const [i, result] of reduced.results.entries()) {
      assert.equal(result.downsampled, true);
      assert.equal(result.truncated, false);
      assert.ok(result.samples.length <= 12);
      assert.deepEqual(result.samples.at(-1), full.results[i].samples.at(-1));
    }
    assert.equal((await fetch(`${base}/history?${search}&path=${paths[0]}`)).status, 400);
    assert.equal((await fetch(`${base}/history?${search}&stream_id=stream`)).status, 400);
    assert.equal((await fetch(`${base}/history?paths=${paths[0]},${paths[0]}`)).status, 400);
    assert.equal((await fetch(`${base}/history?path=${unknown}`)).status, 404);
  } finally {
    await h.close();
  }
});
