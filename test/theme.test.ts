// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { applyColorScheme, themeColor } from "../src/shared/ColorScheme";
import { ensureThemeContrast, GraphColors } from "../src/shared/Colors";
import { contrastRatio } from "../src/shared/Contrast";
import { DEFAULT_PREFS, mergePreferences } from "../src/shared/Preferences";

const css = fs.readFileSync("www/theme-outdoor.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The stylesheet's custom properties for one mode, with var() references followed. */
function tokens(dark: boolean): (name: string) => string {
  const declared = new Map<string, string>();
  const darkBlocks = [...css.matchAll(/@media \(prefers-color-scheme: dark\) \{([\s\S]*?\n)\}/g)];
  const light = css.replace(/@media \(prefers-color-scheme: (?:dark|light)\) \{[\s\S]*?\n\}/g, "");
  for (const source of [light, ...(dark ? darkBlocks.map((match) => match[1]) : [])]) {
    for (const [, selector, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      // The color tokens, not the ones scoped to a popup or a tab
      if (!/^\s*(:root|:root\[data-scheme="outdoor"\])\s*(,|$)/.test(selector)) continue;
      for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) declared.set(name, value.trim());
    }
  }
  const resolve = (name: string): string => {
    const value = declared.get(name);
    assert.ok(value, `${name} is not defined`);
    const reference = value.match(/^var\((--[\w-]+)\)$/);
    return reference ? resolve(reference[1]) : value;
  };
  return resolve;
}

/** color-mix(in srgb, color share, base), as the stylesheets tint status backgrounds. */
function mix(color: string, base: string, share: number): string {
  const channel = (hex: string, start: number) => parseInt(hex.slice(start, start + 2), 16);
  return (
    "#" +
    [1, 3, 5]
      .map((start) => Math.round(channel(color, start) * share + channel(base, start) * (1 - share)))
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")
  );
}

/** Every text and border pair the outdoor scheme draws, with the ratio it needs. */
export function contrastPairs(dark: boolean) {
  const token = tokens(dark);
  const surfaces = ["workspace", "panel", "raised"].map((name) => [name, token(`--surface-${name}`)] as const);
  const pairs: { pair: string; ratio: number; needed: number }[] = [];
  const add = (pair: string, foreground: string, background: string, needed: number) =>
    pairs.push({ pair, ratio: contrastRatio(foreground, background), needed });

  for (const [name, surface] of [...surfaces, ["accent soft", token("--accent-soft")] as const]) {
    for (const text of ["--text-primary", "--text-secondary", "--status-critical", "--status-warn"]) {
      add(`${text.slice(2)} on ${name}`, token(text), surface, 4.5);
    }
  }
  for (const [name, surface] of surfaces) {
    add(`accent on ${name}`, token("--accent"), surface, 4.5);
    add(`status-live on ${name}`, token("--status-live"), surface, 4.5);
    add(`border-edge on ${name}`, token("--border-edge"), surface, 3);
    for (const { display } of GraphColors) {
      add(`trace ${display} on ${name}`, token("--trace-" + display.toLowerCase()), surface, 3);
    }
  }
  add("on-accent on accent", token("--on-accent"), token("--accent"), 4.5);

  const panel = token("--surface-panel");
  for (const status of ["critical", "warn"]) {
    // Trackside tiles (11%), and the phone's tiles and fault strip (12% and 14%)
    for (const share of [0.11, 0.12, 0.14]) {
      const tint = mix(token(`--status-${status}`), panel, share);
      // A warning bit shows in the warning color inside an alarm tile
      const texts = status === "critical" ? ["critical", "warn"] : ["warn"];
      for (const text of texts)
        add(`${text} on ${Math.round(share * 100)}% ${status} tint`, token(`--status-${text}`), tint, 4.5);
    }
  }
  // The live status button tints its own color, up to 20% over the title bar
  for (const status of ["live", "warn", "critical"]) {
    const color = token(`--status-${status}`);
    add(`${status} on its 20% live button`, color, mix(color, token("--surface-workspace"), 0.2), 4.5);
  }
  return pairs;
}

for (const dark of [false, true]) {
  const name = dark ? "Slate Dark" : "Daylight";

  test(`${name} text and borders meet their contrast`, () => {
    const failing = contrastPairs(dark).filter(({ ratio, needed }) => ratio < needed);
    assert.deepEqual(
      failing.map(({ pair, ratio, needed }) => `${pair}: ${ratio.toFixed(2)} < ${needed}`),
      []
    );
  });

  test(`${name} trace colors stay apart`, () => {
    const token = tokens(dark);
    const lab = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((start) => {
        const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
        return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
      });
      const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
      const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
      const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
      return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
    };
    const traces = GraphColors.map(({ display }) => ({ display, lab: lab(token("--trace-" + display.toLowerCase())) }));
    const close = traces.flatMap((first, i) =>
      traces.slice(i + 1).flatMap((second) => {
        const distance = Math.hypot(...first.lab.map((value, j) => value - second.lab[j]));
        return distance < 20 ? [`${first.display} and ${second.display}: ${distance.toFixed(1)}`] : [];
      })
    );
    assert.deepEqual(close, []);
  });
}

test("the color scheme preference defaults to standard and ignores unknown values", () => {
  assert.equal(DEFAULT_PREFS.colorScheme, "standard");
  const prefs = { ...DEFAULT_PREFS };
  mergePreferences(prefs, { colorScheme: "outdoor" });
  assert.equal(prefs.colorScheme, "outdoor");
  mergePreferences(prefs, { colorScheme: "neon" });
  mergePreferences(prefs, { theme: "dark" });
  assert.equal(prefs.colorScheme, "outdoor");
  mergePreferences(prefs, { colorScheme: "standard" });
  assert.equal(prefs.colorScheme, "standard");
});

test("canvas and trace colors come from the stylesheet only with the outdoor scheme", () => {
  const globals = globalThis as any;
  const before = { window: globals.window, document: globals.document, style: globals.getComputedStyle };
  const attributes = new Map<string, string>();
  let dark = false;
  globals.window = {
    matchMedia: () => ({
      get matches() {
        return dark;
      }
    })
  };
  globals.document = {
    documentElement: {
      getAttribute: (name: string) => attributes.get(name) ?? null,
      hasAttribute: (name: string) => attributes.has(name),
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name)
    }
  };
  globals.getComputedStyle = () => ({
    getPropertyValue: (name: string) => (dark ? "" : " " + tokens(false)(name))
  });
  try {
    const stock = ensureThemeContrast("#af2437", false);
    assert.equal(themeColor("--canvas-ink", "#222"), "#222");

    applyColorScheme("outdoor");
    assert.equal(attributes.get("data-scheme"), "outdoor");
    assert.equal(themeColor("--canvas-ink", "#222"), "#182332");
    assert.equal(ensureThemeContrast("#af2437", false), tokens(false)("--trace-red"));
    assert.equal(ensureThemeContrast("#AF2437", false), tokens(false)("--trace-red"));
    // Another color keeps its hue and only has to show against the surfaces
    const custom = ensureThemeContrast("#ffff00", false);
    assert.ok(contrastRatio(custom, tokens(false)("--trace-background")) >= 3, custom);

    applyColorScheme("standard");
    assert.equal(attributes.size, 0);
    assert.equal(ensureThemeContrast("#af2437", false), stock);
    assert.equal(themeColor("--canvas-ink", "#222"), "#222");
  } finally {
    globals.window = before.window;
    globals.document = before.document;
    globals.getComputedStyle = before.style;
  }
});
