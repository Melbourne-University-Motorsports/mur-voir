// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { setHidden, setText } from "../shared/domWrite";
import TabType from "../shared/TabType";
import { invalidateFrames } from "./FrameScheduler";
import { setMobileSidebarOpen } from "./MobileLayout";
import type SourceList from "./SourceList";

/**
 * The phone's add-field prompt. Tapping a field in the sidebar closes the drawer and asks, over the
 * current tab, where to put the field: on a Line Graph the left axis, discrete or right axis; on any
 * other tab yes or no. "New tab" asks for a tab type first and adds the field to the new tab.
 */

let root: HTMLElement | null = null;
let pathEl: HTMLElement;
let leafEl: HTMLElement;
let questionEl: HTMLElement;
let actionsEl: HTMLElement;
let messageEl: HTMLElement;
let newTabButton: HTMLButtonElement;
let closeButton: HTMLElement;

let fieldKey: string | null = null;
/** Set when "New tab" asked for a tab type, so the next new tab gets the field. */
let awaitingNewTab = false;
let returnFocus: HTMLElement | null = null;

function init(): boolean {
  if (root !== null) return true;
  if (typeof document === "undefined") return false;
  const element = document.querySelector<HTMLElement>(".mobile-add-field-sheet");
  if (!element) return false;
  const find = <T extends HTMLElement>(selector: string) => element.querySelector<T>(selector)!;
  root = element;
  pathEl = find(".mobile-add-field-path");
  leafEl = find(".mobile-add-field-leaf");
  questionEl = find(".mobile-add-field-question");
  actionsEl = find(".mobile-add-field-actions");
  messageEl = find(".mobile-add-field-message");
  newTabButton = find<HTMLButtonElement>(".mobile-add-field-new-tab");
  closeButton = find(".mobile-add-field-close");
  closeButton.addEventListener("click", () => closeMobileAddField());
  find(".mobile-add-field-backdrop").addEventListener("click", () => closeMobileAddField());
  newTabButton.addEventListener("click", () => {
    awaitingNewTab = true;
    const rect = newTabButton.getBoundingClientRect();
    window.sendMainMessage("ask-new-tab", { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  });
  // Capture phase, so Escape closes only the prompt
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !isMobileAddFieldOpen()) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      closeMobileAddField();
    },
    true
  );
  // Leaving the phone layout closes it
  new MutationObserver(() => {
    if (isMobileAddFieldOpen() && !document.body.classList.contains("mobile-layout")) closeMobileAddField();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return true;
}

/** Whether the add-field prompt is open. */
export function isMobileAddFieldOpen(): boolean {
  return root !== null && !root.hidden;
}

function actionButton(label: string, enabled: boolean, onClick: () => void, title?: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mobile-add-field-action";
  button.textContent = label;
  button.disabled = !enabled;
  if (title !== undefined) button.title = title;
  button.addEventListener("click", onClick);
  return button;
}

/** Puts a field in a source list. Returns whether the list took it. */
function addTo(list: SourceList | undefined, key: string): boolean {
  if (list === undefined || !list.canAddField(key) || !list.addField(key)) return false;
  invalidateFrames();
  return true;
}

function showMessage(text: string) {
  setText(messageEl, text);
  setHidden(messageEl, text === "");
}

/** Builds the prompt for the selected tab. */
function render() {
  const key = fieldKey;
  const targets = window.tabs.getFieldTargets();
  if (key === null || targets === null) return;
  const { name, type, lists } = targets;
  actionsEl.replaceChildren();
  actionsEl.classList.remove("axes");
  showMessage("");

  if (type === TabType.LineGraph) {
    // Left axis, discrete and right axis are the graph's three lists, found by their place in the controls
    const axis = (className: string) => lists.find((list) => list.element.classList.contains(className));
    const choices: [string, SourceList | undefined][] = [
      ["Left axis", axis("line-graph-left")],
      ["Discrete", axis("line-graph-discrete")],
      ["Right axis", axis("line-graph-right")]
    ];
    const anyTakes = choices.some(([, list]) => list?.canAddField(key));
    setText(questionEl, anyTakes ? `Add to ${name}` : `${name} can't show this field`);
    if (anyTakes) {
      actionsEl.classList.add("axes");
      for (const [label, list] of choices) {
        const takes = list?.canAddField(key) ?? false;
        actionsEl.appendChild(
          actionButton(
            label,
            takes,
            () => {
              if (addTo(list, key)) closeMobileAddField();
              else showMessage(`${label} can't take this field`);
            },
            takes ? undefined : `${label} can't take this field`
          )
        );
      }
      return;
    }
  } else {
    const list = lists.find((candidate) => candidate.canAddField(key));
    setText(questionEl, list !== undefined ? `Add to ${name}?` : `${name} can't show this field`);
    if (list !== undefined) {
      actionsEl.append(
        actionButton("Yes", true, () => {
          if (addTo(list, key)) closeMobileAddField();
          else showMessage(`${name} can't show this field`);
        }),
        actionButton("No", true, () => closeMobileAddField())
      );
      return;
    }
  }
  // Nothing on this tab takes it
  actionsEl.append(actionButton("OK", true, () => closeMobileAddField()));
}

/** Closes the sidebar drawer and asks where a field goes. */
export function openMobileAddField(key: string) {
  if (!init()) return;
  if (!isMobileAddFieldOpen()) {
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  setMobileSidebarOpen(false);
  fieldKey = key;
  awaitingNewTab = false;
  const split = key.lastIndexOf("/");
  setText(pathEl, key.slice(0, split + 1));
  setText(leafEl, key.slice(split + 1));
  root!.querySelector<HTMLElement>(".mobile-add-field-key")!.title = key;
  render();
  setHidden(root!, false);
  // The first enabled choice takes focus, so a keyboard can answer straight away
  (actionsEl.querySelector<HTMLElement>("button:not(:disabled)") ?? closeButton).focus({ preventScroll: true });
}

/** Closes the prompt and leaves the tab as it is. */
export function closeMobileAddField() {
  if (root === null || root.hidden) return;
  setHidden(root, true);
  fieldKey = null;
  awaitingNewTab = false;
  returnFocus?.focus({ preventScroll: true });
  returnFocus = null;
}

/**
 * Called when a tab type is chosen from the tab-type menu. If "New tab" asked for it, this creates the
 * tab with the field and returns true. A tab that can't take the field is not kept, and the prompt says so.
 */
export function handleMobileNewTab(type: TabType): boolean {
  if (!isMobileAddFieldOpen() || !awaitingNewTab || fieldKey === null) return false;
  awaitingNewTab = false;
  const result = window.tabs.addTabWithField(type, fieldKey);
  if (result.added) {
    closeMobileAddField();
  } else {
    showMessage(`${result.name} can't show this field`);
  }
  return true;
}
