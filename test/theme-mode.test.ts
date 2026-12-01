// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { DEFAULT_PREFS, mergePreferences } from "../src/shared/Preferences";
import { applyThemeMode, isDarkMode, themeModeOf } from "../src/shared/ThemeMode";

const DARK = "(prefers-color-scheme: dark)";
const LIGHT = "(prefers-color-scheme: light)";

/** A document with the stylesheet shapes the app uses: plain rules, nested rules, an @import and a frame. */
function fakeDocument(frames: any[] = []) {
  const attributes = new Map<string, string>();
  const media = (mediaText: string) => ({ media: { mediaText }, cssRules: [] });
  const rules = {
    dark: media(DARK),
    light: media(LIGHT),
    narrow: media("(max-width: 767px)"),
    nested: media(DARK),
    imported: media(DARK)
  };
  return {
    rules,
    styleSheets: [
      {
        cssRules: [
          { styleSheet: { cssRules: [rules.imported] }, media: { mediaText: "" } },
          rules.dark,
          rules.light,
          rules.narrow,
          { cssRules: [rules.nested] }
        ]
      }
    ],
    querySelectorAll: () => frames.map((contentDocument) => ({ contentDocument })),
    documentElement: {
      getAttribute: (name: string) => attributes.get(name) ?? null,
      hasAttribute: (name: string) => attributes.has(name),
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name)
    }
  };
}

test("the theme preference defaults to the system and ignores unknown values", () => {
  assert.equal(DEFAULT_PREFS.theme, "system");
  const prefs = { ...DEFAULT_PREFS };
  mergePreferences(prefs, { theme: "dark" });
  mergePreferences(prefs, { theme: "neon" });
  assert.equal(prefs.theme, "dark");
  mergePreferences(prefs, { theme: "system" });
  assert.equal(prefs.theme, "system");
});

test("a forced theme switches the color scheme rules, and Auto restores them", () => {
  const frame = fakeDocument();
  const doc = fakeDocument([frame]);
  const texts = (target: typeof doc) => Object.values(target.rules).map((rule) => rule.media.mediaText);
  const original = texts(doc);
  const on = (query: string) => `all, ${query}`;
  const off = (query: string) => `${query === DARK ? LIGHT : DARK} and ${query}`;

  applyThemeMode("dark", doc as any);
  assert.deepEqual(texts(doc), [on(DARK), off(LIGHT), "(max-width: 767px)", on(DARK), on(DARK)]);
  assert.deepEqual(texts(frame), texts(doc));
  assert.equal(themeModeOf(frame as any), "dark");

  applyThemeMode("light", doc as any);
  assert.deepEqual(texts(doc), [off(DARK), on(LIGHT), "(max-width: 767px)", off(DARK), off(DARK)]);
  assert.equal(themeModeOf(doc as any), "light");

  applyThemeMode("system", doc as any);
  assert.deepEqual(texts(doc), original);
  assert.deepEqual(texts(frame), original);
  assert.equal(themeModeOf(frame as any), "system");
});

test("isDarkMode follows the system unless a theme is forced", () => {
  const globals = globalThis as any;
  const before = { window: globals.window, document: globals.document };
  let systemDark = false;
  globals.window = {
    matchMedia: () => ({
      get matches() {
        return systemDark;
      }
    })
  };
  const doc = fakeDocument();
  globals.document = doc;
  try {
    assert.equal(isDarkMode(), false);
    systemDark = true;
    assert.equal(isDarkMode(), true);
    applyThemeMode("light", doc as any);
    assert.equal(isDarkMode(), false);
    systemDark = false;
    applyThemeMode("dark", doc as any);
    assert.equal(isDarkMode(), true);
    applyThemeMode("system", doc as any);
    assert.equal(isDarkMode(), false);
  } finally {
    globals.window = before.window;
    globals.document = before.document;
  }
});

test("every color scheme query is one a forced theme can switch", () => {
  const files = [
    ...fs
      .readdirSync("www")
      .filter((name) => /\.(css|html)$/.test(name))
      .map((name) => `www/${name}`),
    "lite/static/index.html",
    "lite/static/popups.css"
  ];
  const other = files.flatMap((file) =>
    [...fs.readFileSync(file, "utf8").matchAll(/@media([^{]*prefers-color-scheme[^{]*)\{/g)]
      .filter(([, query]) => !/^\(prefers-color-scheme: (dark|light)\)$/.test(query.trim()))
      .map(([, query]) => `${file}: ${query.trim()}`)
  );
  assert.deepEqual(other, []);
});
