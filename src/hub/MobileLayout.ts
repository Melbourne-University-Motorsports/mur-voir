// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { currentColorScheme } from "../shared/ColorScheme";
import { makeRenderContext, RenderContext } from "../shared/renderers/RenderContext";
import { invalidateFrames } from "./FrameScheduler";

export const MOBILE_BREAKPOINT_PX = 767;

let mediaQuery: MediaQueryList | null = null;
const listeners = new Set<(mobile: boolean) => void>();
let initialized = false;

function query(): MediaQueryList | null {
  if (mediaQuery === null && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mediaQuery = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX}px)`);
  }
  return mediaQuery;
}

/** Whether the narrow mobile stacked layout is currently active. */
export function isMobileLayout(): boolean {
  return typeof document !== "undefined" && (document.body?.classList?.contains?.("mobile-layout") ?? false);
}

let renderContext: RenderContext | null = null;

/** Where the hub's renderers draw this frame. The same object comes back until something in it changes. */
export function hubRenderContext(): RenderContext {
  const phone = isMobileLayout();
  renderContext = makeRenderContext(renderContext, {
    layout: phone ? "phone" : "desktop",
    colorScheme: currentColorScheme(),
    satellite: false,
    touchGestures: phone
  });
  return renderContext;
}

/** Subscribes to mobile breakpoint transitions; returns an unsubscribe callback. */
export function onMobileLayoutChange(listener: (mobile: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Initializes the mobile media-query listener. */
export function initMobileLayout() {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  const q = query();
  const apply = (mobile: boolean) => {
    const changed = document.body.classList.contains("mobile-layout") !== mobile;
    document.body.classList.toggle("mobile-layout", mobile);
    if (changed) {
      listeners.forEach((listener) => listener(mobile));
      invalidateFrames();
    }
  };
  apply(q?.matches ?? false);
  q?.addEventListener("change", (event) => apply(event.matches));
}
