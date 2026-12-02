// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { formatChannelValue } from "../../shared/display/ChannelProfile";
import { setText } from "../../shared/domWrite";
import { fieldAliases, fieldMatches } from "../../shared/log/FieldFilter";
import { getOrDefault } from "../../shared/log/LogUtil";
import LoggableType from "../../shared/log/LoggableType";
import { invalidateFrames, isTextFrame, requestFrame } from "../FrameScheduler";
import type SourceList from "../SourceList";

/**
 * The phone's field search, drawn as the body of the controls sheet. The + on a source list opens it:
 * the tab stays visible above the sheet, and a tapped field is added to the list at once, so the
 * person sees it appear. It matches fields the way the sidebar's search does.
 */

const ROW_HEIGHT_PX = 52;
const OVERSCAN_ROWS = 4;
const FEEDBACK_MS = 1600;
/** Children the sidebar never shows. */
const HIDDEN_KEYS = [".schema", "Metadata", "RealMetadata", "ReplayMetadata"];

let panel: HTMLElement | null = null;
let titleEl: HTMLElement;
let input: HTMLInputElement;
let listEl: HTMLElement;
let spacer: HTMLElement;
let emptyEl: HTMLElement;

let target: SourceList | null = null;
let results: string[] = [];
const rows = new Map<number, HTMLElement>();
/** Changes on every open and close, so a loop left over from an earlier open stops. */
let session = 0;
let returnFocus: HTMLElement | null = null;

let sortedKeys: { log: typeof window.log; version: number; keys: string[] } | null = null;
const aliasCache = new Map<string, { metadata: string; aliases: string[] }>();

function init(): boolean {
  if (panel !== null) return true;
  if (typeof document === "undefined") return false;
  const element = document.querySelector<HTMLElement>(".mobile-field-search");
  if (!element) return false;
  panel = element;
  titleEl = element.querySelector(".mobile-field-search-title")!;
  input = element.querySelector<HTMLInputElement>(".mobile-field-search-input")!;
  listEl = element.querySelector(".mobile-field-search-list")!;
  spacer = element.querySelector(".mobile-field-search-spacer")!;
  emptyEl = element.querySelector(".mobile-field-search-empty")!;
  element.querySelector(".mobile-field-search-done")!.addEventListener("click", () => closePhoneFieldSearch());
  input.addEventListener("input", () => runSearch());
  listEl.addEventListener("scroll", () => renderRows(), { passive: true });
  // Tapping a result must not take focus from the input, or the keyboard drops and the sheet resizes
  listEl.addEventListener("mousedown", (event) => event.preventDefault());
  listEl.addEventListener("click", (event) => {
    const row = (event.target as Element).closest<HTMLElement>(".mobile-field-row");
    if (row?.dataset.key !== undefined) addResult(row);
  });
  return true;
}

/** Whether the field search is open in the controls sheet. */
export function isPhoneFieldSearchOpen(): boolean {
  return panel !== null && !panel.hidden;
}

/** Opens the field search for a source list, in place of the controls sheet's body. */
export function openPhoneFieldSearch(list: SourceList) {
  if (!init() || !document.body.classList.contains("mobile-layout")) return;
  if (!isPhoneFieldSearchOpen()) {
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  target = list;
  setText(titleEl, `Add to ${list.title.replace(/\s*\[.*$/, "")}`);
  input.value = "";
  panel!.hidden = false;
  document.body.classList.add("mobile-field-search-open");
  runSearch();
  input.focus();
  const mine = ++session;
  const loop = () => {
    if (mine !== session || !isPhoneFieldSearchOpen()) return;
    requestFrame(loop);
    if (isTextFrame()) updateValues();
  };
  requestFrame(loop);
}

/** Closes the field search and shows the controls sheet's own body again. */
export function closePhoneFieldSearch() {
  if (panel === null || panel.hidden) return;
  session++;
  panel.hidden = true;
  document.body.classList.remove("mobile-field-search-open");
  target = null;
  results = [];
  rows.forEach((row) => row.remove());
  rows.clear();
  input.blur();
  returnFocus?.focus({ preventScroll: true });
  returnFocus = null;
}

/** Every field the sidebar would show, in the sidebar's order. */
function allKeys(): string[] {
  const log = window.log;
  const version = log.getFieldKeysVersion();
  if (sortedKeys !== null && sortedKeys.log === log && sortedKeys.version === version) return sortedKeys.keys;
  const keys = log
    .getFieldKeys()
    .filter((key) => !key.split("/").some((part) => HIDDEN_KEYS.includes(part)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  sortedKeys = { log, version, keys };
  return keys;
}

function aliases(key: string): string[] {
  const metadata = window.log.getMetadataString(key);
  const cached = aliasCache.get(key);
  if (cached && cached.metadata === metadata) return cached.aliases;
  const found = fieldAliases(metadata);
  aliasCache.set(key, { metadata, aliases: found });
  return found;
}

function runSearch() {
  const filter = { query: input.value, live: "all" as const };
  const context = { freshness: () => null, aliases };
  results = allKeys().filter((key) => fieldMatches(key, filter, context));
  spacer.style.height = `${results.length * ROW_HEIGHT_PX}px`;
  listEl.scrollTop = 0;
  rows.forEach((row) => row.remove());
  rows.clear();
  setText(
    emptyEl,
    results.length > 0
      ? ""
      : window.log.getFieldCount() === 0
      ? "No fields yet. Open a log or connect to a source."
      : "No fields match."
  );
  emptyEl.hidden = results.length > 0;
  renderRows();
}

function renderRows() {
  const top = listEl.scrollTop;
  const first = Math.max(0, Math.floor(top / ROW_HEIGHT_PX) - OVERSCAN_ROWS);
  // Before the sheet is laid out its height is 0, so draw a screenful
  const height = listEl.clientHeight || 400;
  const last = Math.min(results.length - 1, Math.ceil((top + height) / ROW_HEIGHT_PX) + OVERSCAN_ROWS);
  for (const [index, row] of rows) {
    if (index < first || index > last) {
      row.remove();
      rows.delete(index);
    }
  }
  const active = target === null ? [] : target.getActiveFields();
  for (let index = first; index <= last; index++) {
    if (rows.has(index)) continue;
    const row = makeRow(results[index], index, active.includes(results[index]));
    rows.set(index, row);
    listEl.appendChild(row);
  }
  updateValues();
}

function makeRow(key: string, index: number, added: boolean): HTMLElement {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "mobile-field-row";
  row.dataset.key = key;
  row.title = key;
  row.style.top = `${index * ROW_HEIGHT_PX}px`;
  const split = key.lastIndexOf("/");
  const main = document.createElement("span");
  main.className = "mobile-field-row-main";
  const leaf = document.createElement("span");
  leaf.className = "mobile-field-row-leaf";
  leaf.textContent = key.slice(split + 1);
  const value = document.createElement("span");
  value.className = "mobile-field-row-value";
  main.append(leaf, value);
  // The path is cut from the left, so the folders nearest the leaf stay readable
  const path = document.createElement("span");
  path.className = "mobile-field-row-path";
  const pathText = document.createElement("bdi");
  pathText.textContent = key.slice(0, split + 1);
  path.appendChild(pathText);
  row.append(main, path);
  if (added) row.classList.add("added");
  return row;
}

/** The time the rest of the phone shows: the live edge while live, else the selected time, else the end of the log. */
function displayTime(): number | null {
  const liveTime = window.selection.getCurrentLiveTime();
  if (liveTime !== null) return liveTime;
  return window.selection.getRenderTime() ?? window.log.getTimestampRange()[1];
}

function valueText(key: string, time: number | null): string {
  if (time === null) return "—";
  const log = window.log;
  const type = log.getType(key);
  if (type === LoggableType.Number || type === LoggableType.Boolean) {
    const value = getOrDefault(log, key, type, time, null);
    return formatChannelValue(value, log.getChannelProfile(key));
  }
  if (type === LoggableType.String) {
    const value: string | null = getOrDefault(log, key, type, time, null);
    if (value === null) return "—";
    return value.length > 24 ? value.slice(0, 23) + "…" : value;
  }
  return "";
}

function updateValues() {
  const time = displayTime();
  for (const row of rows.values()) {
    if (row.classList.contains("showing-feedback")) continue;
    const value = row.querySelector<HTMLElement>(".mobile-field-row-value")!;
    setText(value, valueText(row.dataset.key!, time));
  }
}

function addResult(row: HTMLElement) {
  const key = row.dataset.key!;
  const list = target;
  if (list === null) return;
  const accepted = list.canAddField(key) && list.addField(key);
  const value = row.querySelector<HTMLElement>(".mobile-field-row-value")!;
  row.classList.remove("rejected", "just-added");
  row.classList.add("showing-feedback", accepted ? "just-added" : "rejected");
  if (accepted) row.classList.add("added");
  setText(value, accepted ? "Added" : "Incompatible field type");
  if (accepted) invalidateFrames();
  window.setTimeout(() => {
    row.classList.remove("showing-feedback", "just-added", "rejected");
    if (row.isConnected) updateValues();
  }, FEEDBACK_MS);
}
