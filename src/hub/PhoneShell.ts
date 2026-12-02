// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { DEFAULT_LAYOUTS } from "../shared/DefaultLayouts";
import { setHidden, setText } from "../shared/domWrite";
import { migrateLayoutState } from "../shared/LayoutState";
import TabRenderer from "../shared/renderers/TabRenderer";
import TabType, { getTabDescriptor, TAB_DESCRIPTORS } from "../shared/TabType";
import {
  initPhoneChrome,
  isPhoneControlsOpen,
  isPhoneSidebarOpen,
  setPhoneCloseConfirm,
  setPhoneControlsOpen
} from "./phone/PhoneChrome";
import { PhoneSection, TabEntry, TabsShell, TabsShellHost } from "./TabsShell";

/**
 * The phone's composition of the same tabs: a tab strip along the bottom, a header and readouts above the selected
 * tab, its controls in a sheet from the title bar's Controls button, and the sidebar in a drawer. This class decides
 * how the tab list shows in them. The drawer and sheet state (`phone/PhoneChrome.ts`), the field search and the add
 * field prompt (`phone/PhoneFieldSearch.ts`, `phone/PhoneAddField.ts`) belong to the phone shell and sit in `phone/`;
 * MobileLayout.ts only reports the breakpoint.
 */
export class PhoneShell implements TabsShell {
  readonly layout = "phone";
  readonly selectsOnTitleClick = true;

  private CONTROLS_CONTENT = document.getElementsByClassName("controls-content")[0] as HTMLElement;
  private CONTROLS_HANDLE = document.getElementsByClassName("controls-handle")[0] as HTMLElement;
  private CLOSE_TAB = document.querySelector<HTMLElement>(".mobile-controls-close-tab")!;

  constructor(host: TabsShellHost) {
    initPhoneChrome();
    document
      .querySelector<HTMLElement>(".mobile-controls-toggle")!
      .addEventListener("click", () => this.toggleControls(host));
    this.CLOSE_TAB.addEventListener("click", () => {
      const tab = host.tabList[host.getSelectedTab()];
      if (tab && host.canCloseSelectedTab()) setPhoneCloseConfirm(host.tabDisplayName(tab));
    });
    document
      .querySelector<HTMLElement>(".mobile-close-cancel")!
      .addEventListener("click", () => setPhoneCloseConfirm(null));
    document.querySelector<HTMLElement>(".mobile-close-confirm-button")!.addEventListener("click", () => {
      const index = host.getSelectedTab();
      if (!host.canCloseSelectedTab()) return;
      // Close the sheet first: closing the tab re-titles an open sheet for the tab that takes its place
      setPhoneControlsOpen(false);
      host.close(index);
    });
  }

  /** The phone opens on its default tab (Trackside), adding the Track day layout's one when there is none. */
  chooseTab(host: TabsShellHost) {
    const type = TAB_DESCRIPTORS.find((descriptor) => descriptor.phoneDefault)?.type;
    if (type === undefined) return;
    const index = host.tabList.findIndex((tab) => tab.type === type);
    if (index >= 0) {
      host.setSelected(index);
      return;
    }
    host.addTab(type);
    const { state } = DEFAULT_LAYOUTS[0];
    const defaults = state.tabs.tabs.find((tab) => tab.type === type);
    if (!defaults) return;
    // The bundled tab's limits are saved in its layout, not in the tab.
    host.layout.addLimits(migrateLayoutState(state.layout, [defaults]).channels);
    host.restoreTab(host.getSelectedTab(), defaults);
  }

  /** The home tab (Documentation) has no place on the phone while other tabs are open. */
  shownTab(host: TabsShellHost, index: number) {
    const tabs = host.tabList;
    if (tabs[index] && this.hidesTitle(host, tabs[index]))
      return tabs.findIndex((tab) => !getTabDescriptor(tab.type).home);
    return index;
  }

  hidesTitle(host: TabsShellHost, tab: TabEntry) {
    return getTabDescriptor(tab.type).home === true && host.tabList.length > 1;
  }

  /** An open sheet follows the selected tab. */
  afterElementsUpdate(host: TabsShellHost) {
    const tab = host.tabList[host.getSelectedTab()];
    if (isPhoneControlsOpen() && tab) setPhoneControlsOpen(true, host.tabDisplayName(tab));
  }

  /** The sidebar drawer covers the tab, so the tab pauses until it closes. */
  coversTab() {
    return isPhoneSidebarOpen();
  }

  afterRender(tab: TabEntry) {
    if (tab.controller.getHeaderReadouts) updateReadouts(tab);
  }

  controlsKey() {
    return "phone|" + isPhoneControlsOpen();
  }

  /** The sheet has no resize handle. Tabs without controls get a sheet with only its header. */
  updateControls(host: TabsShellHost) {
    setHidden(this.CONTROLS_HANDLE, true);
    setHidden(this.CONTROLS_CONTENT, !isPhoneControlsOpen());
    const selected = host.tabList[host.getSelectedTab()];
    const noControls = selected !== undefined && getTabDescriptor(selected.type).controlsHeight === 0;
    if (document.body.classList.contains("mobile-controls-empty") !== noControls) {
      document.body.classList.toggle("mobile-controls-empty", noControls);
    }
    setHidden(this.CLOSE_TAB, !host.canCloseSelectedTab());
  }

  controlsVisible() {
    return isPhoneControlsOpen();
  }

  toggleControls(host: TabsShellHost) {
    const tab = host.tabList[host.getSelectedTab()];
    if (!tab) return;
    setPhoneControlsOpen(!isPhoneControlsOpen(), host.tabDisplayName(tab));
    host.updateControlsHeight();
  }

  /** A tab the user adds opens with its controls, so they can give it fields. */
  afterTabAdded(host: TabsShellHost, tab: TabEntry, interactive: boolean) {
    if (!interactive || getTabDescriptor(tab.type).controlsHeight === 0) return;
    setPhoneControlsOpen(true, host.tabDisplayName(tab));
    host.updateControlsHeight();
  }

  /**
   * A tab can navigate time itself (Line Graph's plot), but the phone still needs playback controls for it. The footer
   * also holds playback and the live status, so it stays while either has something to show.
   */
  timeline(tab: TabEntry, hasData: boolean, liveHidden: boolean) {
    const footer = getTabDescriptor(tab.type).phoneFooter;
    const hasPhoneData = footer !== "none" && hasData;
    const show = tab.controller.showTimeline() || (hasPhoneData && footer === "timeline");
    return { show, empty: !show && !hasPhoneData && liveHidden };
  }
}

/**
 * Builds the section around a tab's renderer: the phone's header with the tab's name and the selected time, a
 * readout row, and for a renderer that takes one a measure button in the footer before `timeline`.
 */
export function buildPhoneSection(
  type: TabType,
  displayText: string,
  renderer: TabRenderer,
  rendererElement: HTMLElement,
  timeline: HTMLElement
): PhoneSection {
  const sectionElement = document.createElement("section");
  sectionElement.className = "tab-section";
  sectionElement.dataset.tabType = type.toString();

  const sectionHeader = document.createElement("div");
  sectionHeader.className = "tab-section-header";
  const sectionTitleElement = document.createElement("div");
  sectionTitleElement.className = "tab-section-title";
  sectionTitleElement.textContent = displayText;

  const sectionTimeElement = document.createElement("span");
  sectionTimeElement.className = "tab-section-time";

  sectionHeader.append(sectionTitleElement, sectionTimeElement);
  let measureElement: HTMLElement | null = null;
  if (renderer.attachMeasurement) {
    const measure = document.createElement("button");
    measure.type = "button";
    measure.className = "tab-section-measure";
    measure.textContent = "Measure Δt";
    measure.setAttribute("aria-pressed", "false");
    const measurement = document.createElement("output");
    measurement.className = "tab-section-measurement";
    renderer.attachMeasurement(measure, measurement);
    measureElement = document.createElement("div");
    measureElement.className = "mobile-measure";
    measureElement.append(measure, measurement);
    // Before the timeline, which the footer styles match as the transport button's sibling
    timeline.before(measureElement);
  }

  const sectionReadoutElement = document.createElement("div");
  sectionReadoutElement.className = "tab-section-readout";

  const sectionBodyElement = document.createElement("div");
  sectionBodyElement.className = "tab-section-body";
  sectionBodyElement.appendChild(rendererElement);

  sectionElement.append(sectionHeader, sectionReadoutElement, sectionBodyElement);
  return {
    sectionElement,
    sectionTitleElement,
    sectionTimeElement,
    sectionReadoutElement,
    measureElement,
    lastReadoutKey: ""
  };
}

/** The phone's section header shows the selected time and current values of a tab that reports them. */
function updateReadouts(tab: TabEntry) {
  const readout = tab.controller.getHeaderReadouts!();
  const key = JSON.stringify(readout);
  if (key === tab.lastReadoutKey) return;
  tab.lastReadoutKey = key;
  setText(tab.sectionTimeElement, readout.timeText ? "@ " + readout.timeText : "");
  if (readout.items.length === 0) {
    if (tab.sectionReadoutElement.childNodes.length > 0) tab.sectionReadoutElement.replaceChildren();
    delete tab.sectionReadoutElement.dataset.single;
    return;
  }
  tab.sectionReadoutElement.dataset.single = readout.items.length === 1 ? "true" : "false";
  const children: HTMLElement[] = readout.items.map((item) => {
    const entry = document.createElement("span");
    entry.className = "tab-readout-item";
    const swatch = document.createElement("span");
    swatch.className = "tab-readout-swatch";
    swatch.style.backgroundColor = item.color;
    const label = document.createElement("span");
    label.className = "tab-readout-label";
    label.textContent = item.label;
    const value = document.createElement("span");
    value.className = "tab-readout-value";
    value.textContent = item.value;
    entry.append(swatch, label, value);
    return entry;
  });
  tab.sectionReadoutElement.replaceChildren(...children);
}
