// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { invalidateFrames } from "./FrameScheduler";

/** The sheet never grows past this share of the viewer, so the tab above it keeps a strip. */
const MAX_SHEET_FRACTION = 0.85;
/** The sheet never shrinks below its header plus one row. */
const MIN_BODY_PX = 44;
/** A press that moves less than this is a tap on the header's buttons, not a drag. */
const DRAG_THRESHOLD_PX = 6;

/** Remembers the dragged height for every tab while the page is open: it lives in a variable on the body. */
function setSheetHeight(height: number) {
  document.body.style.setProperty("--mobile-sheet-height", `${Math.round(height)}px`);
  document.body.classList.add("mobile-sheet-resized");
  invalidateFrames();
}

/** Clamps a sheet height to the header plus one row at the bottom and 85% of the viewer at the top. */
function clampSheetHeight(height: number, header: HTMLElement, viewer: HTMLElement): number {
  const min = header.offsetHeight + MIN_BODY_PX;
  const max = Math.max(min, viewer.clientHeight * MAX_SHEET_FRACTION);
  return Math.min(max, Math.max(min, height));
}

/**
 * Lets a drag on the phone controls sheet's header resize the sheet, like the desktop controls handle. Dragging
 * up makes it taller and the tab above it shorter. A press that never moves past a few pixels stays a tap, and a
 * drag swallows the click that follows it so it does not also press a header button. The search panel keeps its
 * own keyboard-aware size: its header is hidden, so it has nothing to drag.
 */
export function initMobileSheetResize() {
  if (typeof document === "undefined") return;
  const header = document.querySelector<HTMLElement>(".mobile-controls-header");
  const sheet = header?.parentElement;
  const viewer = sheet?.parentElement;
  if (!header || !sheet || !viewer) return;

  let pointerId: number | null = null;
  let startY = 0;
  let startHeight = 0;
  let dragging = false;
  let swallowClick = false;

  const canDrag = () =>
    document.body.classList.contains("mobile-layout") &&
    document.body.classList.contains("mobile-controls-open") &&
    !document.body.classList.contains("mobile-controls-empty") &&
    !document.body.classList.contains("mobile-field-search-open");

  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const delta = event.clientY - startY;
    if (!dragging) {
      if (Math.abs(delta) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      document.body.classList.add("mobile-sheet-dragging");
      try {
        // A mouse that leaves the header keeps sending to it. A touch is captured by the element it started on.
        header.setPointerCapture(event.pointerId);
      } catch {
        // The pointer is already gone
      }
    }
    // Dragging up (a smaller clientY) makes the sheet taller
    setSheetHeight(clampSheetHeight(startHeight - delta, header, viewer));
    event.preventDefault();
  };

  const finish = () => {
    pointerId = null;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    document.body.classList.remove("mobile-sheet-dragging");
    if (!dragging) return;
    dragging = false;
    // The click that ends a drag arrives right after pointerup
    swallowClick = true;
    window.setTimeout(() => (swallowClick = false), 0);
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId === pointerId) finish();
  };

  // The move and end listeners sit on the window so a fast drag that leaves the header is still followed
  header.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    // A new press replaces one whose pointerup never arrived
    if (pointerId !== null) finish();
    if (!canDrag()) return;
    pointerId = event.pointerId;
    startY = event.clientY;
    startHeight = sheet.getBoundingClientRect().height;
    dragging = false;
    swallowClick = false;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  });

  header.addEventListener(
    "click",
    (event) => {
      if (!swallowClick) return;
      event.stopPropagation();
      event.preventDefault();
    },
    true
  );
}
