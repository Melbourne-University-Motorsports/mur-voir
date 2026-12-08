// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const children = [];
let browser;
let tlsProxy;
let tlsDirectory;
function start(command, args, options = {}) {
  const child = spawn(command, args, { stdio: "inherit", ...options });
  children.push(child);
  return child;
}
async function ready(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not start: " + url);
}
try {
  if (!process.argv.includes("--skip-build")) {
    const build = start("npm", ["run", "lite-build"]);
    assert.equal((await once(build, "exit"))[0], 0, "Lite build failed");
  }
  const port = Number(process.env.LITE_SMOKE_PORT ?? 15808);
  const mockPort = Number(process.env.LITE_SMOKE_MOCK_PORT ?? 18091);
  const currentRun = process.argv.includes("--current-run");
  start(process.execPath, [
    "tools/mock-backend/src/main.ts",
    "--port",
    String(mockPort),
    "--seed",
    "1",
    "--lap-counter",
    ...(currentRun ? ["--run-age", "1800"] : [])
  ]);
  await ready(`http://127.0.0.1:${mockPort}/api/v1/catalogue`, currentRun ? 90_000 : undefined);
  start(process.execPath, [
    process.env.LITE_SMOKE_SERVER ?? "tools/lite-serve/main.mjs",
    "--port",
    String(port),
    "--backend",
    `http://127.0.0.1:${mockPort}`
  ]);
  await ready(`http://127.0.0.1:${port}`);
  browser = await chromium.launch({ headless: true });
  // LITE_SCREENSHOTS=<dir> saves screenshots there; LITE_COLOR_SCHEME=dark takes them in dark mode.
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    colorScheme: process.env.LITE_COLOR_SCHEME === "dark" ? "dark" : "light"
  });
  /** Saves a screenshot of the page, or of the open popup when `popup` is set. */
  const shot = async (name, popup = false) => {
    if (!process.env.LITE_SCREENSHOTS) return;
    await page.waitForTimeout(500); // let popups and fades settle
    const path = process.env.LITE_SCREENSHOTS + "/" + name + ".png";
    await (popup ? page.locator(".popup-frame").screenshot({ path }) : page.screenshot({ path }));
  };
  page.setDefaultTimeout(20000);

  /** Phone helpers shared by the add-field, search and sheet checks. */
  const phoneKit = () => {
    const hubFrame = page.frames().find((frame) => frame.url().endsWith("hub.html"));
    const selectTab = (type) =>
      hubFrame.evaluate((type) => {
        if (!window.tabs.tabList.some((tab) => tab.type === type)) window.tabs.addTab(type);
        window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === type));
      }, type);
    const bodyHas = (name) => hubFrame.evaluate((name) => document.body.classList.contains(name), name);
    const targets = () =>
      hubFrame.evaluate(() =>
        window.tabs.getFieldTargets().lists.map((list) => [list.element.className, list.getActiveFields()])
      );
    const activeKeys = async () => (await targets()).flatMap(([, keys]) => keys);
    const axisKeys = async (axis) =>
      (await targets()).find(([className]) => className.includes(`line-graph-${axis}`))?.[1] ?? [];
    const box = async (selector) => (await hub.locator(selector).boundingBox()) ?? assert.fail(`${selector} not shown`);
    /** Opens the sidebar and taps a field's name, as a person would. */
    const tapField = async (key) => {
      if (!(await bodyHas("mobile-sidebar-open"))) await hub.locator("button.mobile-menu-toggle").click();
      await hub.locator(".side-bar-search").waitFor({ state: "visible" });
      await hub.locator(".side-bar-search").fill(key.split("/").pop());
      const row = hub.locator(`.field-item-container[data-key="${key}"]`);
      await row.waitFor();
      await row.locator(".field-item-label").click();
    };
    const fieldKeys = (test) =>
      hubFrame.evaluate((test) => {
        const log = window.log;
        // eslint-disable-next-line no-new-func
        return log.getFieldKeys().filter(new Function("log", "key", `return (${test})`).bind(null, log));
      }, test);
    return { hubFrame, selectTab, bodyHas, targets, activeKeys, axisKeys, box, tapField, fieldKeys };
  };

  /** Tapping a sidebar field asks where to add it: three axis buttons on a Line Graph, yes or no elsewhere. */
  async function checkPhoneAddField() {
    const { hubFrame, selectTab, bodyHas, activeKeys, axisKeys, box, tapField, fieldKeys } = phoneKit();
    const sheet = hub.locator(".mobile-add-field-sheet:not([hidden])");
    const speedKey = (await fieldKeys('key.endsWith("/vehicle_speed") && !log.getChannelProfile(key).enumLabels'))[0];
    assert.ok(speedKey, "The mock has a numeric speed field");
    const leaf = speedKey.split("/").pop();
    const tabCount = () => hubFrame.evaluate(() => window.tabs.saveState().tabs.length);

    // Every text input on the phone is 16px or larger, or iOS Safari zooms the page when one takes focus
    const smallInputs = await hubFrame.evaluate(() =>
      [
        ...document.querySelectorAll(
          'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="button"]), select, textarea'
        )
      ]
        .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
        .map((el) => el.className || el.tagName)
    );
    assert.deepEqual(smallInputs, [], "Inputs under 16px");
    await hub.locator("button.mobile-menu-toggle").click();
    await hub.locator(".side-bar-search").waitFor({ state: "visible" });
    await shot("phone_sidebar");
    await hub.locator(".mobile-drawer-backdrop").click({ position: { x: 360, y: 400 } });

    // Line Graph: x, then left axis | discrete | right axis in one row
    await selectTab(1);
    await tapField(speedKey);
    await sheet.waitFor();
    assert.equal(await bodyHas("mobile-sidebar-open"), false, "Tapping a field closes the sidebar drawer");
    assert.equal(await hub.locator(".mobile-add-field-key").evaluate((el) => el.textContent), speedKey);
    assert.equal(await hub.locator(".mobile-add-field-leaf").innerText(), leaf, "The leaf stays visible");
    const actions = hub.locator(".mobile-add-field-action");
    assert.deepEqual(await actions.allInnerTexts(), ["Left axis", "Discrete", "Right axis"]);
    const boxes = await actions.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    assert.ok(
      boxes.every((b) => Math.abs(b.y - boxes[0].y) < 1 && b.height >= 44),
      "The three axis buttons share a row at touch size"
    );
    assert.ok(boxes[0].right <= boxes[1].left && boxes[1].right <= boxes[2].left, "No overlap");
    assert.equal(await hub.locator(".mobile-add-field-action:disabled").count(), 0, "A number fits every axis");
    const close = await box(".mobile-add-field-close");
    assert.ok(close.width >= 44 && close.height >= 44);
    assert.equal(await hub.locator(".mobile-add-field-close > img").getAttribute("src"), "symbols/close.svg");
    assert.ok((await box(".mobile-add-field-panel")).y > 844 * 0.45, "A small sheet: the tab stays visible above it");
    assert.ok(await hub.locator(".tab-section:visible").first().isVisible(), "The tab is visible behind the prompt");
    await shot("phone_add_line_graph");
    // Escape, the X and the backdrop each close it without adding anything
    await hub.locator("body").press("Escape");
    await sheet.waitFor({ state: "hidden" });
    await tapField(speedKey);
    await hub.locator(".mobile-add-field-close").click();
    await sheet.waitFor({ state: "hidden" });
    await tapField(speedKey);
    await page.mouse.click(195, 100);
    await sheet.waitFor({ state: "hidden" });
    assert.equal(await bodyHas("mobile-sidebar-open"), false, "Closing the prompt does not reopen the sidebar");
    assert.equal((await axisKeys("left")).includes(speedKey), false);
    // Left axis and Discrete add to their own lists
    await tapField(speedKey);
    await hub.locator(".mobile-add-field-action", { hasText: "Left axis" }).click();
    await sheet.waitFor({ state: "hidden" });
    assert.ok((await axisKeys("left")).includes(speedKey), "Left axis adds to the left axis");
    assert.equal(await bodyHas("mobile-sidebar-open"), false);
    await tapField(speedKey);
    await hub.locator(".mobile-add-field-action", { hasText: "Discrete" }).click();
    await sheet.waitFor({ state: "hidden" });
    assert.ok((await axisKeys("discrete")).includes(speedKey), "Discrete adds to the discrete list");
    // A field no axis list takes is turned away on the graph, with every choice disabled or the message shown
    const odd = (await fieldKeys("log.getType(key) === 4 || log.getType(key) === 5"))[0];
    if (odd) {
      await tapField(odd);
      await sheet.waitFor();
      assert.match(await hub.locator(".mobile-add-field-question").innerText(), /can't show this field/);
      await hub.locator(".mobile-add-field-action", { hasText: "OK" }).click();
      await sheet.waitFor({ state: "hidden" });
    }

    // Another tab with sources: Yes adds to its first list that takes the field
    await selectTab(17);
    await tapField(speedKey);
    await sheet.waitFor();
    assert.match(await hub.locator(".mobile-add-field-question").innerText(), /^Add to .+\?$/);
    assert.deepEqual(await actions.allInnerTexts(), ["Yes", "No"]);
    await shot("phone_add_yes_no");
    await hub.locator(".mobile-add-field-action", { hasText: "No" }).click();
    await sheet.waitFor({ state: "hidden" });
    assert.equal((await activeKeys()).includes(speedKey), false, "No adds nothing");
    await tapField(speedKey);
    await hub.locator(".mobile-add-field-action", { hasText: "Yes" }).click();
    await sheet.waitFor({ state: "hidden" });
    assert.ok((await activeKeys()).includes(speedKey), "Yes adds the field to the tab");
    assert.equal(await bodyHas("mobile-sidebar-open"), false);
    assert.equal(await hubFrame.evaluate(() => window.tabs.getSelectedTabType()), 17, "The user stays on the tab");

    // A tab with no source list says so, and offers no Yes
    await selectTab(4);
    await tapField(speedKey);
    await sheet.waitFor();
    assert.equal(await hub.locator(".mobile-add-field-question").innerText(), "Table can't show this field");
    assert.equal(await hub.locator(".mobile-add-field-action", { hasText: "Yes" }).count(), 0);
    assert.ok(await hub.locator(".mobile-add-field-new-tab").isVisible(), "New tab is still offered");
    await shot("phone_add_cannot");
    await hub.locator(".mobile-add-field-action", { hasText: "OK" }).click();
    await sheet.waitFor({ state: "hidden" });

    // New tab: the stock tab-type menu, then the field goes in the new tab
    await selectTab(1);
    const tabsBefore = await tabCount();
    await tapField(speedKey);
    await sheet.waitFor();
    await hub.locator(".mobile-add-field-new-tab").click();
    const menuItems = page.locator(".popup-menu--item");
    await menuItems.first().waitFor();
    assert.ok((await menuItems.count()) >= 5, "New tab opens the tab-type menu");
    await menuItems.filter({ hasText: "Line Graph" }).first().click();
    await hubFrame.waitForFunction((count) => window.tabs.saveState().tabs.length === count + 1, tabsBefore);
    await sheet.waitFor({ state: "hidden" });
    assert.equal(await hubFrame.evaluate(() => window.tabs.getSelectedTabType()), 1, "The new tab is selected");
    assert.deepEqual(await axisKeys("left"), [speedKey], "A number goes to the new graph's left axis");
    assert.equal(await bodyHas("mobile-controls-open"), false, "The new tab opens without its controls sheet");
    assert.equal(await bodyHas("mobile-sidebar-open"), false);
    // A new tab that can't take the field is not kept
    const selectedBefore = await hubFrame.evaluate(() => window.tabs.getSelectedTab());
    await tapField(speedKey);
    await sheet.waitFor();
    await hub.locator(".mobile-add-field-new-tab").click();
    await menuItems.first().waitFor();
    await menuItems.filter({ hasText: "Table" }).first().click();
    await hub.locator(".mobile-add-field-message").filter({ hasText: "Table can't show this field" }).waitFor();
    assert.equal(await tabCount(), tabsBefore + 1, "The refused tab was closed again");
    assert.equal(await hubFrame.evaluate(() => window.tabs.getSelectedTab()), selectedBefore);
    await hub.locator(".mobile-add-field-close").click();
    await sheet.waitFor({ state: "hidden" });
    // A menu closed without a choice leaves nothing armed: the title bar's Add tab makes a plain tab
    await tapField(speedKey);
    await hub.locator(".mobile-add-field-new-tab").click();
    await menuItems.first().waitFor();
    await page.mouse.click(200, 300); // the menu's click-away layer
    await menuItems.first().waitFor({ state: "hidden" });
    await hub.locator(".mobile-add-field-close").click();
    await hub.locator("button.add-tab").click();
    await menuItems.first().waitFor();
    await menuItems.filter({ hasText: "Line Graph" }).first().click();
    await hubFrame.waitForFunction((count) => window.tabs.saveState().tabs.length === count + 2, tabsBefore);
    assert.deepEqual(await axisKeys("left"), [], "The plain new tab has no field");
    await hubFrame.evaluate(() => {
      window.tabs.close(window.tabs.getSelectedTab());
    });
  }

  /** The + on a source list opens a field search inside the controls sheet, not the sidebar. */
  async function checkPhoneFieldSearch() {
    const { hubFrame, selectTab, bodyHas, axisKeys, box, fieldKeys } = phoneKit();
    const search = hub.locator(".mobile-field-search:not([hidden])");
    const input = hub.locator(".mobile-field-search-input");
    await selectTab(1);
    if (!(await bodyHas("mobile-controls-open"))) await hub.locator("button.mobile-controls-toggle").click();
    await hub.locator(".controls-content button.mobile-add-field:visible").first().click();
    await search.waitFor();
    assert.equal(await bodyHas("mobile-sidebar-open"), false, "The search does not open the sidebar");
    assert.equal(await hub.locator(".mobile-field-search-title").innerText(), "Add to Left Axis");
    assert.ok(
      (await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16,
      "The search input is 16px or larger, so iOS does not zoom"
    );
    assert.equal(await hubFrame.evaluate(() => document.activeElement?.className), "mobile-field-search-input");
    assert.ok((await box(".mobile-field-search-done")).height >= 44);
    // An empty search lists every field
    await hub.locator(".mobile-field-row").first().waitFor();
    const total = await hubFrame.evaluate(
      () =>
        window.log
          .getFieldKeys()
          .filter(
            (key) =>
              !key.split("/").some((part) => [".schema", "Metadata", "RealMetadata", "ReplayMetadata"].includes(part))
          ).length
    );
    assert.equal(await hub.locator(".mobile-field-search-spacer").evaluate((el) => el.offsetHeight), total * 52);
    // The sheet keeps to 45% of the screen, and the tab above it ends where the sheet starts
    const sheet = await box(".controls-content");
    assert.ok(sheet.height <= 844 * 0.45 + 1, `The search sheet is ${sheet.height}px tall`);
    const renderer = await box(".renderer-content");
    assert.ok(renderer.y + renderer.height <= sheet.y + 0.5, "The tab ends above the sheet");
    assert.ok(renderer.height > 300, `The tab keeps room (${renderer.height}px)`);

    const speedKey = (await fieldKeys('key.endsWith("/vehicle_speed") && !log.getChannelProfile(key).enumLabels'))[0];
    await input.fill(speedKey.split("/").pop());
    const rows = hub.locator(".mobile-field-row");
    await rows.first().waitFor();
    const row = hub.locator(`.mobile-field-row[data-key="${speedKey}"]`);
    await row.waitFor();
    assert.equal(await row.locator(".mobile-field-row-leaf").innerText(), speedKey.split("/").pop());
    assert.match(await row.locator(".mobile-field-row-value").innerText(), /\d/, "A row shows the field's value");
    const before = (await axisKeys("left")).length;
    await row.click();
    await row.locator(".mobile-field-row-value", { hasText: "Added" }).waitFor();
    assert.equal((await axisKeys("left")).length, before + 1, "A tapped result is added to the list");
    assert.equal(await search.count(), 1, "The panel stays open for more");
    assert.equal(await hubFrame.evaluate(() => document.activeElement?.className), "mobile-field-search-input");
    await shot("phone_field_search");
    // A field the list does not take says so
    const odd = (await fieldKeys("log.getType(key) === 4 || log.getType(key) === 5"))[0];
    if (odd) {
      await input.fill(odd.split("/").pop());
      const oddRow = hub.locator(`.mobile-field-row[data-key="${odd}"]`);
      await oddRow.click();
      await oddRow.locator(".mobile-field-row-value", { hasText: "Incompatible field type" }).waitFor();
      assert.equal((await axisKeys("left")).length, before + 1);
    }
    // Done returns to the normal controls sheet
    await hub.locator(".mobile-field-search-done").click();
    await hub.locator(".mobile-field-search").waitFor({ state: "hidden" });
    await hub.locator(".mobile-controls-header").waitFor({ state: "visible" });
    await hub.locator(".controls-content .line-graph-axis:visible").first().waitFor();
    assert.equal(await bodyHas("mobile-field-search-open"), false);
    // Escape also leaves the search before the sheet
    await hub.locator(".controls-content button.mobile-add-field:visible").first().click();
    await search.waitFor();
    await hub.locator("body").press("Escape");
    await hub.locator(".mobile-field-search").waitFor({ state: "hidden" });
    assert.equal(await bodyHas("mobile-controls-open"), true, "Escape closed only the search");
    await hub.locator("button.mobile-controls-toggle").click();
  }

  /** The controls sheet is at most 45% of the screen, and the tab shrinks to the space above it. */
  async function checkPhoneSheetLayout() {
    const { hubFrame, selectTab, bodyHas, box } = phoneKit();
    const hubHeight = await hubFrame.evaluate(() => document.body.clientHeight);
    for (const [type, name] of [
      [1, "Line Graph"],
      [17, "Car Dynamics"],
      [13, "Track and laps"],
      [4, "Table"]
    ]) {
      await selectTab(type);
      const closedRenderer = await box(".renderer-content");
      await hub.locator("button.mobile-controls-toggle").click();
      await hub.locator(".controls-content").waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      const sheet = await box(".controls-content");
      const renderer = await box(".renderer-content");
      assert.ok(sheet.height <= hubHeight * 0.45 + 1, `${name}: the sheet is ${sheet.height}px of ${hubHeight}px`);
      assert.ok(renderer.y + renderer.height <= sheet.y + 0.5, `${name}: the tab ends above the sheet`);
      // The timeline and tab strip give way to the sheet, so only a tall sheet leaves the tab smaller than before
      if (sheet.height > 200)
        assert.ok(renderer.height < closedRenderer.height, `${name}: the tab shrank for the sheet`);
      // The renderer is resized, not just clipped: its canvas follows the area
      const canvasFits = await hubFrame.evaluate(() => {
        const area = document.querySelector(".renderer-content").getBoundingClientRect();
        return [...document.querySelectorAll(".tab-section:not([hidden]) canvas")]
          .filter((canvas) => canvas.getBoundingClientRect().height > 0)
          .every((canvas) => canvas.getBoundingClientRect().bottom <= area.bottom + 0.5);
      });
      assert.ok(canvasFits, `${name}: drawing stays above the sheet`);
      if (type === 17) {
        // Sources with long labels and keys: the label and the key never overlap
        await hubFrame.evaluate(() => {
          const { lists } = window.tabs.getFieldTargets();
          const keys = window.log
            .getFieldKeys()
            .filter((key) => window.log.getType(key) === 2)
            .sort((a, b) => b.length - a.length);
          keys.slice(0, 3).forEach((key) => lists[0].addField(key));
        });
        await page.waitForTimeout(300);
        const overlaps = await hubFrame.evaluate(() =>
          [...document.querySelectorAll(".controls-content .source-list .item")].map((item) => {
            const label = item.querySelector(".type-name").getBoundingClientRect();
            const key = item.querySelector(".key-container").getBoundingClientRect();
            return { label: label.right, key: key.left, text: item.querySelector(".type-name").textContent };
          })
        );
        assert.ok(overlaps.length >= 3, "Car Dynamics Sources has rows");
        for (const row of overlaps) assert.ok(row.label <= row.key + 0.5, `Label "${row.text}" overlaps its key`);
        await shot("phone_car_sources");
      }
      await shot(`phone_sheet_${type}`);
      await hub.locator("button.mobile-controls-toggle").click();
      await hub.locator(".controls-content").waitFor({ state: "hidden" });
      assert.equal(await bodyHas("mobile-controls-open"), false);
    }
    // Back to the original size once the sheet closes
    await selectTab(1);
    await page.waitForTimeout(250);
  }

  /** An iOS home screen app reports navigator.standalone and a page one status bar short. */
  async function checkStandaloneGeometry() {
    for (const [orientation, screen, viewport] of [
      ["portrait", { width: 390, height: 844 }, { width: 390, height: 797 }],
      ["landscape", { width: 844, height: 390 }, { width: 844, height: 390 }]
    ]) {
      const context = await browser.newContext({ viewport, screen });
      await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { get: () => true }));
      const standalone = await context.newPage();
      await standalone.goto(`http://127.0.0.1:${port}`);
      await standalone.waitForFunction(() => document.documentElement.classList.contains("standalone-screen"));
      // Headless Chromium has no safe areas, so the variables stand in for the notch and home indicator
      const safe = orientation === "portrait" ? { top: 47, bottom: 34 } : { top: 0, bottom: 21 };
      await standalone.evaluate(({ top, bottom }) => {
        document.documentElement.style.setProperty("--safe-top", `${top}px`);
        document.documentElement.style.setProperty("--safe-bottom", `${bottom}px`);
      }, safe);
      const geometry = await standalone.evaluate(() => {
        const frame = document.querySelector(".hub-frame").getBoundingClientRect();
        const body = document.body.getBoundingClientRect();
        // Relative to the page: a viewport shorter than the page, as here, can scroll it
        return {
          frameTop: frame.top - body.top,
          frameBottom: frame.bottom - body.top,
          bodyHeight: body.height,
          bodyWidth: body.width
        };
      });
      assert.equal(geometry.bodyHeight, screen.height, `${orientation}: the page is the whole screen`);
      assert.equal(geometry.bodyWidth, screen.width);
      assert.equal(
        geometry.frameBottom,
        screen.height - safe.bottom,
        `${orientation}: the frame ends at the safe area`
      );
      assert.equal(geometry.frameTop, safe.top, `${orientation}: the frame starts below the status bar`);
      await context.close();
    }
    // A normal browser tab keeps the browser's own size
    const plain = await browser.newPage({ viewport: { width: 390, height: 797 }, screen: { width: 390, height: 844 } });
    await plain.goto(`http://127.0.0.1:${port}`);
    await plain.waitForFunction(() => document.querySelector(".hub-frame") !== null);
    assert.equal(await plain.evaluate(() => document.documentElement.classList.contains("standalone-screen")), false);
    assert.equal(await plain.evaluate(() => document.body.getBoundingClientRect().height), 797);
    await plain.close();
  }

  /** The phone title bar's Add tab and Tab controls buttons, and the controls sheet's Close tab. */
  async function checkPhoneActions() {
    const hubFrame = page.frames().find((frame) => frame.url().endsWith("hub.html"));
    const box = async (selector) => (await hub.locator(selector).boundingBox()) ?? assert.fail(`${selector} not shown`);
    const tabCount = () => hubFrame.evaluate(() => window.tabs.saveState().tabs.length);
    const selectTab = (type) =>
      hubFrame.evaluate(
        (type) => window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === type)),
        type
      );
    const sheetOpen = () => hubFrame.evaluate(() => document.body.classList.contains("mobile-controls-open"));
    await page.waitForTimeout(300);
    /** The size of the area around a button that a tap reaches, found by probing outwards from its centre. */
    const touchArea = (selector) =>
      hubFrame.evaluate((selector) => {
        const button = document.querySelector(selector);
        const rect = button.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const reach = (dx, dy) => {
          let distance = 0;
          while (
            distance < 40 &&
            button.contains(document.elementFromPoint(cx + dx * (distance + 1), cy + dy * (distance + 1)))
          )
            distance++;
          return distance;
        };
        return { width: reach(-1, 0) + reach(1, 0) + 1, height: reach(0, -1) + reach(0, 1) + 1 };
      }, selector);

    // Title bar: Add tab at the right edge, Tab controls to its left, and the title clear of both.
    const add = await box("button.add-tab");
    const toggle = await box("button.mobile-controls-toggle");
    const titleText = await box(".mobile-title");
    // The buttons draw 36px boxes inside the 44px bar, with a 44px touch area around each
    for (const [name, button] of [
      ["Add tab", add],
      ["Controls", toggle]
    ]) {
      assert.ok(button.y >= 3.5 && button.y + button.height <= 40.5, `${name} sits inside the 44px bar`);
    }
    for (const selector of ["button.add-tab", "button.mobile-controls-toggle", "button.mobile-menu-toggle"]) {
      assert.deepEqual(await touchArea(selector), { width: 44, height: 44 }, `${selector} has a 44px touch area`);
    }
    assert.ok(toggle.x + toggle.width <= add.x + 0.5 && add.x + add.width <= 390, "Controls sits left of Add tab");
    assert.ok(titleText.x + titleText.width <= toggle.x + 0.5, "The title stops before the buttons");
    assert.equal(
      await hub.locator("button.add-tab > img").getAttribute("src"),
      "symbols/add.svg",
      "Add tab is the stock icon button"
    );
    assert.equal(await hub.locator("button.mobile-controls-toggle > img").getAttribute("src"), "symbols/tune.svg");
    await shot("phone_titlebar");
    // A long title and the run link button share the bar without overlap.
    await hubFrame.evaluate(() => {
      document.querySelector(".copy-run-link").hidden = false;
      document.querySelector(".mobile-title").textContent = "Run 2026-11-20 13:20, a log with a long name";
    });
    const link = await box("button.copy-run-link");
    const linkedTitle = await box(".mobile-title");
    assert.ok(link.x + link.width <= toggle.x + 0.5, "Run link sits left of Controls");
    assert.ok(linkedTitle.x + linkedTitle.width <= link.x + 0.5, "The title stops before the run link");
    // Set and measured in one step, as the hub puts its own title back within 250 ms
    const truncates = await hubFrame.evaluate(() => {
      const title = document.querySelector(".mobile-title");
      title.textContent = "Run 2026-11-20 13:20, a log with a long name";
      return title.scrollWidth > title.clientWidth;
    });
    assert.ok(truncates, "Title truncates");
    await shot("phone_titlebar_run_link");
    await hubFrame.evaluate(() => {
      document.querySelector(".copy-run-link").hidden = true;
      document.querySelector(".mobile-title").textContent = "mur-voir";
    });

    // Add tab pops the stock tab-type menu; Table has no controls.
    const tabsBefore = await tabCount();
    await hub.locator("button.add-tab").click();
    const menuItems = page.locator(".popup-menu--item");
    await menuItems.first().waitFor();
    assert.ok((await menuItems.count()) >= 5, "Add tab opens the tab-type menu");
    await shot("phone_add_menu");
    await menuItems.filter({ hasText: "Table" }).first().click();
    await hubFrame.waitForFunction((count) => window.tabs.saveState().tabs.length === count + 1, tabsBefore);
    assert.equal(await sheetOpen(), false, "A tab without controls does not open the sheet by itself");

    // Controls opens a header-only sheet for it, pressed while open, and the same button closes it.
    await hub.locator("button.mobile-controls-toggle").click();
    await hub.locator(".mobile-controls-header").waitFor({ state: "visible" });
    assert.equal(await hub.locator("button.mobile-controls-toggle").getAttribute("aria-pressed"), "true");
    assert.equal(await hub.locator(".mobile-controls-title").innerText(), "Table");
    const headerOnly = await box(".controls-content");
    assert.ok(headerOnly.height <= 80, `A tab without controls gets a header-only sheet, got ${headerOnly.height}px`);
    await shot("phone_controls_empty");

    // Close tab asks first. Keep leaves the tab, confirm closes it and the sheet.
    await hub.locator(".mobile-controls-close-tab").click();
    await hub.locator(".mobile-close-confirm").waitFor({ state: "visible" });
    assert.equal(await hub.locator(".mobile-close-confirm-text").innerText(), "Close Table?");
    assert.equal(await hub.locator(".mobile-controls-close").isVisible(), false);
    await shot("phone_close_confirm");
    await hub.locator(".mobile-close-cancel").click();
    await hub.locator(".mobile-close-confirm").waitFor({ state: "hidden" });
    assert.equal(await tabCount(), tabsBefore + 1, "Keep leaves the tab open");
    await hub.locator(".mobile-controls-close-tab").click();
    await hub.locator(".mobile-close-confirm-button").click();
    await hubFrame.waitForFunction((count) => window.tabs.saveState().tabs.length === count, tabsBefore);
    assert.equal(await sheetOpen(), false, "Closing the tab closes the sheet");
    assert.equal(await hub.locator("button.mobile-controls-toggle").getAttribute("aria-pressed"), "false");
    assert.equal(await hub.locator(".mobile-close-confirm").isVisible(), false);

    // Escape in the confirmation keeps the tab and the sheet.
    await selectTab(1);
    await hub.locator("button.mobile-controls-toggle").click();
    await hub.locator(".controls-content .line-graph-axis:visible").first().waitFor();
    assert.equal(await hub.locator("button.mobile-controls-toggle").getAttribute("aria-pressed"), "true");
    await hub.locator(".mobile-controls-close-tab").click();
    await hub.locator("body").press("Escape");
    await hub.locator(".mobile-close-confirm").waitFor({ state: "hidden" });
    assert.equal(await sheetOpen(), true);
    assert.equal(await tabCount(), tabsBefore);
    await shot("phone_controls_line_graph");
    await hub.locator("button.mobile-controls-toggle").click();
    await hub.locator(".controls-content").waitFor({ state: "hidden" });
    assert.equal(await sheetOpen(), false, "Controls closes the sheet it opened");
    assert.equal(await hubFrame.evaluate(() => window.tabs.canCloseSelectedTab()), true, "A Line Graph can be closed");
  }

  /** Dragging the controls sheet's header resizes it, and the bars are compact. */
  async function checkPhoneSheetResize() {
    const { hubFrame, selectTab, bodyHas, box } = phoneKit();
    const resetSheetHeight = () =>
      hubFrame.evaluate(() => {
        document.body.classList.remove("mobile-sheet-resized");
        document.body.style.removeProperty("--mobile-sheet-height");
      });
    const sizes = () =>
      hubFrame.evaluate(() => {
        const height = (selector) => document.querySelector(selector).getBoundingClientRect().height;
        return {
          sheet: height(".controls-content"),
          header: height(".mobile-controls-header"),
          renderer: height(".renderer-content"),
          viewer: height(".viewer")
        };
      });
    await resetSheetHeight();
    await selectTab(1);
    await page.waitForTimeout(300);
    const titleRow = await hubFrame.evaluate(
      () => document.querySelector(".tab-section:not([hidden]) .tab-section-header").getBoundingClientRect().height
    );
    assert.ok(titleRow <= 36, `The tab title row is ${titleRow}px`);
    await hub.locator("button.mobile-controls-toggle").click();
    await hub.locator(".controls-content").waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    const initial = await sizes();
    assert.ok(initial.header <= 36, `The sheet header is ${initial.header}px`);
    assert.ok(
      await hub.locator(".mobile-controls-header").evaluate((el) => getComputedStyle(el, "::before").content !== "none")
    );
    console.log(`Phone bars: title row ${titleRow}px, sheet header ${initial.header}px`);
    await shot("phone_sheet_default");

    /** Drags the header by `dy` (up is negative), in steps that could leave it, as a finger does. */
    const dragBy = async (dy) => {
      const start = await box(".mobile-controls-title");
      const x = start.x + start.width / 2;
      const y = start.y + start.height / 2;
      const targetY = Math.min(839, Math.max(4, y + dy));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, (y + targetY) / 2, { steps: 4 });
      await page.mouse.move(x, targetY, { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      return sizes();
    };
    const fits = (state, name) => {
      const sheetTop = state.viewer - state.sheet;
      assert.ok(Math.abs(state.renderer - sheetTop) <= 1, `${name}: the tab fills the space above the sheet`);
    };

    // Up: a taller sheet and a shorter tab
    const taller = await dragBy(-120);
    assert.ok(
      Math.abs(taller.sheet - (initial.sheet + 120)) <= 2,
      `Dragging up 120px: ${initial.sheet} -> ${taller.sheet}`
    );
    assert.ok(taller.renderer < initial.renderer - 100, "The tab got shorter");
    fits(taller, "taller");
    await shot("phone_sheet_taller");
    // Down: a shorter sheet
    const shorter = await dragBy(60);
    assert.ok(
      Math.abs(shorter.sheet - (taller.sheet - 60)) <= 2,
      `Dragging down 60px: ${taller.sheet} -> ${shorter.sheet}`
    );
    assert.ok(shorter.renderer > taller.renderer + 50, "The tab got taller");
    await shot("phone_sheet_shorter");
    // Clamps: 85% of the viewer at the top, the header plus one row at the bottom
    const tallest = await dragBy(-2000);
    assert.ok(
      Math.abs(tallest.sheet - tallest.viewer * 0.85) <= 2,
      `Clamped at 85%: ${tallest.sheet} of ${tallest.viewer}`
    );
    assert.ok(tallest.renderer > 0 && tallest.renderer >= tallest.viewer * 0.15 - 2, "The tab keeps a strip");
    await shot("phone_sheet_tallest");
    const shortest = await dragBy(2000);
    assert.ok(
      Math.abs(shortest.sheet - (shortest.header + 44)) <= 2,
      `Clamped at header plus a row: ${shortest.sheet}`
    );
    assert.ok(shortest.sheet >= shortest.header + 42, "The sheet keeps a row below its header");
    await shot("phone_sheet_shortest");

    // A drag that starts on a header button resizes and is not a tap on it
    const middle = (await dragBy(-300)).sheet;
    const close = await box(".mobile-controls-close");
    await page.mouse.move(close.x + close.width / 2, close.y + close.height / 2);
    await page.mouse.down();
    await page.mouse.move(close.x + close.width / 2, close.y + close.height / 2 - 20, { steps: 4 });
    await page.mouse.move(close.x + close.width / 2, close.y + close.height / 2 - 60, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    const afterButtonDrag = await sizes();
    assert.equal(await bodyHas("mobile-controls-open"), true, "A drag from the X button does not close the sheet");
    assert.ok(afterButtonDrag.sheet > middle + 40, "A drag from the X button resizes the sheet");
    // The next plain tap on the X still closes it
    await hub.locator(".mobile-controls-close").click();
    await hub.locator(".controls-content").waitFor({ state: "hidden" });
    assert.equal(await bodyHas("mobile-controls-open"), false, "Tapping X after a drag closes the sheet");

    // The height is remembered while the page is open
    await hub.locator("button.mobile-controls-toggle").click();
    await hub.locator(".controls-content").waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    assert.ok(Math.abs((await sizes()).sheet - afterButtonDrag.sheet) <= 1, "Reopening keeps the dragged height");
    // A tab with no controls gets just its header, and the dragged height does not stretch it
    await hub.locator("button.mobile-controls-toggle").click();
    await hubFrame.evaluate(() => window.tabs.addTab(4));
    await hub.locator("button.mobile-controls-toggle").click();
    await page.waitForTimeout(250);
    assert.ok((await sizes()).sheet <= 80, "A header-only sheet ignores the dragged height");
    await hub.locator("button.mobile-controls-toggle").click();
    await hubFrame.evaluate(() => window.tabs.close(window.tabs.tabList.findIndex((tab) => tab.type === 4)));
    await resetSheetHeight();
    await selectTab(1);
    await page.waitForTimeout(250);
    assert.equal(await bodyHas("mobile-controls-open"), false);
  }

  /** The title bar Controls button is pressed exactly while the sheet is open, whichever way it closes. */
  async function checkPhoneControlsButton() {
    const { hubFrame, selectTab } = phoneKit();
    const pressed = () => hub.locator("button.mobile-controls-toggle").getAttribute("aria-pressed");
    const open = async () => {
      await hub.locator("button.mobile-controls-toggle").click();
      await hub.locator(".controls-content").waitFor({ state: "visible" });
      assert.equal(await pressed(), "true", "Controls is pressed while the sheet is open");
    };
    const closed = async (how) => {
      await hub.locator(".controls-content").waitFor({ state: "hidden" });
      assert.equal(await pressed(), "false", `Controls is not pressed after ${how}`);
      assert.equal(
        await hubFrame.evaluate(() => document.body.classList.contains("mobile-controls-open")),
        false,
        `The sheet is closed after ${how}`
      );
    };
    await selectTab(1);
    await open();
    await hub.locator("button.mobile-controls-toggle").click();
    await closed("the Controls button");
    await open();
    await hub.locator(".mobile-controls-close").click();
    await closed("the sheet's X");
    await open();
    // A plain tap on the header's title leaves the sheet open
    await hub.locator(".mobile-controls-title").click();
    assert.equal(await pressed(), "true", "A tap on the header's title leaves the sheet open");
    // Focus inside the hub, as a keyboard would have it
    await hubFrame.evaluate(() => document.querySelector(".mobile-controls-close").focus());
    await page.keyboard.press("Escape");
    await closed("Escape");
    await open();
    await hub.locator("button.mobile-menu-toggle").click();
    await closed("opening the sidebar");
    await hub.locator(".mobile-drawer-backdrop").click({ position: { x: 375, y: 500 } });
    assert.equal(await hubFrame.evaluate(() => document.body.classList.contains("mobile-sidebar-open")), false);
    // Switching tabs keeps the sheet open, retitled, and the button pressed
    await open();
    await hubFrame.evaluate(() => window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === 17)));
    await page.waitForTimeout(200);
    assert.equal(await pressed(), "true", "Controls stays pressed across a tab switch");
    await hub.locator(".mobile-controls-close").click();
    await closed("a tab switch and X");
    // Closing the tab closes the sheet
    await hubFrame.evaluate(() => window.tabs.addTab(4));
    await open();
    await hub.locator(".mobile-controls-close-tab").click();
    await hub.locator(".mobile-close-confirm-button").click();
    await closed("closing the tab");
    await selectTab(1);
    await page.waitForTimeout(200);

    // On a touch screen a tap leaves :hover behind. The button must not keep a fill after the sheet closes.
    const touch = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      colorScheme: process.env.LITE_COLOR_SCHEME === "dark" ? "dark" : "light"
    });
    const touchPage = await touch.newPage();
    await touchPage.goto(`http://127.0.0.1:${port}`);
    const touchHub = touchPage.frameLocator(".hub-frame");
    const touchFrame = await (await touchPage.waitForSelector(".hub-frame")).contentFrame();
    await touchFrame.waitForFunction(() => window.platform === "lite" && window.tabs?.tabList?.length > 3);
    await touchFrame.evaluate(() => window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === 1)));
    await touchPage.waitForTimeout(800);
    assert.equal(
      await touchFrame.evaluate(() => matchMedia("(hover: none)").matches),
      true,
      "Touch context has no hover"
    );
    const toggle = touchHub.locator("button.mobile-controls-toggle");
    const fill = () => toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
    const transparent = "rgba(0, 0, 0, 0)";
    assert.equal(await fill(), transparent);
    await toggle.tap();
    await touchHub.locator(".controls-content").waitFor({ state: "visible" });
    assert.notEqual(await fill(), transparent, "The pressed button is filled while the sheet is open");
    await toggle.tap();
    await touchHub.locator(".controls-content").waitFor({ state: "hidden" });
    await touchPage.waitForTimeout(250);
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.equal(await fill(), transparent, "The Controls button keeps no hover fill after a tap");
    await shot("phone_controls_pressed_touch");
    await toggle.tap();
    await touchHub.locator(".controls-content").waitFor({ state: "visible" });
    await touchHub.locator(".mobile-controls-close").tap();
    await touchHub.locator(".controls-content").waitFor({ state: "hidden" });
    await touchPage.waitForTimeout(250);
    assert.equal(await fill(), transparent, "The Controls button keeps no hover fill after the sheet's X");
    // The header's X and Add tab get no sticky hover fill either
    assert.equal(
      await touchHub.locator("button.add-tab").evaluate((el) => getComputedStyle(el).backgroundColor),
      transparent
    );

    // A finger drag on the header resizes the sheet, and starting it on the X button does not close it
    await toggle.tap();
    await touchHub.locator(".controls-content").waitFor({ state: "visible" });
    await touchPage.waitForTimeout(250);
    const sheetHeight = () =>
      touchFrame.evaluate(() => document.querySelector(".controls-content").getBoundingClientRect().height);
    const before = await sheetHeight();
    const cdp = await touch.newCDPSession(touchPage);
    const swipe = async (x, fromY, toY) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: fromY }] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: fromY + ((toY - fromY) * step) / 8 }]
        });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await touchPage.waitForTimeout(250);
    };
    let header = await touchHub.locator(".mobile-controls-header").boundingBox();
    await swipe(header.x + 150, header.y + 18, header.y + 18 - 100);
    const dragged = await sheetHeight();
    assert.ok(dragged > before + 80, `A touch drag up grows the sheet: ${before} -> ${dragged}`);
    const close = await touchHub.locator(".mobile-controls-close").boundingBox();
    await swipe(close.x + close.width / 2, close.y + 15, close.y + 15 + 50);
    assert.ok((await sheetHeight()) < dragged - 30, "A touch drag down shrinks the sheet");
    assert.equal(await toggle.getAttribute("aria-pressed"), "true", "A drag from the X button leaves the sheet open");
    await shot("phone_sheet_touch_dragged");
    await touchHub.locator(".mobile-controls-close").tap();
    await touchHub.locator(".controls-content").waitFor({ state: "hidden" });
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await touch.close();
  }
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}`);
  const hub = page.frameLocator(".hub-frame");
  await hub.locator(".connect-source").waitFor({ state: "attached" });
  const frame = page.frames().find((frame) => frame.url().endsWith("hub.html"));
  await hub.locator("body").press("Control+k");
  await hub.locator(".connect-source").selectOption("mur");
  assert.equal(await hub.locator(".connect-address").inputValue(), `http://127.0.0.1:${port}`);
  await hub.locator(".connect-confirm").click();
  await hub.locator(".connect-dialog-backdrop").waitFor({ state: "hidden" });
  /** A fresh phone, connected to the mock, on the Faults tab with a fault field that has a warning and a shutdown bit. */
  async function openPhoneFaults(colorScheme) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme });
    const phone = await context.newPage();
    phone.on("pageerror", (error) => errors.push(error.message));
    const shotPhone = async (name) => {
      if (!process.env.LITE_SCREENSHOTS) return;
      await phone.waitForTimeout(500);
      await phone.screenshot({ path: `${process.env.LITE_SCREENSHOTS}/${name}.png` });
    };
    await phone.goto(`http://127.0.0.1:${port}/`);
    const phoneHub = phone.frameLocator(".hub-frame");
    await phoneHub.locator(".connect-source").waitFor({ state: "attached" });
    const phoneFrame = phone.frames().find((frame) => frame.url().endsWith("hub.html"));
    await phoneHub.locator("body").press("Control+k");
    await phoneHub.locator(".connect-source").selectOption("mur");
    await phoneHub.locator(".connect-confirm").click();
    await phoneHub.locator(".connect-dialog-backdrop").waitFor({ state: "hidden" });
    await phoneFrame.waitForFunction(
      () => window.tabs.saveState().tabs.length === 11 && window.selection.getCurrentLiveTime() > 1
    );
    await phoneFrame.evaluate(() => {
      const tabs = window.tabs;
      // Track day carries a pack voltage limit that the mock always breaks
      tabs.close(tabs.tabList.findIndex((tab) => tab.title === "Track day"));
      tabs.setSelected(tabs.tabList.findIndex((tab) => tab.title === "Faults"));
      const key = "/ECU/FaultFlags";
      window.log.putNumber(key, window.selection.getCurrentLiveTime() - 0.2, 1 + 8 + 64);
      window.log.setMetadataString(
        key,
        JSON.stringify({
          dbcSignal: "ECU_FaultFlags",
          comment:
            "bit 0: Pump; Coolant pump not running; warning\nbit 3: HV overcurrent; HV overcurrent measured by the TTCS; shutdown"
        })
      );
      // A sample written here has no freshness from the source
      const fresh = window.session.liveStatus.getFieldFreshness.bind(window.session.liveStatus);
      window.session.liveStatus.getFieldFreshness = (other) => (other === key ? "online" : fresh(other));
    });
    const tile = phoneHub.locator('.trackside-tile[data-severity="critical"]:visible', { hasText: "ECU_FaultFlags" });
    await tile.waitFor();
    return { context, phone, phoneHub, phoneFrame, tile, shotPhone };
  }

  /** The strip and the Trackside tile grade each fault the same, and the all-tabs list is a left-aligned menu. */
  async function checkPhoneFaults() {
    const mode = process.env.LITE_COLOR_SCHEME === "dark" ? "dark" : "light";
    const { context, phone, phoneHub, tile, shotPhone } = await openPhoneFaults(mode);
    await phoneHub.locator(".trackside-alerts-summary").click();
    const graded = (items) => items.map((item) => [item.dataset.severity, item.textContent]);
    assert.deepEqual(await tile.locator("li").evaluateAll(graded), [
      ["warn", "Warning: Coolant pump not running"],
      ["critical", "HV overcurrent measured by the TTCS"],
      ["critical", "Bit 6 (0x40): no name in the DBC"]
    ]);
    assert.deepEqual(await phoneHub.locator(".trackside-alerts-detail li").evaluateAll(graded), [
      ["critical", "CriticalBit 6 (0x40): no name in the DBC"],
      ["warn", "WarningCoolant pump not running"]
    ]);
    await tile.scrollIntoViewIfNeeded();
    await shotPhone("phone_fault_grades");
    await phoneHub.getByRole("button", { name: "All tabs", exact: true }).click();
    const row = phone.locator(".popup-menu--item.menu-row").first();
    await row.waitFor();
    assert.equal(await row.evaluate((element) => getComputedStyle(element).textAlign), "left");
    await shotPhone("phone_all_tabs");
    await context.close();
  }

  /** The Outdoor color scheme applies from Preferences without a reload, persists, and turns off to the standard look. */
  async function checkColorScheme(mode) {
    const { context, phone, phoneHub, phoneFrame, tile, shotPhone } = await openPhoneFaults(mode);
    const colors = () =>
      phoneFrame.evaluate(() => ({
        scheme: document.documentElement.getAttribute("data-scheme"),
        workspace: getComputedStyle(document.body).backgroundColor,
        text: getComputedStyle(document.body).color
      }));
    const selectTab = (title) =>
      phoneFrame.evaluate((title) => {
        window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.title === title));
      }, title);
    const capture = async (look) => {
      await selectTab("Faults");
      await tile.scrollIntoViewIfNeeded();
      await shotPhone(`scheme_${mode}_${look}_faults`);
      await selectTab("HV voltage");
      await shotPhone(`scheme_${mode}_${look}_graph`);
      await phoneHub.locator("button.mobile-menu-toggle").click();
      await shotPhone(`scheme_${mode}_${look}_sidebar`);
      await phoneHub.locator(".mobile-drawer-backdrop").click({ position: { x: 360, y: 400 } });
    };
    const openPreferences = async () => {
      const menu = phoneHub.getByRole("button", { name: "App", exact: true });
      if (!(await menu.isVisible())) await phoneHub.locator("button.mobile-menu-toggle").click();
      await menu.click();
      await phone.getByText(/^Show Preferences/).click();
      // The popup shows its defaults, with dead buttons, until the page sends the saved values
      const popup = phone.frameLocator(".popup-frame");
      await popup.locator("body.lite").waitFor({ state: "attached" });
      return popup;
    };
    const choose = async (scheme) => {
      const popup = await openPreferences();
      await popup.locator("#colorScheme").selectOption(scheme);
      await shotPhone(`scheme_${mode}_preferences_${scheme}`);
      await popup.locator("#confirm").click();
      await phone.locator(".popup-frame").waitFor({ state: "hidden" });
      const backdrop = phoneHub.locator(".mobile-drawer-backdrop");
      if (await backdrop.isVisible()) await backdrop.click({ position: { x: 360, y: 400 } });
    };

    const standard = await colors();
    assert.equal(standard.scheme, null);
    assert.equal(standard.workspace, mode === "light" ? "rgb(255, 255, 255)" : "rgb(34, 34, 34)");
    await capture("standard");
    const standardSidebar = await phoneHub.locator("div.side-bar-background").isVisible();
    await phoneFrame.evaluate(() => (window.notReloaded = true));
    await choose("outdoor");
    const outdoor = await colors();
    assert.equal(outdoor.scheme, "outdoor");
    assert.equal(outdoor.workspace, mode === "light" ? "rgb(245, 242, 234)" : "rgb(57, 52, 68)");
    assert.equal(await phone.evaluate(() => document.documentElement.getAttribute("data-scheme")), "outdoor");
    assert.equal(await phoneFrame.evaluate(() => window.notReloaded), true, "Applied without a reload");
    // The desktop's sidebar backdrop stays away from the phone, where it would cover the footer and the tabs
    assert.equal(await phoneHub.locator("div.side-bar-background").isVisible(), standardSidebar);
    await capture("outdoor");
    await phoneHub.getByRole("button", { name: "All tabs", exact: true }).click();
    await phone.locator(".popup-menu--item.menu-row").first().waitFor();
    await shotPhone(`scheme_${mode}_outdoor_all_tabs`);

    await phone.reload();
    await phoneHub.locator(".connect-source").waitFor({ state: "attached" });
    const reloaded = phone.frames().find((frame) => frame.url().endsWith("hub.html"));
    await reloaded.waitForFunction(() => window.preferences?.colorScheme === "outdoor");
    assert.equal(await reloaded.evaluate(() => document.documentElement.getAttribute("data-scheme")), "outdoor");
    const popup = await openPreferences();
    assert.equal(await popup.locator("#colorScheme").inputValue(), "outdoor");
    await shotPhone(`scheme_${mode}_preferences_saved`);
    await popup.locator("#colorScheme").selectOption("standard");
    await popup.locator("#confirm").click();
    await reloaded.waitForFunction(() => !document.documentElement.hasAttribute("data-scheme"));
    await context.close();
  }

  /**
   * The Theme preference forces light or dark against the system from Preferences without a reload, persists, and
   * Auto follows the system again. Checked with both color schemes.
   */
  async function checkThemeChoice(system) {
    const forced = system === "light" ? "dark" : "light";
    const { context, phone, phoneHub, phoneFrame, tile, shotPhone } = await openPhoneFaults(system);
    const workspaces = {
      standard: { light: "rgb(255, 255, 255)", dark: "rgb(34, 34, 34)" },
      outdoor: { light: "rgb(245, 242, 234)", dark: "rgb(57, 52, 68)" }
    };
    const workspace = (frame) => frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const themeOf = (frame) => frame.evaluate(() => document.documentElement.getAttribute("data-theme"));
    const desktop = async () => {
      await phone.setViewportSize({ width: 1440, height: 900 });
      await phoneHub.locator("body.mobile-layout").waitFor({ state: "detached" });
    };
    const mobile = () => phone.setViewportSize({ width: 390, height: 844 });
    const selectTab = (frame, title) =>
      frame.evaluate((title) => {
        window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.title === title));
      }, title);
    const popup = phone.frameLocator(".popup-frame");
    const openPreferences = async () => {
      await phoneHub.locator("body").press("Control+Shift+,");
      await popup.locator("body.lite").waitFor({ state: "attached" });
    };
    const closePopup = async (button = "#exit") => {
      await popup.locator(button).click();
      await phone.locator(".popup-frame").waitFor({ state: "hidden" });
    };
    const choose = async (theme, scheme) => {
      await openPreferences();
      await popup.locator("#theme").selectOption(theme);
      await popup.locator("#colorScheme").selectOption(scheme);
      await closePopup("#confirm");
    };
    const capture = async (name, hubLocator, frame) => {
      await desktop();
      // The welcome page is a frame inside the hub, which only the desktop layout shows
      await frame.evaluate(() => window.tabs.setSelected(0));
      const welcome = hubLocator.frameLocator('iframe[src="welcome.html"]').locator("body");
      await welcome.getByRole("heading", { name: "mur-voir" }).waitFor();
      assert.equal(
        await welcome.evaluate((body) => getComputedStyle(body).backgroundColor),
        workspaces.standard[forced]
      );
      await selectTab(frame, "Faults");
      await tile.waitFor();
      await shotPhone(`${name}_trackside`);
      await selectTab(frame, "HV voltage");
      await shotPhone(`${name}_graph`);
      await openPreferences();
      await shotPhone(`${name}_preferences`);
      await closePopup();
      await hubLocator.getByText("File", { exact: true }).click();
      await phone.getByText("Download Runs…", { exact: true }).click();
      await popup.locator(".run").first().waitFor();
      await shotPhone(`${name}_download_runs`);
      await closePopup("button#exit");
      await mobile();
      await selectTab(frame, "Faults");
      await shotPhone(`${name}_phone_trackside`);
      await selectTab(frame, "HV voltage");
      await shotPhone(`${name}_phone_graph`);
    };

    await openPreferences();
    assert.deepEqual(await popup.locator("#theme option").allInnerTexts(), ["Auto", "Light", "Dark"]);
    assert.equal(await popup.locator("#theme").inputValue(), "system");
    await closePopup();
    assert.equal(await workspace(phoneFrame), workspaces.standard[system]);
    await phoneFrame.evaluate(() => (window.notReloaded = true));
    /** Every color scheme rule the browser has must match or not as the mode says, whatever the system is. */
    const wrongRules = (mode) =>
      phoneFrame.evaluate((mode) => {
        const wrong = [];
        const walk = (rules) => {
          for (const rule of rules) {
            if (rule.styleSheet) walk(rule.styleSheet.cssRules);
            const query = rule.media?.mediaText.match(/\(prefers-color-scheme: (dark|light)\)$/);
            if (query && matchMedia(rule.media.mediaText).matches !== (query[1] === mode)) {
              wrong.push(rule.media.mediaText);
            }
            if (rule.cssRules) walk(rule.cssRules);
          }
        };
        for (const sheet of document.styleSheets) walk(sheet.cssRules);
        return wrong;
      }, mode);

    for (const scheme of ["standard", "outdoor"]) {
      // Forcing the mode the system is already in changes nothing
      await choose(system, scheme);
      assert.equal(await workspace(phoneFrame), workspaces[scheme][system]);
      assert.deepEqual(await wrongRules(system), []);
      await choose(forced, scheme);
      assert.deepEqual(await wrongRules(forced), []);
      assert.equal(await workspace(phoneFrame), workspaces[scheme][forced]);
      assert.equal(await themeOf(phoneFrame), forced);
      assert.equal(await themeOf(phone), forced);
      assert.equal(await phoneFrame.evaluate(() => window.notReloaded), true, "Applied without a reload");
      await capture(`theme_system-${system}_forced-${forced}_${scheme}`, phoneHub, phoneFrame);
      await openPreferences();
      assert.equal(await themeOf(phone.frames().find((frame) => frame.url().endsWith("preferences.html"))), forced);
      await closePopup();
    }

    // The loading screen is already in the forced theme before the app's script runs
    const loading = await context.newPage();
    await loading.route("**/bundles/main.js", (route) => route.abort());
    await loading.goto(`http://127.0.0.1:${port}/`);
    assert.equal(
      await loading.evaluate(() => getComputedStyle(document.body).backgroundColor),
      workspaces.outdoor[forced]
    );
    await loading.close();
    await phone.reload();
    await phoneHub.locator(".connect-source").waitFor({ state: "attached" });
    const reloaded = phone.frames().find((frame) => frame.url().endsWith("hub.html"));
    await reloaded.waitForFunction((theme) => window.preferences?.theme === theme, forced);
    assert.equal(await themeOf(reloaded), forced);
    assert.equal(await workspace(reloaded), workspaces.outdoor[forced]);
    await choose(forced, "standard");
    assert.equal(await workspace(reloaded), workspaces.standard[forced]);
    await openPreferences();
    assert.equal(await popup.locator("#theme").inputValue(), forced);
    await closePopup();

    await choose("system", "standard");
    assert.equal(await themeOf(reloaded), null);
    assert.equal(await themeOf(phone), null);
    assert.equal(await workspace(reloaded), workspaces.standard[system]);
    await phone.emulateMedia({ colorScheme: forced });
    assert.equal(await workspace(reloaded), workspaces.standard[forced], "Auto follows the system");
    await context.close();
  }

  // Check that the live connection imports values. The default layout's ENNOID_CellVoltageMin tile
  // re-points from its cellular path to the mock's field by DBC signal name and subscribes to it.
  await frame
    .waitForFunction(() => {
      const key = window.log.getFieldKeys().find((key) => key.endsWith("/cell_voltage_min"));
      return key && window.log.getNumber(key, -Infinity, Infinity)?.values.some(Number.isFinite);
    })
    .catch(async (error) => {
      console.error(await frame.evaluate(() => ({ keys: window.log.getFieldKeys(), text: document.body.innerText })));
      throw error;
    });
  // The sidebar filters fields by text and live state, and a cleared filter shows them all again.
  // Every path starts with "vehicles", so this finds each speed field, including vehicle_speed.
  await hub.locator(".side-bar-search").fill("vehicle_speed");
  const filterTitle = hub.locator(".side-bar-title", { hasText: /^\d+ of \d+ · / });
  await filterTitle.waitFor();
  const [shown, total] = (await filterTitle.innerText())
    .match(/^(\d+) of (\d+)/)
    .slice(1)
    .map(Number);
  assert.ok(shown >= 1 && shown < total, `Filter shows ${shown} of ${total} fields`);
  assert.equal(await hub.locator(".field-item-container.filter-match").count(), shown);
  await hub.locator(".side-bar-live-filter").selectOption("not-live");
  await hub.locator(".side-bar-empty").waitFor();
  await hub.locator(".side-bar-live-filter").selectOption("all");
  await hub.locator(".side-bar-search").fill("");
  await hub.locator(".side-bar-title", { hasText: /^\d+ · / }).waitFor();
  const sidebarWidth = await frame.evaluate(() => window.sidebar.saveState().width);
  await hub.getByText("View", { exact: true }).click();
  await page.getByText(/^Toggle Sidebar/).click();
  await frame.waitForFunction(() => window.sidebar.saveState().width < 0);
  await shot("lite_sidebar_collapsed");
  const reopenSidebar = hub.getByRole("button", { name: "Show sidebar", exact: true });
  await reopenSidebar.click({ timeout: 3000 });
  await frame.waitForFunction((width) => window.sidebar.saveState().width === width, sidebarWidth);
  await reopenSidebar.waitFor({ state: "hidden" });
  // A browser with no saved layout opens with the bundled default layout.
  // The Cells tab keeps its default title, which saves as "".
  const defaultTitles = ["", "Track day", "", "Faults", "States", "HV voltage", "Accu temp and current"];
  const tabTitles = () => frame.evaluate(() => window.tabs.saveState().tabs.map((tab) => tab.title));
  assert.deepEqual((await tabTitles()).slice(0, defaultTitles.length), defaultTitles);
  assert.equal((await tabTitles()).length, 11);
  // A hidden tab's controls stay hidden (the Cells controls once showed on every tab).
  const shownHiddenControls = await frame.evaluate(
    () =>
      [...document.querySelectorAll(".controls-content > [hidden], .renderer-content > [hidden]")].filter(
        (e) => getComputedStyle(e).display !== "none"
      ).length
  );
  assert.equal(shownHiddenControls, 0, "a hidden tab's controls or view still shows");
  assert.ok(await frame.evaluate(() => window.tabs.saveState().tabs.some((tab) => tab.type === 1)));
  await frame.evaluate(() => window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === 1)));
  await hub.locator(".timeline").waitFor({ state: "hidden" });
  const axisMode = hub.locator(".lap-axis-mode:visible");
  for (const mode of ["lapTime", "distance", "time"]) {
    if (mode !== "time") assert.match(await axisMode.locator(`option[value="${mode}"]`).textContent(), /experimental/);
    await axisMode.selectOption(mode);
    assert.equal(await hub.locator(".timeline").isVisible(), false, `Line Graph uses its own timeline in ${mode} mode`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await hub.locator("body.mobile-layout").waitFor();
  await hub.locator(".timeline").waitFor({ state: "visible" });
  const phoneTimeline = await hub.locator(".timeline").boundingBox();
  const phoneLive = await hub.locator(".timeline-transport .live-button").boundingBox();
  assert.equal(phoneTimeline?.height, phoneLive?.height, "Phone timeline and the live status align");
  await frame.evaluate(() => window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === 1)));
  await hub.locator(".timeline").waitFor({ state: "hidden" });
  await hub.locator(".timeline-transport .live-button").waitFor({ state: "visible" });
  // Line Graph's controls share a padded footer directly above the tab strip.
  const [footer, measure, transport, tabStrip] = await Promise.all(
    [".timeline-transport", ".tab-section-measure:visible", ".timeline-transport .live-button", ".tab-strip"].map(
      (selector) => hub.locator(selector).boundingBox()
    )
  );
  assert.ok(Math.abs(footer.y + footer.height - tabStrip.y) <= 1, "Line Graph footer sits above the tabs");
  for (const button of [measure, transport]) {
    assert.ok(button.height >= 44, "Footer buttons keep a touch-sized target");
    assert.ok(button.y - footer.y >= 8 && footer.y + footer.height - button.y - button.height >= 8, "Footer padding");
  }
  await checkPhoneActions();
  await checkPhoneAddField();
  await checkPhoneFieldSearch();
  await checkPhoneSheetLayout();
  await checkPhoneSheetResize();
  await checkPhoneControlsButton();
  await checkStandaloneGeometry();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await hub.locator("body.mobile-layout").waitFor({ state: "detached" });
  await frame.evaluate(() => {
    if (!window.tabs.tabList.some((tab) => tab.type === 13)) window.tabs.addTab(13);
    window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === 13));
  });
  await hub.locator(".timeline").waitFor({ state: "visible" });
  await frame.evaluate(() => window.tabs.addTab(15));
  await hub.locator(".timeline").waitFor({ state: "hidden" });

  // A split tab shows its views side by side on desktop and as separate tabs on a phone.
  const beforeSplit = await frame.evaluate(() => window.tabs.saveState());
  const splitGrids = await frame.evaluate(() => {
    const tab = { title: "", controller: null, renderer: null, controlsHeight: 0 };
    const view = (type, controllerUUID, col) => ({
      ...tab,
      type,
      controllerUUID,
      grid: { id: "split", col, row: 0, colSpan: 1, rowSpan: 1 }
    });
    window.tabs.restoreState({
      selected: 1,
      tabs: [{ ...tab, type: 0, controllerUUID: "docs" }, view(15, "left", 0), view(1, "right", 1)],
      grids: [{ id: "split", columns: [0.5, 0.5], rows: [1], focused: "left", fullScreen: null }]
    });
    return window.tabs.saveState().grids;
  });
  const views = hub.locator(".renderer-content > .tab-section:visible");
  const labels = hub.locator(".tab-bar > .tab .tab-label");
  assert.equal(await views.count(), 2, "A split tab shows both views");
  assert.deepEqual(await labels.allTextContents(), ["", "Trackside | Line Graph"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await hub.locator("body.mobile-layout").waitFor();
  assert.equal(await views.count(), 1, "A phone shows one view");
  assert.deepEqual(await labels.allTextContents(), ["Trackside", "Line Graph"]);
  assert.deepEqual(await frame.evaluate(() => window.tabs.saveState().grids), splitGrids);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await hub.locator("body.mobile-layout").waitFor({ state: "detached" });
  assert.equal(await views.count(), 2, "The split comes back on desktop");
  await frame.evaluate((state) => window.tabs.restoreState(state), beforeSplit);
  await frame.evaluate(() => window.tabs.setSelected(window.tabs.tabList.findIndex((tab) => tab.type === 1)));
  await shot("lite_mur");

  await hub.getByText("File", { exact: true }).click();
  const downloading = page.waitForEvent("download");
  await page.getByText("Export Layout…", { exact: true }).click();
  const download = await downloading;
  const layoutPath = await download.path();
  await hub.getByText("File", { exact: true }).click();
  const layoutPicker = page.waitForEvent("filechooser");
  await page.getByText("Import Layout…", { exact: true }).click();
  await (await layoutPicker).setFiles(layoutPath);
  await page.waitForTimeout(500);
  assert.ok(await frame.evaluate(() => window.tabs.saveState().tabs.some((tab) => tab.type === 1)));

  // File > Add Track Day Layout adds the layout's tabs after the open ones.
  const beforeDefault = (await tabTitles()).length;
  await hub.getByText("File", { exact: true }).click();
  await page.getByText("Add Track Day Layout", { exact: true }).click();
  await frame.waitForFunction((count) => window.tabs.saveState().tabs.length === count + 10, beforeDefault);
  assert.equal((await tabTitles())[beforeDefault], "Track day");

  // Tabs that do not fit the title bar scroll, with a menu of them all, and the selected one stays in view.
  const selectedInView = () => {
    const bar = document.querySelector(".tab-bar").getBoundingClientRect();
    const tab = document.querySelector(".tab-selected").getBoundingClientRect();
    return tab.left >= bar.left - 1 && tab.right <= bar.right + 1;
  };
  await frame.evaluate(() => window.tabs.setSelected(window.tabs.saveState().tabs.length - 3));
  await frame.waitForFunction(selectedInView);
  await shot("lite_title_bar");
  await hub.getByRole("button", { name: "All tabs", exact: true }).click();
  const menuItem = page.getByText(/Track day$/).first();
  await menuItem.waitFor();
  await shot("lite_tab_menu");
  await menuItem.click();
  await frame.waitForFunction(() => {
    const { selected, tabs } = window.tabs.saveState();
    return tabs[selected].title === "Track day";
  });
  await frame.waitForFunction(selectedInView);

  // ?layout=default in a fresh browser loads the layout once and leaves the URL.
  const linkContext = await browser.newContext();
  const linkPage = await linkContext.newPage();
  linkPage.on("pageerror", (error) => errors.push(error.message));
  await linkPage.goto(`http://127.0.0.1:${port}/?layout=default`);
  await linkPage.frameLocator(".hub-frame").locator(".connect-source").waitFor({ state: "attached" });
  const linkFrame = linkPage.frames().find((frame) => frame.url().endsWith("hub.html"));
  await linkFrame.waitForFunction(() => window.tabs.saveState().tabs.some((tab) => tab.title === "Track day"));
  await linkPage.waitForTimeout(500);
  assert.equal(await linkFrame.evaluate(() => window.tabs.saveState().tabs.length), 11);
  assert.equal(new URL(linkPage.url()).searchParams.has("layout"), false);
  // Opening the link again in that browser, with its layout saved (plus a tab of its own), adds nothing.
  await linkFrame.evaluate(() => window.tabs.addTab(15));
  await linkPage.waitForFunction(() =>
    Object.keys(localStorage).some(
      (key) => key.endsWith("/state") && JSON.parse(localStorage.getItem(key)).tabs.tabs.length === 12
    )
  );
  await linkPage.goto(`http://127.0.0.1:${port}/?layout=default`);
  await linkPage.frameLocator(".hub-frame").locator(".connect-source").waitFor({ state: "attached" });
  const reopenedFrame = linkPage.frames().find((frame) => frame.url().endsWith("hub.html"));
  await reopenedFrame.waitForFunction(() => window.tabs.saveState().tabs.length === 12);
  await linkPage.waitForTimeout(500);
  assert.equal(await reopenedFrame.evaluate(() => window.tabs.saveState().tabs.length), 12);
  await linkContext.close();

  await checkPhoneFaults();
  await checkColorScheme("light");
  await checkColorScheme("dark");
  await checkThemeChoice("light");
  await checkThemeChoice("dark");

  // The hosted server forwards the archive API, including Range requests, to the backend.
  const archiveCheck = await frame.evaluate(async () => {
    const list = await fetch("/api/v1/archive/runs?vehicle=mur27&limit=1");
    const range = await fetch("/api/v1/archive/runs/pending_3/file?vehicle=mur27", {
      headers: { Range: "bytes=10-" }
    });
    return {
      list: list.status,
      version: (await list.json()).version,
      range: range.status,
      from: range.headers.get("content-range")
    };
  });
  assert.deepEqual([archiveCheck.list, archiveCheck.version, archiveCheck.range], [200, 1, 206]);
  assert.match(archiveCheck.from, /^bytes 10-/);

  // File > Download Runs… lists the mock archive's runs.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${port}` });
  await hub.getByText("File", { exact: true }).click();
  await page.getByText("Download Runs…", { exact: true }).click();
  const runsPopup = page.frameLocator(".popup-frame");
  const rows = runsPopup.locator(".run");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 13);
  const listText = await runsPopup.locator(".runs").innerText();
  for (const text of [
    "Live now",
    "Uploading, 11 of 18 min in",
    "Last 5 min still on the car",
    "Summary not built yet",
    "Parked at Test track pits",
    "tractive system on 2 min",
    "Brake pressure sensor ×2",
    "+1 more",
    "Not dated"
  ]) {
    assert.ok(listText.includes(text), `Download runs shows "${text}"`);
  }
  // Stock file list: an MF4 icon on every row, icon buttons in the control bar.
  assert.equal(await runsPopup.locator('.run img[src="../icons/mf4-icon.png"]').count(), 13);
  for (const id of ["open", "download", "copy-link", "exit"]) {
    assert.equal(await runsPopup.locator(`button#${id} > img`).count(), 1, `#${id} is an icon button`);
  }
  const downloadButton = runsPopup.locator("#download");
  const downloadTypes = runsPopup.locator("#download-types");
  const downloadMf4 = downloadTypes.getByRole("button", { name: "MF4", exact: true });
  const downloadCsv = downloadTypes.getByRole("button", { name: "CSV", exact: true });
  const downloadTable = downloadTypes.getByRole("button", { name: "CSV Table…" });
  assert.equal(await downloadButton.isEnabled(), false);
  await runsPopup.locator("select.filter").selectOption("parked");
  assert.equal(await rows.count(), 3);
  await runsPopup.locator("select.filter").selectOption("all");
  await shot("lite_runs", true);

  // One ticked run shows its faults in the footer.
  const faultRow = rows.filter({ has: runsPopup.locator(".more") });
  await faultRow.click();
  assert.match(await runsPopup.locator(".fault-list").innerText(), /IMD fault, shutdown circuit opened.*16:05, 16:09/s);
  assert.equal(await runsPopup.locator("button#open").isEnabled(), true);
  await shot("lite_runs_faults", true);
  await downloadButton.click();
  await downloadTypes.waitFor({ state: "visible" });
  assert.match(await downloadMf4.getAttribute("title"), /Original MF4 recording/);
  assert.match(await downloadCsv.getAttribute("title"), /One row per decoded signal sample/);
  assert.match(await downloadTable.getAttribute("title"), /One column per selected signal/);
  await shot("lite_runs_file_types", true);
  await downloadMf4.press("Escape");
  await downloadTypes.waitFor({ state: "hidden" });
  await runsPopup.locator("button#copy-link").click();
  await runsPopup.locator(".alert-text", { hasText: "Link copied" }).waitFor();
  const faultRunName = await faultRow.getAttribute("data-name");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `http://127.0.0.1:${port}/?vehicle=mur27&run=${faultRunName}`
  );

  // Choose CSV by keyboard while the hub keeps receiving live telemetry.
  const liveLog = await frame.evaluateHandle(() => window.log);
  await downloadButton.press("Enter");
  await downloadMf4.press("Tab");
  assert.equal(await downloadCsv.evaluate((button) => document.activeElement === button), true);
  const csvDownload = page.waitForEvent("download");
  await downloadCsv.press("Enter");
  const csv = await csvDownload;
  assert.equal(csv.suggestedFilename(), faultRunName + ".csv");
  const csvText = await readFile(await csv.path(), "utf8");
  assert.match(csvText, /^\uFEFFElapsed seconds from run start,Signal,Value,Unit\r\n/);
  const motorKey = "/vehicles/mur27/can0/inv_motorposition/inv_motorspeedrpm";
  const ecuKey = "/vehicles/mur27/can0/ecu_status/ecu_ecustate";
  const motorSpeeds = [1000, 2000, 3000, 4000].map((rpm) => rpm * ((2 * Math.PI) / 60));
  assert.match(csvText, new RegExp(`\r\n2,${ecuKey},Init,\r\n`));
  assert.deepEqual(
    csvText.split("\r\n").filter((line) => line.includes(`,${motorKey},`)),
    motorSpeeds.map((speed, index) => `${index / 2},${motorKey},${speed},rad/s`)
  );
  await runsPopup.locator(".job.done", { hasText: faultRunName + ".csv" }).waitFor();
  await shot("lite_runs_csv_done", true);
  await runsPopup.locator(".scrim").waitFor({ state: "hidden" });
  assert.equal(await frame.evaluate((log) => window.log === log, liveLog), true);
  assert.equal(new URL(page.url()).searchParams.has("run"), false);
  await liveLog.dispose();

  // A bad MF4 produces a retryable error. Retry fetches and decodes a corrected binary log.
  const runFile = `**/api/v1/archive/runs/${faultRunName}/file?*`;
  await page.route(runFile, (route) => route.fulfill({ body: "Invalid MF4" }), { times: 1 });
  await downloadButton.click();
  await downloadCsv.click();
  await runsPopup.locator(".job.failed", { hasText: "Not an ASAM MDF file" }).waitFor();
  await page.route(runFile, (route) => route.fulfill({ path: "test/fixtures/mf4/decoded-2.mf4" }), { times: 1 });
  const retryDownload = page.waitForEvent("download");
  await downloadButton.click();
  await downloadCsv.click();
  const retryText = await readFile(await (await retryDownload).path(), "utf8");
  assert.match(retryText, /\r\n0,Vehicle\/Signed,-12,A\r\n/);
  assert.match(retryText, /\r\n1.5,Vehicle\/Speed,40,m\/s\r\n/);
  assert.deepEqual(
    retryText.split("\r\n").filter((line) => line.includes(",Vehicle/State,")),
    ["0,Vehicle/State,Idle,", "0.5,Vehicle/State,Drive,", "1.5,Vehicle/State,Idle,"]
  );

  // The original CAN fixture has motor samples at 0.5 s intervals and ECU samples starting later.
  const tableDialog = runsPopup.getByRole("dialog", { name: "CSV Table" });
  await downloadButton.click();
  await downloadTable.click();
  await tableDialog.getByRole("searchbox").press("Escape");
  await tableDialog.waitFor({ state: "hidden" });
  await downloadButton.click();
  await downloadTable.click();
  const tableSearch = tableDialog.getByRole("searchbox");
  const tableSubmit = tableDialog.getByRole("button", { name: "Download CSV" });
  assert.equal(await tableSubmit.isEnabled(), false);
  assert.match(await tableSubmit.getAttribute("title"), /one row per recorded sample time/);
  const tableInterval = tableDialog.getByLabel("Interval (ms)", { exact: true });
  const tableFixed = tableDialog.getByRole("checkbox", { name: "Fixed interval" });
  assert.equal(await tableInterval.isEnabled(), false);
  await tableSearch.fill("motor speed");
  assert.match(await tableDialog.getByRole("status").innerText(), /No matching signals/);
  await tableSearch.fill("ecu_ecustate");
  await tableDialog.getByRole("checkbox", { name: /ecu_ecustate\/raw/ }).check();
  await tableSearch.fill("inv_motorspeedrpm");
  await tableDialog.getByRole("checkbox", { name: /inv_motorspeedrpm/ }).check();
  assert.match(await tableDialog.getByRole("status").innerText(), /2 selected/);
  await tableSearch.clear();
  await tableDialog.getByRole("checkbox", { name: /inv_motorspeedrpm/ }).scrollIntoViewIfNeeded();
  await shot("lite_csv_table_changes", true);
  await tableFixed.check();
  await tableInterval.fill("250");
  assert.match(await tableSubmit.getAttribute("title"), /one row per sampling interval/);
  await shot("lite_csv_table_options", true);
  const tableDownload = page.waitForEvent("download");
  await tableSubmit.click();
  const table = await tableDownload;
  assert.equal(table.suggestedFilename(), faultRunName + "-table.csv");
  const tableText = await readFile(await table.path(), "utf8");
  const tableRows = tableText.trimEnd().split("\r\n");
  assert.equal(tableRows[0].split(",")[2], `${motorKey} (rad/s)`);
  assert.ok(tableRows[0].split(",")[1].startsWith(ecuKey + "/raw"));
  assert.deepEqual(
    tableRows.slice(1, 5),
    [0, 0.25, 0.5, 0.75].map((time) => `${time},,${motorSpeeds[Math.floor(time * 2)]}`)
  );
  assert.ok(tableRows.includes(`2,0,${motorSpeeds[3]}`), "ECU samples appear on the grid after their first frame");
  await runsPopup.locator(".job.done", { hasText: faultRunName + "-table.csv" }).waitFor();
  await shot("lite_csv_table_done", true);

  // With Fixed interval off, the table uses the selected signal's recorded timestamps.
  await downloadButton.click();
  await downloadTable.click();
  await tableSearch.fill("inv_motorspeedrpm");
  await tableDialog.getByRole("checkbox", { name: /inv_motorspeedrpm/ }).check();
  const changesDownload = page.waitForEvent("download");
  await tableSubmit.click();
  const changes = await readFile(await (await changesDownload).path(), "utf8");
  assert.deepEqual(changes.trimEnd().split("\r\n"), [
    `\uFEFFElapsed seconds from run start,${motorKey} (rad/s)`,
    ...motorSpeeds.map((speed, index) => `${index / 2},${speed}`)
  ]);

  // Download takes any number of runs, one MF4 each; the uploading run answers 202 first.
  const uploadingRow = rows.filter({ hasText: "Uploading, 11 of 18 min in" });
  await uploadingRow.click();
  // With several ticked, Open takes the most recent; Copy link still needs exactly one.
  assert.equal(await runsPopup.locator("button#open").isEnabled(), true);
  assert.match(
    await runsPopup.locator("button#open").getAttribute("title"),
    /^Open the most recent ticked run, .*14:55$/
  );
  assert.equal(await runsPopup.locator("button#copy-link").isEnabled(), false);
  await downloadButton.click();
  assert.equal(await downloadCsv.isEnabled(), false);
  assert.equal(await downloadTable.isEnabled(), false);
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  await downloadMf4.click();
  await runsPopup.locator(".job.done", { hasText: "Downloaded 2 runs to Downloads" }).waitFor();
  const expectedFiles = [faultRunName, await uploadingRow.getAttribute("data-name")].map((name) => name + ".mf4");
  assert.deepEqual(downloads.map((download) => download.suggestedFilename()).sort(), expectedFiles.sort());
  const mf4 = await readFile(await downloads[0].path());
  assert.deepEqual(mf4, await readFile("test/fixtures/mf4/archive-run.mf4"));

  // Opening over live telemetry asks first. Stop live and open replaces the log with the run.
  const openRow = rows.filter({ hasText: "13:20" });
  const runName = await openRow.getAttribute("data-name");
  await openRow.dblclick();
  await runsPopup
    .locator(".scrim")
    .waitFor({ state: "visible", timeout: 3000 })
    .catch(async (error) => {
      console.error(await runsPopup.locator("body").innerText(), await frame.evaluate(() => document.title));
      throw error;
    });
  assert.deepEqual(await runsPopup.locator(".scrim .dialog-buttons button").allInnerTexts(), [
    "Cancel",
    "Stop live and open",
    "Open in new tab"
  ]);
  await shot("lite_runs_live", true);
  await runsPopup.locator('[data-choice="replace"]').click();
  await page.locator(".popup-frame").waitFor({ state: "hidden" });
  await frame.waitForFunction(() => window.log.getFieldKeys().some((key) => key.includes("inv_motorposition")));
  // The run file carries bus 0's DBC snapshots; the inverter fields keep their keys and say which DBC decoded them.
  const inverterDbc = await frame.evaluate(
    () =>
      JSON.parse(window.log.getMetadataString("/vehicles/mur27/can0/inv_motorposition/inv_motorspeedrpm") || "{}").dbc
  );
  assert.equal(inverterDbc, "bus0_Cascadia_PM100DZ.dbc", "Decoded with the run's attached DBC");
  await page.waitForFunction((name) => new URL(location.href).searchParams.get("run") === name, runName);
  await shot("lite_run_open");
  await hub.locator(".copy-run-link").click();
  await hub.locator('.copy-run-link img[src="symbols/check.svg"]').waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `http://127.0.0.1:${port}/?vehicle=mur27&run=${runName}`
  );

  // A ?run= link opens that run in a fresh browser and keeps the parameters. Hosted Lite starts live
  // data on load, but not while a link opens: live data must never replace the linked run.
  const runContext = await browser.newContext();
  const runPage = await runContext.newPage();
  runPage.on("pageerror", (error) => errors.push(error.message));
  const runSockets = [];
  runPage.on("websocket", (socket) => runSockets.push(socket.url()));
  // A legacy link without ?vehicle= means the default vehicle.
  await runPage.goto(`http://127.0.0.1:${port}/?run=${runName}`);
  await runPage
    .locator(".popup-frame")
    .waitFor({ state: "hidden", timeout: 20000 })
    // The checks below fail with a better message.
    .catch(() => {});
  const runFrame = () => runPage.frames().find((frame) => frame.url().endsWith("hub.html"));
  await runPage.waitForFunction(() => document.querySelector(".hub-frame").contentWindow.window.log !== undefined);
  await runFrame().waitForFunction(() => window.log.getFieldKeys().some((key) => key.includes("inv_motorposition")));
  assert.equal(new URL(runPage.url()).searchParams.get("run"), runName);
  assert.equal(new URL(runPage.url()).searchParams.get("vehicle"), "mur27");
  await runPage.frameLocator(".hub-frame").locator(".copy-run-link").waitFor({ state: "visible" });
  await runPage.waitForTimeout(1500); // time for a late live auto-start to show up
  assert.deepEqual(runSockets, [], "No live connection while a ?run= link opens");
  await runFrame().waitForFunction(() => window.log.getFieldKeys().some((key) => key.includes("inv_motorposition")));
  assert.equal(new URL(runPage.url()).searchParams.get("run"), runName, "The linked run is still open");

  // With no live data arriving, Open opens straight away without asking.
  await runPage.frameLocator(".hub-frame").getByText("File", { exact: true }).click();
  await runPage.getByText("Download Runs…", { exact: true }).click();
  const linkPopup = runPage.frameLocator(".popup-frame");
  const otherRow = linkPopup.locator(".run").filter({ hasText: "Uploading, 11 of 18 min in" });
  const otherName = await otherRow.getAttribute("data-name");
  await otherRow.dblclick();
  await runPage.locator(".popup-frame").waitFor({ state: "hidden" });
  assert.equal(
    await linkPopup
      .locator(".scrim")
      .isVisible()
      .catch(() => false),
    false
  );
  await runPage.waitForFunction((name) => new URL(location.href).searchParams.get("run") === name, otherName);
  await runContext.close();

  const picking = page.waitForEvent("filechooser");
  await hub.locator("body").press("Control+Shift+o");
  const picker = await picking;
  await picker.setFiles({
    name: "smoke.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Timestamp,lap_count,vehicle_speed\n" +
        Array.from({ length: 171 }, (_, i) => `${i / 2},${Math.floor(i / 40)},10\n`).join("")
    )
  });
  await frame.waitForFunction(() => window.log.getFieldKeys().some((key) => key.endsWith("lap_count")));
  await frame.evaluate(() => {
    const tabs = window.tabs;
    tabs.addTab(4);
    for (let index = tabs.tabList.length - 1; index > 0; index--) {
      if (tabs.tabList[index].type !== 4) tabs.close(index);
    }
    tabs.setSelected(tabs.tabList.findIndex((tab) => tab.type === 4));
    const fields = ["lap_count", "vehicle_speed"].map((name) =>
      window.log.getFieldKeys().find((key) => key.endsWith(name))
    );
    tabs.tabList[tabs.getSelectedTab()].controller.restoreState(fields);
  });
  await frame.waitForFunction(() => window.log.getNumber("Laps/Number", -Infinity, Infinity)?.values.at(-1) === 4);
  assert.deepEqual(await frame.evaluate(() => window.tabs.timeline.bandSupplier()), []);
  assert.deepEqual(errors, [], "Browser errors");

  // Exercise the same TLS termination used by the hosted dashboard.
  tlsDirectory = await mkdtemp(path.join(os.tmpdir(), "mur-voir-lite-tls-"));
  const key = path.join(tlsDirectory, "key.pem");
  const cert = path.join(tlsDirectory, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      key,
      "-out",
      cert
    ],
    { stdio: "ignore" }
  );
  tlsProxy = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const upstream = http.request(
      { hostname: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      }
    );
    upstream.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  tlsProxy.on("upgrade", (req, socket, head) => {
    const peer = net.connect(port, "127.0.0.1", () => {
      peer.write(
        `${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.reduce(
          (lines, value, i) => lines + value + (i % 2 ? "\r\n" : ": "),
          ""
        )}\r\n`
      );
      if (head.length) peer.write(head);
      socket.pipe(peer).pipe(socket);
    });
    peer.on("error", () => socket.destroy());
    socket.on("error", () => peer.destroy());
    socket.on("close", () => peer.destroy());
  });
  tlsProxy.listen(0, "127.0.0.1");
  await once(tlsProxy, "listening");
  const secureOrigin = `https://127.0.0.1:${tlsProxy.address().port}`;
  const securePage = await browser.newPage({ ignoreHTTPSErrors: true });
  const secureErrors = [];
  const sockets = [];
  securePage.on("pageerror", (error) => secureErrors.push(error.message));
  securePage.on("console", (message) => {
    if (message.type() === "error") secureErrors.push(message.text());
  });
  securePage.on("websocket", (socket) => sockets.push(socket.url()));
  await securePage.goto(secureOrigin);
  const secureHub = securePage.frameLocator(".hub-frame");
  await secureHub.locator(".connect-source").waitFor({ state: "attached" });
  await secureHub.locator("body").press("Control+k");
  await secureHub.locator(".connect-source").selectOption("mur");
  assert.equal(await secureHub.locator(".connect-address").inputValue(), secureOrigin);
  await secureHub.locator(".connect-confirm").click();
  await secureHub.locator(".connect-dialog-backdrop").waitFor({ state: "hidden" });
  const secureFrame = securePage.frames().find((frame) => frame.url().endsWith("hub.html"));
  await secureFrame.waitForFunction(() => {
    const key = window.log.getFieldKeys().find((key) => key.endsWith("/cell_voltage_min"));
    return key && window.log.getNumber(key, -Infinity, Infinity)?.values.some(Number.isFinite);
  });
  const secureFetch = await secureFrame.evaluate(async () => {
    const response = await fetch("/api/v1/catalogue");
    return { status: response.status, signals: (await response.json()).signals.length };
  });
  assert.equal(secureFetch.status, 200);
  assert.ok(secureFetch.signals > 0);
  assert.ok(sockets.includes(secureOrigin.replace("https:", "wss:") + "/api/v1/live"));
  if (currentRun) {
    await securePage.setViewportSize({ width: 390, height: 844 });
    await secureHub.locator("body.mobile-layout").waitFor();
    await secureFrame.evaluate(() => {
      const index = window.tabs.tabList.findIndex((tab) => tab.controller.UUID === "defaultview6");
      window.tabs.setSelected(index);
    });
    const graph = await secureFrame.waitForFunction(() => {
      const tabs = window.tabs.saveState().tabs;
      const controller = tabs.find(({ controllerUUID }) => controllerUUID === "defaultview6").controller;
      const keys = [...controller.leftSources, ...controller.rightSources]
        .filter(({ visible, logKey }) => visible && window.log.getField(logKey))
        .map(({ logKey }) => logKey);
      return keys[0]?.endsWith("/motor_speed") && keys.length > 1 ? keys : null;
    });
    const graphPaths = await graph.jsonValue();
    const first = await secureFrame.waitForFunction((keys) => {
      const [start, end] = window.log.getTimestampRange();
      if (end - start < 1800) return null;
      const seconds = window.log.getNumber(keys[0], -Infinity, Infinity)?.timestamps;
      if (!seconds?.length) return null;
      return { start, end, firstSample: seconds[0] };
    }, graphPaths);
    const { start, end, firstSample } = await first.jsonValue();
    assert.ok(firstSample >= end - 310, "Connecting leaves old history unloaded");
    const batches = [];
    securePage.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname === "/api/v1/history" && url.searchParams.has("paths")) batches.push(response);
    });
    const setRange = async (lo, hi) => {
      const replying = securePage.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/v1/history" && url.searchParams.has("paths");
      });
      await secureFrame.evaluate(
        ([from, to]) => {
          window.selection.unlock();
          window.selection.setTimelineRange([from, to], false);
          window.selection.setSelectedTime((from + to) / 2);
        },
        [lo, hi]
      );
      const response = await replying;
      assert.equal(response.status(), 200);
      return response;
    };
    const wide = await setRange(start, end);
    const query = new URL(wide.url()).searchParams;
    assert.ok(Number(query.get("max_points")) <= 2000, "Phone history request is bounded");
    for (const key of graphPaths) assert.ok(query.get("paths")?.split(",").includes(key.slice(1)));
    assert.ok(
      (await wide.json()).results.some(({ downsampled }) => downsampled),
      "Wide history is downsampled"
    );
    const center = start + 120;
    const countAt = (args) => {
      const [key, lo, hi] = args;
      return window.log.getNumber(key, lo, hi)?.timestamps.filter((t) => t >= lo && t <= hi).length ?? 0;
    };
    const probe = [graphPaths[0], center, center + 10];
    await secureFrame.waitForFunction(
      ([key, old]) => window.log.getNumber(key, -Infinity, Infinity)?.timestamps[0] < old,
      [graphPaths[0], center]
    );
    const coarseCount = await secureFrame.evaluate(countAt, probe);
    assert.equal(batches.length, 1, "One batch for the wide viewport");
    const narrow = await setRange(center, center + 10);
    const refined = (await narrow.json()).results.find(({ path }) => path === graphPaths[0].slice(1));
    assert.equal(refined?.downsampled, false, "Zoom fetches full-rate data");
    const detailCount = await secureFrame.waitForFunction(
      ([key, lo, hi, coarse]) => {
        const timestamps = window.log.getNumber(key, lo, hi)?.timestamps;
        return (timestamps?.filter((t) => t >= lo && t <= hi).length ?? 0) > coarse;
      },
      [...probe, coarseCount]
    );
    await detailCount.dispose();
    assert.equal(batches.length, 2, "One batch for each viewport");
    if (process.env.LITE_SCREENSHOTS) {
      await securePage.screenshot({ path: process.env.LITE_SCREENSHOTS + "/phone_current_run.png" });
    }
    console.log("Lite phone current-run history passed: five-minute connect, batched overview, full-rate zoom.");
  }
  assert.deepEqual(secureErrors, [], "HTTPS browser errors");
  console.log(
    "Lite smoke passed: same-host MUR HTTP/WS and HTTPS/WSS, live value, sidebar filter, graph, shared timeline, experimental lap modes, layout download/upload, default layout on first open, from the menu and from ?layout=, phone fault grades, Outdoor color scheme, forced light and dark theme, Download runs (list, filters, faults, 202, downloads, CSV file type and retry, open over live, open without live, attached DBCs, links, ?run= without live auto-start), CSV picker."
  );
} finally {
  await browser?.close();
  tlsProxy?.closeAllConnections();
  if (tlsProxy) await new Promise((resolve) => tlsProxy.close(resolve));
  if (tlsDirectory) await rm(tlsDirectory, { recursive: true, force: true });
  for (const child of children.reverse()) if (child.exitCode === null) child.kill("SIGTERM");
  await Promise.all(children.filter((child) => child.exitCode === null).map((child) => once(child, "exit")));
}
