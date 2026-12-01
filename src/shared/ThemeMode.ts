// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/**
 * Light or dark, with the Theme preference able to override the system. Desktop sets this through Electron's
 * `nativeTheme`, which changes `prefers-color-scheme` itself. A browser can't, so Lite marks each document with
 * `data-theme` and switches its `prefers-color-scheme` stylesheet rules on or off. Code that needs to know the mode
 * calls `isDarkMode` rather than `matchMedia`.
 */
export type ThemeMode = "light" | "dark" | "system";

const ATTRIBUTE = "data-theme";
const QUERY = "(prefers-color-scheme: dark)";
// A stylesheet's own query, or one of the two forms `forceRules` rewrites it to
const MEDIA_RULE = /^(?:all, |\(prefers-color-scheme: (?:dark|light)\) and )?(\(prefers-color-scheme: (dark|light)\))$/;

let darkQuery: MediaQueryList | undefined;

/** The mode this document is forced into, or "system". */
export function themeModeOf(doc: Document): ThemeMode {
  const value = doc.documentElement?.getAttribute?.(ATTRIBUTE);
  return value === "light" || value === "dark" ? value : "system";
}

/** Whether the dark theme is active, without creating a media query on every call. */
export function isDarkMode(): boolean {
  const mode = typeof document === "undefined" ? "system" : themeModeOf(document);
  if (mode !== "system") return mode === "dark";
  darkQuery ??= window.matchMedia(QUERY);
  return darkQuery.matches;
}

/** Calls `listener` when this document's theme may have changed, from the system or from the preference. */
export function onDarkModeChange(listener: () => void, signal?: AbortSignal) {
  window.matchMedia?.(QUERY).addEventListener?.("change", listener, { signal });
  if (typeof MutationObserver !== "function" || typeof document === "undefined" || !document.documentElement) return;
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributeFilter: [ATTRIBUTE] });
  signal?.addEventListener("abort", () => observer.disconnect());
}

/**
 * Forces a document, and the frames inside it, into a mode. "system" restores the stylesheets as written. Rules that
 * load later are not covered, so call this after the document has loaded.
 */
export function applyThemeMode(mode: ThemeMode, doc: Document = document) {
  // The rules change first, so that anything watching the attribute reads the new colors
  Array.from(doc.styleSheets ?? []).forEach((sheet) => forceRules(sheet, mode));
  const root = doc.documentElement;
  if (mode === "system") {
    if (root.hasAttribute(ATTRIBUTE)) root.removeAttribute(ATTRIBUTE);
  } else if (root.getAttribute(ATTRIBUTE) !== mode) {
    root.setAttribute(ATTRIBUTE, mode);
  }
  Array.from(doc.querySelectorAll?.("iframe") ?? []).forEach((frame) => {
    if (frame.contentDocument?.documentElement) applyThemeMode(mode, frame.contentDocument);
  });
}

/** Rewrites each `prefers-color-scheme` rule to always or never match, keeping the original query in the text. */
function forceRules(sheet: any, mode: ThemeMode) {
  let rules: any[];
  try {
    rules = Array.from(sheet.cssRules);
  } catch {
    return; // Another origin's stylesheet
  }
  rules.forEach((rule) => {
    if (rule.styleSheet) forceRules(rule.styleSheet, mode); // @import
    const match = rule.media?.mediaText.match(MEDIA_RULE);
    if (match) {
      const [, query, scheme] = match;
      // No system is both light and dark, so that pair never matches. "not all and" would negate the query.
      const never = `(prefers-color-scheme: ${scheme === "dark" ? "light" : "dark"}) and ${query}`;
      const text = mode === "system" ? query : mode === scheme ? `all, ${query}` : never;
      if (rule.media.mediaText !== text) rule.media.mediaText = text;
    }
    if (rule.cssRules) forceRules(rule, mode);
  });
}
