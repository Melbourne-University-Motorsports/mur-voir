// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { ColorScheme } from "../ColorScheme";
import TabType from "../TabType";

/**
 * The layout a renderer draws in. "phone" is the narrow stacked layout. "trackside" is the Trackside tab on a wide
 * screen, in the hub or a satellite. Every other wide tab is "desktop".
 */
export type LayoutMode = "desktop" | "phone" | "trackside";

/**
 * What a renderer needs to know about where it draws, passed beside each command. Renderers read this instead of
 * body classes, so the hub, the phone shell and satellites each say what they are.
 */
export type RenderContext = {
  layout: LayoutMode;
  /** The colour scheme on screen, for render-state keys. Canvas colours still come from `themeColor`. */
  colorScheme: ColorScheme;
  /** The renderer is in a satellite window: no tab chrome above it and no controller behind it. */
  satellite: boolean;
  /** Touch pans, pinches and measures on plots, instead of the desktop wheel and drag. */
  touchGestures: boolean;
};

export const DESKTOP_RENDER_CONTEXT: RenderContext = Object.freeze({
  layout: "desktop",
  colorScheme: "standard",
  satellite: false,
  touchGestures: false
});

/** Returns `previous` when nothing changed, so a context can be compared by reference. */
export function makeRenderContext(previous: RenderContext | null, next: RenderContext): RenderContext {
  if (
    previous !== null &&
    previous.layout === next.layout &&
    previous.colorScheme === next.colorScheme &&
    previous.satellite === next.satellite &&
    previous.touchGestures === next.touchGestures
  )
    return previous;
  return Object.freeze({ ...next });
}

const tracksideContexts = new WeakMap<RenderContext, RenderContext>();

/**
 * The context a tab of this type draws with. The Trackside tab on a wide screen says "trackside" and every other
 * case keeps the screen's context, so a shell can pass one context for all tabs. The same object comes back for
 * the same context.
 */
export function renderContextForTab(context: RenderContext, type: TabType): RenderContext {
  if (type !== TabType.Trackside || context.layout !== "desktop") return context;
  let tracksideContext = tracksideContexts.get(context);
  if (tracksideContext === undefined) {
    tracksideContext = Object.freeze({ ...context, layout: "trackside" });
    tracksideContexts.set(context, tracksideContext);
  }
  return tracksideContext;
}
