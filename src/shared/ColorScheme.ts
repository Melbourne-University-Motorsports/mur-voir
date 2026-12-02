// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { isDarkMode } from "./ThemeMode";

/**
 * "standard" is the stock look. "outdoor" is for reading in sunlight: Daylight in light mode and Slate Dark in dark
 * mode. www/theme-outdoor.css holds every outdoor colour, under `data-scheme="outdoor"` on the root element.
 */
export type ColorScheme = "standard" | "outdoor";

const ATTRIBUTE = "data-scheme";

export function applyColorScheme(scheme: ColorScheme, doc: Document = document) {
  const root = doc.documentElement;
  if (scheme === "outdoor") {
    if (root.getAttribute(ATTRIBUTE) !== "outdoor") root.setAttribute(ATTRIBUTE, "outdoor");
  } else if (root.hasAttribute(ATTRIBUTE)) {
    root.removeAttribute(ATTRIBUTE);
  }
}

export function isOutdoorScheme(): boolean {
  return typeof document !== "undefined" && document.documentElement?.getAttribute?.(ATTRIBUTE) === "outdoor";
}

/** The scheme on this document's root. */
export function currentColorScheme(): ColorScheme {
  return isOutdoorScheme() ? "outdoor" : "standard";
}

/** A part of a canvas's render state, so that it redraws when its colours change. */
export function colorSchemeKey(): string {
  return currentColorScheme();
}

const resolved = new Map<string, string>();

/**
 * The colour of a canvas element: the outdoor stylesheet's token, or `stock` with the standard scheme. Canvases can't
 * use CSS variables, so they read the resolved values here rather than keeping a copy of the palette.
 */
export function themeColor(token: string, stock: string): string {
  if (!isOutdoorScheme()) return stock;
  const key = (isDarkMode() ? "dark " : "light ") + token;
  let value = resolved.get(key);
  if (value === undefined) {
    value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    if (!value) return stock; // The stylesheet hasn't loaded yet
    resolved.set(key, value);
  }
  return value;
}

/** Calls `listener` when the colour scheme of this document changes. */
export function onColorSchemeChange(listener: () => void) {
  if (typeof MutationObserver !== "function" || typeof document === "undefined" || !document.documentElement) return;
  new MutationObserver(listener).observe(document.documentElement, { attributeFilter: [ATTRIBUTE] });
}
