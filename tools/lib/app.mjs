// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Launch and teardown for tools that drive the real Electron app headlessly.

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Launches the app without showing a window (see src/main/electron/headless.ts).
 *
 * Without `userData` the app gets a fresh prefs and state folder named after `prefix`, which `close`
 * removes. `setup` fills the folder before the app starts. Other options go to Playwright.
 */
export async function launchApp({
  prefix = "mur-voir-headless-",
  userData,
  setup,
  args = ["bundles/main.js"],
  ...options
} = {}) {
  const temporary = userData === undefined;
  userData ??= await mkdtemp(path.join(tmpdir(), prefix));
  const removeProfile = async () => {
    if (temporary) await rm(userData, { recursive: true, force: true });
  };
  let app;
  let launchMs;
  try {
    await mkdir(userData, { recursive: true });
    await setup?.(userData);
    const env = { ...process.env, MURVOIR_HEADLESS: "1", MURVOIR_USER_DATA: userData };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_TEST_CONTEXT; // The app would think it is under test and stop logging
    launchMs = Date.now();
    app = await _electron.launch({
      cwd: ROOT,
      ...options,
      args: [...(process.platform === "linux" ? ["--no-sandbox"] : []), ...args],
      env
    });
  } catch (error) {
    await removeProfile();
    throw error;
  }
  const close = async () => {
    try {
      await app.close();
    } finally {
      await removeProfile();
    }
  };
  return { app, userData, close, launchMs };
}

/** Waits for the first matching window, or exactly `count` matches when specified. */
export async function waitForWindows(app, name, count, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  do {
    const pages = app.windows().filter((page) => page.url().endsWith(`/${name}.html`));
    if (count === undefined && pages.length > 0) return pages.slice(0, 1);
    if (pages.length === count) return pages;
    await delay(50);
  } while (Date.now() < end);
  throw new Error(`Expected ${count ?? 1} ${name} window(s)`);
}

/** Waits until a hub page has its port to the main process and its preferences. */
export async function waitForHub(page, options) {
  await page.waitForFunction(() => window.messagePort && window.preferences && window.tabs, null, options);
}
