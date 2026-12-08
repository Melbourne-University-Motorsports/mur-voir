// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

test("window lookup takes the first restored hub when no count was specified", async () => {
  const { waitForWindows } = await import(pathToFileURL(resolve("tools/lib/app.mjs")).href);
  const first = { url: () => "file:///hub.html" };
  const second = { url: () => "file:///hub.html" };
  const app = { windows: () => [{ url: () => "file:///preferences.html" }, first, second] };

  assert.deepEqual(await waitForWindows(app, "hub"), [first]);
  assert.deepEqual(await waitForWindows(app, "hub", 2), [first, second]);
  await assert.rejects(waitForWindows(app, "hub", 1, 0), /Expected 1 hub window/);
});
