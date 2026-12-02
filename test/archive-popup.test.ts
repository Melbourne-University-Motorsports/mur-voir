// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ArchivePopup, ArchivePopupPlatform } from "../src/main/common/archivePopup";
import { ArchiveClient, ArchiveRun } from "../src/shared/mur/archive";

const run = (name: string) => ({ name }) as ArchiveRun;

test("a run list that arrives after its popup closed does not reach the next popup", async () => {
  const sent: { name: string; data: unknown }[] = [];
  const replies: ((value: { runs: ArchiveRun[]; next: null }) => void)[] = [];
  const client = {
    listRuns: () => new Promise((resolve) => replies.push(resolve as (typeof replies)[number]))
  } as unknown as ArchiveClient;
  const popup = new ArchivePopup({
    send: ((name: string, data?: unknown) => void sent.push({ name, data })) as ArchivePopupPlatform["send"],
    client: () => client,
    close: () => {}
  } as unknown as ArchivePopupPlatform);

  // The first popup asks for the list and closes before it arrives; the next popup asks too
  const first = popup.handle({ name: "load", data: { before: null } });
  popup.closed();
  const second = popup.handle({ name: "load", data: { before: null } });
  replies[0]({ runs: [run("stale-run")], next: null });
  replies[1]({ runs: [run("current-run")], next: null });
  await Promise.all([first, second]);

  assert.deepEqual(
    sent.map((message) => (message.data as { runs: ArchiveRun[] }).runs.map((r) => r.name)),
    [["current-run"]]
  );
});
