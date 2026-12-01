// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { currentColorScheme } from "../shared/ColorScheme";
import { setHidden, setText } from "../shared/domWrite";
import { makeRenderContext, RenderContext } from "../shared/renderers/RenderContext";
import { invalidateFrames } from "./FrameScheduler";
import { closeMobileFieldSearch, isMobileFieldSearchOpen } from "./MobileFieldSearch";
import { initMobileSheetResize } from "./MobileSheetResize";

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

function backdrop(): HTMLElement | null {
  return typeof document !== "undefined" ? document.querySelector<HTMLElement>(".mobile-drawer-backdrop") : null;
}

/** The backdrop dims the screen behind the sidebar drawer. The controls sheet sits below the tab instead. */
function syncBackdrop() {
  const el = backdrop();
  if (!el) return;
  setHidden(el, !document.body.classList.contains("mobile-sidebar-open"));
  syncControlsSheet();
}

/** Keeps the title bar Controls button pressed exactly while the sheet is open. */
function syncControlsPressed() {
  const open = document.body.classList.contains("mobile-controls-open");
  const toggle = document.querySelector<HTMLElement>(".mobile-controls-toggle");
  const pressed = open ? "true" : "false";
  if (toggle && toggle.getAttribute("aria-pressed") !== pressed) toggle.setAttribute("aria-pressed", pressed);
}

/** Syncs the Controls button, and drops a stale close confirmation and search once the sheet is closed. */
function syncControlsSheet() {
  syncControlsPressed();
  if (!document.body.classList.contains("mobile-controls-open")) {
    setMobileCloseConfirm(null);
    closeMobileFieldSearch();
  }
}

/**
 * Swaps the controls sheet header for a "Close <tab>?" confirmation, or back to the normal header when
 * `tabName` is null. The header keeps its height, so the sheet does not jump.
 */
export function setMobileCloseConfirm(tabName: string | null) {
  if (typeof document === "undefined") return;
  const header = document.querySelector<HTMLElement>(".mobile-controls-header");
  const confirm = header?.querySelector<HTMLElement>(".mobile-close-confirm");
  if (!header || !confirm) return;
  const confirming = tabName !== null;
  if (header.classList.contains("confirming-close") !== confirming) {
    header.classList.toggle("confirming-close", confirming);
    setHidden(confirm, !confirming);
    if (confirming) confirm.querySelector<HTMLElement>(".mobile-close-cancel")?.focus();
  }
  if (tabName !== null) {
    const text = confirm.querySelector<HTMLElement>(".mobile-close-confirm-text");
    if (text) setText(text, `Close ${tabName}?`);
  }
}

/** Whether the controls sheet is asking to confirm closing the tab. */
export function isMobileCloseConfirmOpen(): boolean {
  return typeof document !== "undefined" && document.querySelector(".mobile-controls-header.confirming-close") !== null;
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

/** Whether the mobile tab-controls bottom sheet is open. */
export function isMobileControlsOpen(): boolean {
  return typeof document !== "undefined" && (document.body?.classList?.contains?.("mobile-controls-open") ?? false);
}

/** Whether the phone's sidebar drawer is open over the tab. */
export function isMobileSidebarOpen(): boolean {
  return isMobileLayout() && document.body.classList.contains("mobile-sidebar-open");
}

/** Opens or closes the mobile slide-over sidebar drawer. */
export function setMobileSidebarOpen(open: boolean) {
  if (typeof document === "undefined") return;
  if (open) document.body.classList.remove("mobile-controls-open");
  document.body.classList.toggle("mobile-sidebar-open", open);
  syncBackdrop();
  invalidateFrames();
}

/** Toggles the mobile slide-over sidebar drawer. */
export function toggleMobileSidebar() {
  setMobileSidebarOpen(!document.body.classList.contains("mobile-sidebar-open"));
}

/** Opens or closes the mobile tab-controls bottom sheet. */
export function setMobileControlsOpen(open: boolean, title?: string) {
  if (typeof document === "undefined") return;
  if (open) {
    document.body.classList.remove("mobile-sidebar-open");
    if (title !== undefined) {
      const titleEl = document.querySelector<HTMLElement>(".mobile-controls-title");
      if (titleEl) {
        if (titleEl.textContent !== title) setMobileCloseConfirm(null);
        setText(titleEl, title);
      }
    }
  }
  document.body.classList.toggle("mobile-controls-open", open);
  syncBackdrop();
  invalidateFrames();
}

/** Closes both mobile drawers (sidebar and tab controls sheet). */
export function closeMobileDrawers() {
  if (typeof document === "undefined") return;
  const wasOpen =
    document.body.classList.contains("mobile-sidebar-open") || document.body.classList.contains("mobile-controls-open");
  document.body.classList.remove("mobile-sidebar-open", "mobile-controls-open");
  syncBackdrop();
  if (wasOpen) invalidateFrames();
}

/**
 * The phone shows playback and the live status in the footer beside the timeline, and the desktop shows them
 * in the title bar. The same elements move, so there is one live status whatever the screen size.
 */
function placeTransport(mobile: boolean) {
  const footer = document.querySelector<HTMLElement>(".timeline-transport");
  const titleControls = document.querySelector<HTMLElement>(".title-controls");
  const before = titleControls?.querySelector<HTMLElement>(":scope > .tab-control.close") ?? null;
  if (!footer || !titleControls) return;
  const parent = mobile ? footer : titleControls;
  for (const element of document.querySelectorAll<HTMLElement>(":is(button.play, button.pause, div.live-control)")) {
    if (element.parentElement === parent) continue;
    if (mobile) parent.append(element);
    else parent.insertBefore(element, before);
  }
}

/** Initializes the mobile media-query listener and drawer button handlers. */
export function initMobileLayout() {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  const q = query();
  const apply = (mobile: boolean) => {
    const changed = document.body.classList.contains("mobile-layout") !== mobile;
    document.body.classList.toggle("mobile-layout", mobile);
    placeTransport(mobile);
    if (!mobile) closeMobileDrawers();
    if (changed) {
      listeners.forEach((listener) => listener(mobile));
      invalidateFrames();
    }
  };
  apply(q?.matches ?? false);
  q?.addEventListener("change", (event) => apply(event.matches));

  // However the sheet closes (its X, Escape, the sidebar, closing the tab), the Controls button follows the body class
  new MutationObserver(syncControlsPressed).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  syncControlsPressed();
  initMobileSheetResize();

  document.querySelector(".mobile-menu-toggle")?.addEventListener("click", () => toggleMobileSidebar());
  document.querySelector(".mobile-controls-close")?.addEventListener("click", () => setMobileControlsOpen(false));
  backdrop()?.addEventListener("click", () => closeMobileDrawers());
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isMobileLayout()) {
      if (isMobileFieldSearchOpen()) closeMobileFieldSearch();
      else if (isMobileCloseConfirmOpen()) setMobileCloseConfirm(null);
      else closeMobileDrawers();
    }
  });
}
