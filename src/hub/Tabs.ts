// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { DEFAULT_LAYOUTS } from "../shared/DefaultLayouts";
import { TabState, TabsState } from "../shared/HubState";
import { LayoutState, LimitSide, migrateLayoutState } from "../shared/LayoutState";
import LineGraphFilter from "../shared/LineGraphFilter";
import { SatelliteRenderPayload, VideoData } from "../shared/MainMessages";
import { RenderGuard, inlineStatus } from "../shared/RenderGuard";
import { SATELLITE_TABS, SatelliteEncoding } from "../shared/SatelliteTabs";
import TabType, {
  STARTUP_TABS,
  TAB_DESCRIPTORS,
  controlsTemplateId,
  filterRestorableTabs,
  getDefaultTabTitle,
  getTabDescriptor,
  getTabIcon,
  getTabName,
  rendererTemplateId
} from "../shared/TabType";
import { dbcDefinition } from "../shared/Trackside";
import TabRenderer, { NoopRenderer } from "../shared/renderers/TabRenderer";
import { Units } from "../shared/units";
import { clampValue } from "../shared/util";
import { attachResizeHandle } from "../shared/input/ResizeHandle";
import ScrollSensor, { ScrollSensorMouseControl } from "../shared/input/ScrollSensor";
import { HUB_TABS, HubTabEntry } from "./TabRegistry";
import Timeline, { TimelineBand } from "./Timeline";
import { updateTracksideAlerts } from "./TracksideAlerts";
import TabController, { NoopController } from "./controllers/TabController";

import { setHidden, setRootProperty, setStyle, setText } from "../shared/domWrite";
import { frameTask, invalidateFrames, requestFrame } from "./FrameScheduler";
import LayoutStore from "./LayoutStore";
import {
  hubRenderContext,
  isMobileControlsOpen,
  isMobileLayout,
  isMobileSidebarOpen,
  onMobileLayoutChange,
  setMobileCloseConfirm,
  setMobileControlsOpen
} from "./MobileLayout";
import type Session from "./Session";
import SourceList from "./SourceList";

/** A type without a registry entry (none restore) gets an empty tab. */
const NOOP_TAB: HubTabEntry = {
  create: () => ({ controller: new NoopController(), renderer: new NoopRenderer() })
};
const NO_BANDS: TimelineBand[] = [];

export default class Tabs {
  private TAB_DRAG_THRESHOLD_PX = 5;
  /** The width of the fades at the ends of a scrolled tab bar, which the selected tab stays clear of. */
  private TAB_FADE_PX = 44;
  /** The selected tab last scrolled into view, and whether all of it still shows. */
  private revealedTab: HTMLElement | null = null;
  private selectedShown = false;
  private DEFAULT_CONTROLS_HEIGHT = 200;

  private TIMELINE_CONTAINER = document.getElementsByClassName("timeline")[0] as HTMLElement;
  private TRANSPORT = document.getElementsByClassName("timeline-transport")[0] as HTMLElement;
  private LIVE_CONTROL = document.getElementsByClassName("live-control")[0] as HTMLElement;
  private TAB_BAR = document.getElementsByClassName("tab-bar")[0];
  private SHADOW_LEFT = document.getElementsByClassName("tab-bar-shadow-left")[0] as HTMLElement;
  private SHADOW_RIGHT = document.getElementsByClassName("tab-bar-shadow-right")[0] as HTMLElement;
  private SCROLL_OVERLAY = document.getElementsByClassName("tab-bar-scroll")[0] as HTMLElement;
  private TAB_STRIP = document.getElementsByClassName("tab-strip")[0] as HTMLElement;
  private OVERFLOW_BUTTON = document.getElementsByClassName("tab-overflow")[0] as HTMLElement;
  private DRAG_ITEM = document.getElementById("dragItem") as HTMLElement;
  private DRAG_HIGHLIGHT = document.getElementsByClassName("tab-bar-drag-highlight")[0] as HTMLElement;

  private RENDERER_CONTENT = document.getElementsByClassName("renderer-content")[0] as HTMLElement;
  private CONTROLS_CONTENT = document.getElementsByClassName("controls-content")[0] as HTMLElement;
  private CONTROLS_HANDLE = document.getElementsByClassName("controls-handle")[0] as HTMLElement;

  private CLOSE_BUTTON = document.getElementsByClassName("close")[0] as HTMLElement;
  private POPUP_BUTTON = document.getElementsByClassName("popup")[0] as HTMLElement;
  private ADD_BUTTON = document.getElementsByClassName("add-tab")[0] as HTMLElement;
  private MOBILE_CONTROLS_TOGGLE = document.querySelector<HTMLElement>(".mobile-controls-toggle")!;
  private MOBILE_CLOSE_TAB = document.querySelector<HTMLElement>(".mobile-controls-close-tab")!;
  private MOBILE_CLOSE_CONFIRM = document.querySelector<HTMLElement>(".mobile-close-confirm-button")!;
  private MOBILE_CLOSE_CANCEL = document.querySelector<HTMLElement>(".mobile-close-cancel")!;

  private tabsScrollSensor: ScrollSensor;
  private timeline: Timeline;

  private tabList: {
    type: TabType;
    title: string;
    titleElement: HTMLElement;
    controlsElement: HTMLElement;
    rendererElement: HTMLElement;
    sectionElement: HTMLElement;
    sectionTitleElement: HTMLElement;
    sectionTimeElement: HTMLElement;
    sectionReadoutElement: HTMLElement;
    /** The phone measurement controls of a renderer that takes them, shown in the footer above the tabs. */
    measureElement: HTMLElement | null;
    lastReadoutKey: string;
    controller: TabController;
    renderer: TabRenderer;
    satelliteEncoding: SatelliteEncoding | undefined;
    controlsHeight: number;
  }[] = [];
  private selectedTab = 0;
  private lastControlsLayout = "";
  private shownTabsRevision = 0;
  /** The car profile, channel limits and lap setup that every tab of this layout shares. */
  readonly layout = new LayoutStore();
  private activeSatellites: string[] = [];
  /** Satellites redraw from every command, so commands go out only when they change, at the task's pace. */
  private satelliteSend = frameTask("satellite sends", () => this.flushSatelliteCommands(), {
    period: 1000 / 30,
    quietPeriod: 100,
    trigger: "requests",
    trailing: "frame"
  });
  private satelliteSendFailures = new Set<string>();
  /** The latest command of each satellite tab that differs from the last one sent. */
  private satellitePending = new Map<
    string,
    { command: unknown; title: string; encoding: SatelliteEncoding | undefined }
  >();
  /** The last command sent to each satellite: a JSON string, or the command itself when the tab encodes its own. */
  private satelliteSends = new Map<string, { title: string; command: unknown; revision: string }>();
  private refreshRevision = 0;
  private refreshedRevision = new WeakMap<object, number>();
  private satelliteRevision = 0;
  private readonly SATELLITE_SESSION = Math.random().toString(36).slice(2);
  private fieldDragHover: { index: number; timer: number } | null = null;

  constructor(private session: Session) {
    // Hover and click handling
    let mouseDownInfo: [number, number] | null = null;
    this.SCROLL_OVERLAY.addEventListener("mousedown", (event) => {
      mouseDownInfo = [event.clientX, event.clientY];
    });
    this.SCROLL_OVERLAY.addEventListener("mouseup", (event) => {
      if (mouseDownInfo === null) return;
      if (
        Math.abs(event.clientX - mouseDownInfo[0]) < this.TAB_DRAG_THRESHOLD_PX &&
        Math.abs(event.clientY - mouseDownInfo[1]) < this.TAB_DRAG_THRESHOLD_PX
      ) {
        this.tabList.forEach((tab, index) => {
          let rect = tab.titleElement.getBoundingClientRect();
          if (
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom
          ) {
            this.setSelected(index);
          }
        });
      }
      mouseDownInfo = null;
    });
    this.SCROLL_OVERLAY.addEventListener("mousemove", (event) => {
      // Update hover
      this.tabList.forEach((tab) => {
        let rect = tab.titleElement.getBoundingClientRect();
        if (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        ) {
          tab.titleElement.classList.add("tab-hovered");
        } else {
          tab.titleElement.classList.remove("tab-hovered");
        }
      });

      // Start drag
      if (
        mouseDownInfo !== null &&
        (Math.abs(event.clientX - mouseDownInfo[0]) >= this.TAB_DRAG_THRESHOLD_PX ||
          Math.abs(event.clientY - mouseDownInfo[1]) >= this.TAB_DRAG_THRESHOLD_PX)
      ) {
        // Find tab
        let tabIndex = 0;
        this.tabList.forEach((tab, index) => {
          let rect = tab.titleElement.getBoundingClientRect();
          if (
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom
          ) {
            tabIndex = index;
          }
        });
        if (tabIndex === 0) return;

        // Trigger drag event
        while (this.DRAG_ITEM.firstChild) {
          this.DRAG_ITEM.removeChild(this.DRAG_ITEM.firstChild);
        }
        let tab = document.createElement("div");
        tab.classList.add("tab");
        if (tabIndex === this.selectedTab) {
          tab.classList.add("tab-selected");
        }
        tab.innerText = this.tabList[tabIndex].titleElement.innerText;
        this.DRAG_ITEM.appendChild(tab);
        let tabRect = this.tabList[tabIndex].titleElement.getBoundingClientRect();
        window.startDrag(event.clientX, event.clientY, event.clientX - tabRect.left, event.clientY - tabRect.top, {
          tabIndex: tabIndex
        });
        mouseDownInfo = null;
      }
    });
    this.SCROLL_OVERLAY.addEventListener("mouseout", () => {
      this.tabList.forEach((tab) => {
        tab.titleElement.classList.remove("tab-hovered");
      });
    });
    this.SCROLL_OVERLAY.addEventListener("contextmenu", (event) => {
      mouseDownInfo = null;
      this.tabList.forEach((tab, index) => {
        if (index === 0) return;
        let rect = tab.titleElement.getBoundingClientRect();
        if (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        ) {
          window.sendHubMessage("ask-rename-tab", {
            index: index,
            name:
              this.tabList[index].title === ""
                ? getDefaultTabTitle(this.tabList[index].type)
                : this.tabList[index].title,
            rect: {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height
            }
          });
        }
      });
    });

    // Controls handle
    attachResizeHandle(
      this.CONTROLS_HANDLE,
      "row-resize",
      (event) => {
        this.tabList[this.selectedTab].controlsHeight = window.innerHeight - event.clientY;
        this.updateControlsHeight();
      },
      () => this.toggleControlsVisible()
    );
    window.addEventListener("toggle-tab-controls", () => this.toggleControlsVisible());
    this.updateControlsHeight();

    // Control buttons
    this.CLOSE_BUTTON.addEventListener("click", () => this.close(this.selectedTab));
    this.POPUP_BUTTON.addEventListener("click", () => this.newSatellite());
    this.ADD_BUTTON.addEventListener("click", () => {
      const rect = this.ADD_BUTTON.getBoundingClientRect();
      window.sendHubMessage("ask-new-tab", {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height
      });
    });

    // Phone title bar and controls sheet
    this.MOBILE_CONTROLS_TOGGLE.addEventListener("click", () => this.toggleControlsVisible());
    this.MOBILE_CLOSE_TAB.addEventListener("click", () => {
      const tab = this.tabList[this.selectedTab];
      if (tab && this.canCloseSelectedTab()) setMobileCloseConfirm(this.tabDisplayName(tab));
    });
    this.MOBILE_CLOSE_CANCEL.addEventListener("click", () => setMobileCloseConfirm(null));
    this.MOBILE_CLOSE_CONFIRM.addEventListener("click", () => {
      const index = this.selectedTab;
      if (!this.canCloseSelectedTab()) return;
      // Close the sheet first: closing the tab re-titles an open sheet for the tab that takes its place
      setMobileControlsOpen(false);
      this.close(index);
    });

    // Drag handling
    window.addEventListener("drag-update", (event) => {
      let dragData = (event as CustomEvent).detail;
      if ("fields" in dragData.data) {
        // A field dragged over a tab header switches to that tab, so Raw Messages can drop onto a Line Graph
        if (!dragData.end) {
          // Tabs scrolled out of the bar lie behind other controls, which do not count as them
          const bar = this.SCROLL_OVERLAY.getBoundingClientRect();
          const inBar = dragData.x >= bar.left && dragData.x <= bar.right;
          const over = this.tabList.findIndex((tab) => {
            const r = tab.titleElement.getBoundingClientRect();
            return (
              inBar && dragData.x >= r.left && dragData.x <= r.right && dragData.y >= r.top && dragData.y <= r.bottom
            );
          });
          if (over !== this.fieldDragHover?.index) {
            if (this.fieldDragHover) clearTimeout(this.fieldDragHover.timer);
            this.fieldDragHover =
              over < 0 || over === this.selectedTab
                ? null
                : { index: over, timer: window.setTimeout(() => this.setSelected(over), 350) };
          }
        } else if (this.fieldDragHover) {
          clearTimeout(this.fieldDragHover.timer);
          this.fieldDragHover = null;
        }
        return;
      }
      if (!("tabIndex" in dragData.data)) return;
      let end = dragData.end;
      let x = dragData.x;
      let y = dragData.y;
      let tabIndex = dragData.data.tabIndex;

      let tabBarRect = this.SCROLL_OVERLAY.getBoundingClientRect();
      if (y > tabBarRect.bottom + 100) {
        this.DRAG_HIGHLIGHT.hidden = true;
        return;
      }

      let closestDist = Infinity;
      let closestIndex = 0;
      this.tabList.forEach((tab, index) => {
        let dist = Math.abs(x - tab.titleElement.getBoundingClientRect().right);
        if (dist < closestDist) {
          closestDist = dist;
          closestIndex = index;
        }
      });

      if (end) {
        this.DRAG_HIGHLIGHT.hidden = true;
        if (closestIndex >= tabIndex) {
          this.shift(tabIndex, closestIndex - tabIndex);
        } else {
          this.shift(tabIndex, closestIndex - tabIndex + 1);
        }
      } else {
        this.DRAG_HIGHLIGHT.hidden = false;
        const container = this.DRAG_HIGHLIGHT.parentElement!.getBoundingClientRect();
        const highlightX = clampValue(
          this.tabList[closestIndex].titleElement.getBoundingClientRect().right - container.left,
          0,
          container.width
        );
        this.DRAG_HIGHLIGHT.style.left = highlightX.toString() + "px";
      }
    });

    onMobileLayoutChange((mobile) => {
      if (mobile) this.selectMobileDefault();
      this.updateElements();
    });

    // Add default tabs
    STARTUP_TABS.forEach((type) => this.addTab(type));
    if (isMobileLayout()) this.selectMobileDefault();
    else this.setSelected(1);

    // Scroll management
    this.tabsScrollSensor = new ScrollSensor(
      this.SCROLL_OVERLAY,
      (dx: number, dy: number) => {
        this.TAB_BAR.scrollLeft += dx + dy;
      },
      ScrollSensorMouseControl.None
    );

    this.TAB_BAR.addEventListener(
      "scroll",
      () => {
        this.selectedShown = this.isSelectedShown();
        this.updateTabBarShadows();
      },
      { passive: true }
    );
    const resized = new ResizeObserver(() => this.layoutTabBar());
    resized.observe(this.TAB_BAR);
    resized.observe(this.TAB_STRIP);
    this.OVERFLOW_BUTTON.addEventListener("click", () => {
      const rect = this.OVERFLOW_BUTTON.getBoundingClientRect();
      window.sendHubMessage("ask-tab-list", {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        // The docs tab is only an icon in the bar, which would be a blank menu row. A tab the bar hides (the docs
        // tab on a phone) is null, so the list leaves it out and keeps the other tabs' indices.
        tabs: this.tabList.map((tab) =>
          tab.titleElement.hidden
            ? null
            : getTabDescriptor(tab.type).home
            ? getTabIcon(tab.type) + " " + getTabName(tab.type)
            : tab.titleElement.innerText.trim()
        ),
        selected: this.selectedTab
      });
    });

    // Add timeline
    this.timeline = new Timeline(this.TIMELINE_CONTAINER);
    this.timeline.setBandSupplier(() => this.getTimelineBands());

    const alertElement = document.createElement("div");
    alertElement.className = "trackside-alerts";
    alertElement.hidden = true;
    document.body.append(alertElement);
    let lastAlerts = 0;
    const periodicGuard = new RenderGuard();
    const guards = new WeakMap<object, RenderGuard>();
    // Periodic function
    let periodic = () => {
      requestFrame(periodic);
      periodicGuard.run(() => {
        if (performance.now() - lastAlerts >= 200) {
          lastAlerts = performance.now();
          updateTracksideAlerts(
            alertElement,
            this.tabList.flatMap(({ controller }) =>
              controller.getAlertConfiguration ? [controller.getAlertConfiguration()] : []
            ),
            this.session
          );
        }
        this.tabsScrollSensor.periodic();

        // Update timeline and controls
        this.layout.laps.update();
        this.timeline.periodic();
        this.updateTimelineVisibility();
        const layout = this.controlsLayoutKey();
        if (layout !== this.lastControlsLayout) this.updateControlsHeight();
      });
      // Render new frame (only the tabs on screen here or in a satellite). The phone's sidebar drawer covers the
      // tab, so the tab pauses until it closes.
      const covered = isMobileSidebarOpen();
      const context = hubRenderContext();
      this.getShownTabs().forEach(({ tab, activeLocal, activeSatellite }) => {
        if (covered) activeLocal = false;
        if (!activeLocal && !activeSatellite) return;
        {
          let guard = guards.get(tab);
          if (!guard) {
            guard = new RenderGuard();
            guards.set(tab, guard);
          }
          guard.run(
            () => {
              if (this.refreshedRevision.get(tab) !== this.refreshRevision) {
                this.refreshedRevision.set(tab, this.refreshRevision);
                tab.controller.refresh();
              }
              const { controller, renderer } = tab;
              if (controller.addRendererRange && renderer.getTimestampRange && renderer.UUID !== undefined) {
                // Load the range the renderer shows
                controller.addRendererRange(renderer.UUID, activeLocal ? renderer.getTimestampRange() : null);
              }
              let command = controller.getCommand();
              if (activeLocal) {
                renderer.render(command, context);
                if (isMobileLayout() && controller.getHeaderReadouts) this.updateMobileReadouts(tab);
              }
              if (activeSatellite) {
                this.sendSatelliteCommand(
                  controller.UUID,
                  command,
                  this.satelliteDisplayName(tab),
                  tab.satelliteEncoding
                );
              }
            },
            () =>
              inlineStatus(
                tab.rendererElement,
                "Unable to display this tab. Check its fields and options; it will retry automatically."
              ),
            () => inlineStatus(tab.rendererElement, "")
          );
        }
      });
    };
    requestFrame(periodic);
  }

  /**
   * Shows the overflow button when the tabs do not fit. A newly selected tab is scrolled clear of the
   * fades. Otherwise the bar only moves when the selected tab showed and a change would hide some of it,
   * so a resize never undoes the user's own scrolling.
   */
  private layoutTabBar() {
    const bar = this.TAB_BAR as HTMLElement;
    // Measured against the whole strip, so showing the button cannot change the answer
    const padding = bar.parentElement!.offsetWidth - bar.clientWidth;
    setHidden(this.OVERFLOW_BUTTON, bar.scrollWidth + padding <= this.TAB_STRIP.clientWidth);
    const tab = this.tabList[this.selectedTab]?.titleElement;
    if (tab && (tab !== this.revealedTab || (this.selectedShown && !this.isSelectedShown()))) {
      this.revealedTab = tab;
      const selected = tab.getBoundingClientRect();
      const visible = bar.getBoundingClientRect();
      if (selected.left < visible.left + this.TAB_FADE_PX) {
        bar.scrollLeft -= visible.left + this.TAB_FADE_PX - selected.left;
      } else if (selected.right > visible.right - this.TAB_FADE_PX) {
        bar.scrollLeft += selected.right - (visible.right - this.TAB_FADE_PX);
      }
    }
    this.selectedShown = this.isSelectedShown();
    this.updateTabBarShadows();
  }

  private isSelectedShown(): boolean {
    const selected = this.tabList[this.selectedTab]?.titleElement.getBoundingClientRect();
    if (!selected) return false;
    const visible = (this.TAB_BAR as HTMLElement).getBoundingClientRect();
    // Half a pixel of rounding is not hidden
    return selected.left >= visible.left - 0.5 && selected.right <= visible.right + 0.5;
  }

  private updateTabBarShadows() {
    const bar = this.TAB_BAR;
    setStyle(this.SHADOW_LEFT, "opacity", Math.floor(bar.scrollLeft) <= 0 ? "0" : "1");
    setStyle(this.SHADOW_RIGHT, "opacity", Math.ceil(bar.scrollLeft) >= bar.scrollWidth - bar.clientWidth ? "0" : "1");
  }

  private controlsLayoutKey(): string {
    return [
      window.innerHeight,
      this.selectedTab,
      isMobileLayout(),
      isMobileControlsOpen(),
      this.TIMELINE_CONTAINER.hidden,
      document.body.classList.contains("has-trackside-alerts")
    ].join("|");
  }

  private updateControlsHeight() {
    this.lastControlsLayout = this.controlsLayoutKey();
    if (isMobileLayout()) {
      setHidden(this.CONTROLS_HANDLE, true);
      setHidden(this.CONTROLS_CONTENT, !isMobileControlsOpen());
      // Tabs without controls get a sheet with only its header
      const selected = this.tabList[this.selectedTab];
      const noControls = selected !== undefined && getTabDescriptor(selected.type).controlsHeight === 0;
      if (document.body.classList.contains("mobile-controls-empty") !== noControls) {
        document.body.classList.toggle("mobile-controls-empty", noControls);
      }
      setHidden(this.MOBILE_CLOSE_TAB, !this.canCloseSelectedTab());
      return;
    }
    let availableHeight = window.innerHeight - this.RENDERER_CONTENT.getBoundingClientRect().top;
    availableHeight -= 150;
    if (this.selectedTab < 0 || this.selectedTab >= this.tabList.length) return;
    let selectedTab = this.tabList[this.selectedTab];

    let fixedHeight = getTabDescriptor(selectedTab.type).controlsHeight;
    let appliedHeight = clampValue(selectedTab.controlsHeight, 0, availableHeight);
    if (fixedHeight !== undefined) {
      appliedHeight = appliedHeight > 30 ? fixedHeight : 0;
    } else {
      if (appliedHeight >= 30 && appliedHeight < 100) appliedHeight = 100;
      if (appliedHeight > availableHeight) appliedHeight = 0;
      if (appliedHeight < 30) appliedHeight = 0;
    }
    selectedTab.controlsHeight = appliedHeight;
    setHidden(this.CONTROLS_HANDLE, fixedHeight === 0);
    setHidden(this.CONTROLS_CONTENT, appliedHeight === 0);
    setRootProperty("--tab-controls-height", appliedHeight.toString() + "px");
    setRootProperty("--show-tab-controls", appliedHeight === 0 ? "0" : "1");
  }

  /** Returns the current state. */
  saveState(): TabsState {
    return {
      selected: this.selectedTab,
      tabs: this.tabList.map((tab) => {
        return {
          type: tab.type,
          title: tab.title,
          controller: tab.controller.saveState(),
          controllerUUID: tab.controller.UUID,
          renderer: tab.renderer.saveState(),
          controlsHeight: tab.controlsHeight
        };
      })
    };
  }

  /** Applies a saved tab's title, contents and controls height to the tab at `index`. */
  private restoreTab(index: number, tabState: TabState) {
    if (tabState.title) this.renameTab(index, tabState.title);
    this.tabList[index].controller.restoreState(tabState.controller);
    this.tabList[index].renderer.restoreState(tabState.renderer);

    const fixedHeight = getTabDescriptor(tabState.type).controlsHeight;
    const outdated = HUB_TABS[tabState.type]?.ignoreSavedControlsHeight?.(tabState) ?? false;
    if (!outdated && (tabState.controlsHeight === 0 || fixedHeight === undefined)) {
      this.tabList[index].controlsHeight = tabState.controlsHeight;
    }
  }

  /**
   * Adds a layout's tabs after the open ones and selects the first added tab. The layout's
   * home tab is skipped (the hub keeps exactly one) and each tab gets a fresh controller
   * UUID, so adding the same layout twice doesn't share satellites or log subscriptions.
   */
  appendState(state: TabsState, layout?: Partial<LayoutState>) {
    const tabs = filterRestorableTabs(state.tabs, state.selected).tabs.filter(
      (tab) => !getTabDescriptor(tab.type).home
    );
    if (tabs.length === 0) return;
    // The open layout keeps its car and lap setup. Fields it has no limits for take the added layout's.
    this.layout.addLimits(migrateLayoutState(layout, tabs).channels);
    const first = this.tabList.length;
    tabs.forEach((tabState) => {
      this.selectedTab = this.tabList.length - 1;
      this.addTab(tabState.type);
      this.restoreTab(this.tabList.length - 1, tabState);
    });
    this.selectedTab = first;
    this.updateElements();
    this.updateControlsHeight();
  }

  /**
   * Restores to the provided state. The layout state comes first, so each tab reads it as it restores.
   * A layout saved before layout-level state is lifted from its tabs.
   */
  restoreState(state: TabsState, layout?: Partial<LayoutState>) {
    this.satellitePending.clear();
    this.satelliteSendFailures.clear();
    this.layout.restore(migrateLayoutState(layout, state.tabs));
    this.tabList.forEach((tab) => {
      tab.controller.dispose?.();
      tab.renderer.dispose?.();
      this.RENDERER_CONTENT.removeChild(tab.sectionElement);
      tab.measureElement?.remove();
      this.CONTROLS_CONTENT.removeChild(tab.controlsElement);
    });
    this.tabList = [];
    this.shownTabsCache = null;
    this.selectedTab = 0;
    const restored = filterRestorableTabs(state.tabs, state.selected);
    restored.tabs.forEach((tabState, index) => {
      this.addTab(tabState.type);
      this.tabList[index].controller.UUID = tabState.controllerUUID;
      this.restoreTab(index, tabState);
    });
    if (this.tabList.length === 0) this.addTab(STARTUP_TABS[0]);
    this.selectedTab = restored.selected;
    if (isMobileLayout()) this.selectMobileDefault();
    this.updateElements();
    this.updateControlsHeight();
  }

  /** Refresh shown controllers whose fields changed. Catalogue changes also invalidate hidden tabs. */
  refresh(changed: ReadonlySet<string> | null = null) {
    if (changed === null) this.refreshRevision++;
    for (const shown of this.getShownTabs()) {
      if (changed !== null && !this.touchesFields(shown, changed)) continue;
      this.refreshedRevision.set(shown.tab, this.refreshRevision);
      shown.tab.controller.refresh();
    }
    if (changed === null) this.visibleFields = null;
  }

  private touchesFields(shown: ReturnType<Tabs["getShownTabs"]>[number], changed: ReadonlySet<string>): boolean {
    const fields = this.getVisibleFieldCache().byTab.get(shown.tab);
    if (!fields) return false;
    for (const key of changed) {
      if (fields.has(key)) return true;
    }
    return false;
  }

  private shownTabsCache: {
    selected: number;
    mobile: boolean;
    satellites: string[];
    tabs: { tab: Tabs["tabList"][number]; activeLocal: boolean; activeSatellite: boolean }[];
  } | null = null;

  /** The selected tab and tabs open in satellites. Rebuilt only when tabs, selection or satellites change. */
  private getShownTabs() {
    const mobile = isMobileLayout();
    const cache = this.shownTabsCache;
    if (
      cache &&
      cache.selected === this.selectedTab &&
      cache.mobile === mobile &&
      cache.satellites === this.activeSatellites
    )
      return cache.tabs;
    const tabs: { tab: Tabs["tabList"][number]; activeLocal: boolean; activeSatellite: boolean }[] = [];
    this.tabList.forEach((tab, index) => {
      const activeLocal = index === this.selectedTab;
      const activeSatellite = this.activeSatellites.includes(tab.controller.UUID);
      if (activeLocal || activeSatellite) tabs.push({ tab, activeLocal, activeSatellite });
    });
    this.shownTabsRevision++;
    this.shownTabsCache = {
      selected: this.selectedTab,
      mobile,
      satellites: this.activeSatellites,
      tabs
    };
    return tabs;
  }

  private dbcFields: { log: typeof window.log; fieldsVersion: number; metadataVersion: number; keys: string[] } | null =
    null;

  /** Fields with a DBC definition, cached until the log's fields or metadata change. */
  private getDbcFields(): string[] {
    const log = window.log;
    const cache = this.dbcFields;
    if (
      cache &&
      cache.log === log &&
      cache.fieldsVersion === log.getFieldKeysVersion() &&
      cache.metadataVersion === log.getMetadataVersion()
    )
      return cache.keys;
    const keys = log.getFieldKeys().filter((key) => dbcDefinition(log.getMetadataString(key), key));
    this.dbcFields = {
      log,
      fieldsVersion: log.getFieldKeysVersion(),
      metadataVersion: log.getMetadataVersion(),
      keys
    };
    return keys;
  }

  /** Queues a satellite's command for the satellite send task, which runs after the frame. */
  private sendSatelliteCommand(uuid: string, command: unknown, title: string, encoding?: SatelliteEncoding) {
    const last = this.satelliteSends.get(uuid);
    if (last?.title === title && last.command === command) {
      this.satellitePending.delete(uuid);
      return;
    }
    this.satellitePending.set(uuid, { command, title, encoding });
    this.satelliteSend.request();
  }

  private flushSatelliteCommands() {
    const pending = this.satellitePending;
    this.satellitePending = new Map();
    pending.forEach(({ command, title, encoding }, uuid) => {
      if (!this.activeSatellites.includes(uuid)) return;
      try {
        this.sendSatelliteUpdate(uuid, command, title, encoding);
        this.satelliteSendFailures.delete(uuid);
      } catch (error) {
        if (!this.satelliteSendFailures.has(uuid)) console.error(`Satellite update failed for ${uuid}`, error);
        this.satelliteSendFailures.add(uuid);
      }
    });
  }

  private sendSatelliteUpdate(uuid: string, command: unknown, title: string, encoding?: SatelliteEncoding) {
    const last = this.satelliteSends.get(uuid);
    const saved = encoding ? command : JSON.stringify(command);
    if (last !== undefined && last.command === saved && last.title === title) return;
    let update: SatelliteRenderPayload = { command };
    if (encoding && last) {
      const patch = encoding.diff(last.command, saved);
      if (patch !== null) {
        if (encoding.isEmpty(patch) && last.title === title) return;
        update = { patch, baseRevision: last.revision };
      }
    }
    const revision = this.SATELLITE_SESSION + ":" + (++this.satelliteRevision).toString();
    window.sendHubMessage("update-satellite", { uuid, title, revision, ...update });
    this.satelliteSends.set(uuid, { title, command: saved, revision });
  }

  /** The first open tab's timeline bands. */
  private getTimelineBands(): TimelineBand[] {
    for (const { controller } of this.tabList) {
      const bands = controller.getTimelineBands?.();
      if (bands) return bands;
    }
    return NO_BANDS;
  }

  private visibleFields: {
    at: number;
    shown: ReturnType<Tabs["getShownTabs"]>;
    keys: Set<string>;
    byTab: Map<Tabs["tabList"][number], Set<string>>;
  } | null = null;

  /** Shown fields and parent keys used for ingest invalidation. */
  private getVisibleFieldCache() {
    const now = performance.now();
    const shown = this.getShownTabs();
    const cache = this.visibleFields;
    if (cache && now - cache.at < 250 && cache.shown === shown) return cache;
    const keys = new Set<string>();
    const byTab = new Map<Tabs["tabList"][number], Set<string>>();
    const backgroundFields = new Map<() => string[], string[]>();
    shown.forEach(({ tab }) => {
      const supplier = tab.controller.getBackgroundFieldSupplier?.();
      let suppliedFields = supplier && backgroundFields.get(supplier);
      if (supplier && !suppliedFields) {
        suppliedFields = supplier();
        backgroundFields.set(supplier, suppliedFields);
      }
      const fields = [...tab.controller.getActiveFields(), ...(suppliedFields ?? [])];
      const related = new Set<string>();
      fields.forEach((field) => {
        for (let key = field; key.length > 0 && !related.has(key); key = key.substring(0, key.lastIndexOf("/"))) {
          keys.add(key);
          related.add(key);
        }
      });
      byTab.set(tab, related);
    });
    return (this.visibleFields = { at: now, shown, keys, byTab });
  }

  getVisibleFields(): ReadonlySet<string> {
    return this.getVisibleFieldCache().keys;
  }

  /** Changes when the selected tab or the set of satellite tabs changes. */
  getVisibleTabsKey(): string {
    this.getShownTabs();
    return this.shownTabsRevision.toString();
  }

  /**
   * Returns the set of fields currently being displayed. With `onlyVisible`, fields of tabs that are
   * not on screen are left out; live sources use it to stream only what is drawn and backfill a tab's
   * history when it is shown. Alerts and each open tab's background fields (laps) always count.
   */
  getActiveFields(onlyVisible = false): Set<string> {
    const tabs = onlyVisible ? this.getShownTabs().map(({ tab }) => tab) : this.tabList;
    let activeFields = new Set<string>(this.getDbcFields());
    const suppliers = new Set(this.tabList.map(({ controller }) => controller.getBackgroundFieldSupplier?.()));
    for (const supplier of suppliers) supplier?.().forEach((field) => activeFields.add(field));
    tabs.forEach((tab) => {
      tab.controller.getActiveFields().forEach((field) => {
        activeFields.add(field);
      });
    });
    return activeFields;
  }

  /** Limits are the channel's, so an edit from any Trackside tile shows in every tab. */
  editChannelLimit(key: string, side: LimitSide, value: number | undefined, unit?: string) {
    this.layout.setLimit(key, side, value, unit);
  }

  /** Toggles the visibility of the tab controls. */
  getControlsVisible() {
    if (isMobileLayout()) return isMobileControlsOpen();
    return this.tabList[this.selectedTab]?.controlsHeight > 0;
  }
  toggleControlsVisible() {
    if (isMobileLayout()) {
      const tab = this.tabList[this.selectedTab];
      if (!tab) return;
      setMobileControlsOpen(!isMobileControlsOpen(), this.tabDisplayName(tab));
      this.updateControlsHeight();
      return;
    }
    let fixedHeight = getTabDescriptor(this.tabList[this.selectedTab].type).controlsHeight;
    if (this.tabList[this.selectedTab].controlsHeight === 0) {
      this.tabList[this.selectedTab].controlsHeight =
        fixedHeight === undefined ? this.DEFAULT_CONTROLS_HEIGHT : fixedHeight;
    } else {
      this.tabList[this.selectedTab].controlsHeight *= -1;
    }
    this.updateControlsHeight();
  }

  /** Creates a new tab. */
  addTab(type: TabType, interactive = false) {
    const descriptor = getTabDescriptor(type);
    // Select the open tab of a type that opens once
    if (descriptor.single) {
      let existingIndex = this.tabList.findIndex((tab) => tab.type === type);
      if (existingIndex >= 0) {
        this.setSelected(existingIndex);
        return;
      }
    }

    // Add tab
    let controlsElement = document.getElementById(controlsTemplateId(type))?.cloneNode(true) as HTMLElement;
    let rendererElement = document.getElementById(rendererTemplateId(type))?.cloneNode(true) as HTMLElement;
    controlsElement.removeAttribute("id");
    rendererElement.removeAttribute("id");
    const { controller, renderer } = (HUB_TABS[type] ?? NOOP_TAB).create(
      controlsElement,
      rendererElement,
      this.layout,
      () => {
        this.visibleFields = null;
      }
    );

    // Create title element
    let titleElement = document.createElement("div");
    titleElement.classList.add("tab");
    const displayText = getTabIcon(type) + " " + getDefaultTabTitle(type);
    titleElement.setAttribute("role", "button");
    this.setTabTitle(titleElement, type, getDefaultTabTitle(type));
    titleElement.tabIndex = 0;
    titleElement.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        let index = this.tabList.findIndex((t) => t.titleElement === titleElement);
        if (index !== -1) {
          this.setSelected(index);
        }
      }
    });
    titleElement.addEventListener("click", () => {
      if (!isMobileLayout()) return;
      const index = this.tabList.findIndex((t) => t.titleElement === titleElement);
      if (index !== -1) {
        this.setSelected(index);
      }
    });

    // The phone view adds a header above the selected renderer.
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
      this.TIMELINE_CONTAINER.before(measureElement);
    }

    const sectionReadoutElement = document.createElement("div");
    sectionReadoutElement.className = "tab-section-readout";

    const sectionBodyElement = document.createElement("div");
    sectionBodyElement.className = "tab-section-body";
    sectionBodyElement.appendChild(rendererElement);

    sectionElement.append(sectionHeader, sectionReadoutElement, sectionBodyElement);

    // Save to tab list
    if (this.tabList.length === 0) {
      this.selectedTab = -1;
    }
    let controlsHeightConfig = descriptor.controlsHeight;
    this.shownTabsCache = null;
    this.tabList.splice(this.selectedTab + 1, 0, {
      type: type,
      title: "",
      titleElement: titleElement,
      controlsElement: controlsElement,
      rendererElement: rendererElement,
      sectionElement: sectionElement,
      sectionTitleElement: sectionTitleElement,
      sectionTimeElement: sectionTimeElement,
      sectionReadoutElement: sectionReadoutElement,
      measureElement: measureElement,
      lastReadoutKey: "",
      controller: controller,
      renderer: renderer,
      satelliteEncoding: SATELLITE_TABS[type]?.encoding,
      controlsHeight: controlsHeightConfig === undefined ? this.DEFAULT_CONTROLS_HEIGHT : controlsHeightConfig
    });
    this.selectedTab += 1;
    this.CONTROLS_CONTENT.appendChild(controlsElement);
    this.RENDERER_CONTENT.appendChild(sectionElement);
    this.updateElements();
    if (interactive && isMobileLayout() && controlsHeightConfig !== 0) {
      setMobileControlsOpen(true, this.tabDisplayName(this.tabList[this.selectedTab]));
      this.updateControlsHeight();
    }
  }

  /** Create new sallite for current tab. */
  newSatellite() {
    if (this.selectedTab >= 0) {
      window.sendHubMessage("create-satellite", {
        uuid: this.tabList[this.selectedTab].controller.UUID,
        type: this.tabList[this.selectedTab].type
      });
    }
  }

  /** Whether the selected tab can be closed. The first tab (the home tab) stays, and so does the last other tab. */
  canCloseSelectedTab(): boolean {
    const tab = this.tabList[this.selectedTab];
    if (!tab || this.selectedTab < 1 || getTabDescriptor(tab.type).home) return false;
    return this.tabList.some((other, index) => index !== this.selectedTab && !getTabDescriptor(other.type).home);
  }

  /** The selected tab's name and the source lists that can take a field, for the phone's add-field prompt. */
  getFieldTargets(): { type: TabType; name: string; lists: SourceList[] } | null {
    const tab = this.tabList[this.selectedTab];
    if (!tab) return null;
    return {
      type: tab.type,
      name: this.tabDisplayName(tab),
      lists: SourceList.within(tab.controlsElement)
    };
  }

  /**
   * Adds a tab and puts a field in its first source list that takes it. A tab that can't take the
   * field is closed again, with the earlier selection restored, so the person is left where they were.
   */
  addTabWithField(type: TabType, key: string): { added: boolean; name: string } {
    const name = getTabName(type);
    const count = this.tabList.length;
    const previous = this.selectedTab;
    this.addTab(type);
    // Tab types that open once (Metadata) select the one that exists instead
    const created = this.tabList.length > count;
    if (created) {
      const list = SourceList.within(this.tabList[this.selectedTab].controlsElement).find((list) =>
        list.canAddField(key)
      );
      if (list !== undefined && list.addField(key)) {
        invalidateFrames();
        return { added: true, name };
      }
      this.close(this.selectedTab);
    }
    this.setSelected(previous);
    return { added: false, name };
  }

  /** Closes the specified tab. */
  close(index: number) {
    if (index < 1 || index > this.tabList.length - 1) return;

    const uuid = this.tabList[index].controller.UUID;
    this.satellitePending.delete(uuid);
    this.satelliteSendFailures.delete(uuid);
    this.tabList[index].controller.dispose?.();
    this.tabList[index].renderer.dispose?.();
    this.RENDERER_CONTENT.removeChild(this.tabList[index].sectionElement);
    this.tabList[index].measureElement?.remove();
    this.CONTROLS_CONTENT.removeChild(this.tabList[index].controlsElement);
    this.tabList.splice(index, 1);
    this.shownTabsCache = null;
    if (this.selectedTab > index) this.selectedTab--;
    if (this.selectedTab > this.tabList.length - 1) this.selectedTab = this.tabList.length - 1;
    this.updateElements();
  }

  /** Returns the index of the selected tab. */
  getSelectedTab(): number {
    return this.selectedTab;
  }

  /** Returns the type of the selected tab. */
  getSelectedTabType(): TabType {
    return this.tabList[this.selectedTab].type;
  }

  /** Changes which tab is currently selected. */
  setSelected(index: number) {
    if (index < 0 || index > this.tabList.length - 1) return;
    this.selectedTab = index;
    this.revealedTab = null; // Choosing a tab shows it, even the one already selected
    this.updateElements();
  }

  /** Moves the specified tab left or right. */
  shift(index: number, shift: number) {
    const minIndex = 1;
    if (index < minIndex) return;
    if (index + shift < minIndex) shift = minIndex - index;
    if (index + shift > this.tabList.length - 1) shift = this.tabList.length - 1 - index;
    if (this.selectedTab === index) {
      this.selectedTab += shift;
    } else if (index > this.selectedTab && shift <= this.selectedTab - index) {
      this.selectedTab++;
    } else if (index < this.selectedTab && shift >= this.selectedTab - index) {
      this.selectedTab--;
    }
    let tab = this.tabList.splice(index, 1)[0];
    this.tabList.splice(index + shift, 0, tab);
    this.shownTabsCache = null;
    this.updateElements();
  }

  /** Updates the list of active satellites for data publishing. */
  setActiveSatellites(activeSatellites: string[]) {
    this.activeSatellites = activeSatellites;
    for (const uuid of this.satellitePending.keys())
      if (!activeSatellites.includes(uuid)) this.satellitePending.delete(uuid);
    for (const uuid of this.satelliteSendFailures)
      if (!activeSatellites.includes(uuid)) this.satelliteSendFailures.delete(uuid);
    // A satellite that closes and reopens needs its first command again
    for (const uuid of this.satelliteSends.keys())
      if (!activeSatellites.includes(uuid)) this.satelliteSends.delete(uuid);
  }

  /** Check whether the UUID is associated with a tab. */
  isValidUUID(uuid: string) {
    for (let i = 0; i < this.tabList.length; i++) {
      if (uuid === this.tabList[i].controller.UUID) {
        return true;
      }
    }
    return false;
  }

  /** Renames a single tab. */
  renameTab(index: number, name: string) {
    let tab = this.tabList[index];
    if (name === getDefaultTabTitle(tab.type)) {
      name = "";
    }
    tab.title = name;
    const text = getTabIcon(tab.type) + " " + (name === "" ? getDefaultTabTitle(tab.type) : name);
    const label = tab.titleElement.lastElementChild;
    if (label) setText(label, name || getDefaultTabTitle(tab.type));
    else tab.titleElement.innerText = text;
    if (tab.sectionTitleElement) setText(tab.sectionTitleElement, text);
    this.layoutTabBar();
  }

  private setTabTitle(element: HTMLElement, type: TabType, title: string) {
    const icon = document.createElement("span");
    icon.className = "tab-icon";
    icon.textContent = getTabIcon(type);
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "tab-label";
    label.textContent = title;
    element.replaceChildren(icon, " ", label);
  }

  /** Adjusts the locked range and unit conversion for an axis on the selected tab. */
  editAxis(
    legend: string,
    lockedRange: [number, number] | [null, null] | null,
    unitConversion: Units.UIUnitOptions,
    filter: LineGraphFilter
  ) {
    this.tabList[this.selectedTab].controller.editAxis?.(legend, lockedRange, unitConversion, filter);
  }

  /** Clear the fields for an axis on the selected tab. */
  clearAxis(legend: string) {
    this.tabList[this.selectedTab].controller.clearAxis?.(legend);
  }

  /** Adds a satellite renderer's time range to the controller it belongs to. */
  addTableRange(controllerUUID: string, rendererUUID: string, range: [number, number] | null) {
    this.tabList
      .find((tab) => tab.controller.UUID === controllerUUID)
      ?.controller.addRendererRange?.(rendererUUID, range);
  }

  /** Whether the selected tab uses the left and right arrow keys itself (an unlocked video). */
  selectedTabCapturesArrowKeys(): boolean {
    return this.tabList[this.selectedTab].controller.capturesArrowKeys?.() ?? false;
  }

  /** Sends video data to all tabs that take it. */
  processVideoData(data: VideoData) {
    this.tabList.forEach((tab) => tab.controller.processVideoData?.(data));
  }

  private tabDisplayName(tab: Tabs["tabList"][number]): string {
    return tab.title === "" ? getTabName(tab.type) : tab.title;
  }

  private satelliteDisplayName(tab: Tabs["tabList"][number]): string {
    return getTabDescriptor(tab.type).home ? getTabName(tab.type) : this.tabDisplayName(tab);
  }

  private selectMobileDefault() {
    const type = TAB_DESCRIPTORS.find((descriptor) => descriptor.phoneDefault)?.type;
    if (type === undefined) return;
    const index = this.tabList.findIndex((tab) => tab.type === type);
    if (index >= 0) {
      this.selectedTab = index;
      return;
    }
    this.addTab(type);
    const { state } = DEFAULT_LAYOUTS[0];
    const defaults = state.tabs.tabs.find((tab) => tab.type === type);
    if (!defaults) return;
    // The bundled tab's limits are saved in its layout, not in the tab.
    this.layout.addLimits(migrateLayoutState(state.layout, [defaults]).channels);
    this.restoreTab(this.selectedTab, defaults);
  }

  /** The phone's section header shows the selected time and current values of a tab that reports them. */
  private updateMobileReadouts(tab: Tabs["tabList"][number]) {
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

  /** Updates the displayed elements based on the tab list. */
  private updateElements() {
    const mobile = isMobileLayout();

    // Sync section DOM order only when out of order to keep scrollTop intact
    const sectionsMatch =
      this.RENDERER_CONTENT.children.length === this.tabList.length &&
      this.tabList.every((item, index) => this.RENDERER_CONTENT.children[index] === item.sectionElement);
    if (!sectionsMatch) {
      this.tabList.forEach((item) => this.RENDERER_CONTENT.appendChild(item.sectionElement));
    }

    const isHome = (tab: Tabs["tabList"][number] | undefined) =>
      tab !== undefined && getTabDescriptor(tab.type).home === true;
    if (mobile && isHome(this.tabList[this.selectedTab]) && this.tabList.length > 1) {
      this.selectedTab = this.tabList.findIndex((tab) => !isHome(tab));
    }

    const titles = this.tabList.map((tab) => tab.titleElement);
    if (
      titles.length !== this.TAB_BAR.children.length ||
      titles.some((title, i) => title !== this.TAB_BAR.children[i])
    ) {
      this.TAB_BAR.replaceChildren(...titles);
    }
    this.tabList.forEach((item, index) => {
      const selected = index === this.selectedTab;
      const hideDoc = mobile && isHome(item) && this.tabList.length > 1;
      setHidden(item.titleElement, hideDoc);
      item.titleElement.classList.toggle("tab-selected", selected);
      if (selected) {
        item.titleElement.setAttribute("aria-current", "true");
      } else {
        item.titleElement.removeAttribute("aria-current");
      }
      setHidden(item.sectionElement, !selected);
      if (item.measureElement) setHidden(item.measureElement, !selected);
      setHidden(item.rendererElement, !selected);
      setHidden(item.controlsElement, !selected);
    });
    if (mobile && isMobileControlsOpen() && this.tabList[this.selectedTab]) {
      setMobileControlsOpen(true, this.tabDisplayName(this.tabList[this.selectedTab]));
    }

    this.layoutTabBar();
    // Selection and topology can change the controls height and timeline.
    this.updateTimelineVisibility();
    this.updateControlsHeight();
  }

  /** Whether the shown tab draws a time axis that scrolls with the live edge. */
  followsLiveTime(): boolean {
    return this.getShownTabs().some(
      ({ tab, activeLocal }) => activeLocal && (tab.controller.followsLiveTime?.() ?? false)
    );
  }

  /** A tab can navigate time itself (Line Graph's plot). The phone still needs playback controls for it. */
  private updateTimelineVisibility() {
    const tab = this.tabList[this.selectedTab];
    const mobile = isMobileLayout();
    const footer = getTabDescriptor(tab.type).phoneFooter;
    const hasMobileData = mobile && footer !== "none" && window.log.getFieldKeys().length > 0;
    const show = tab.controller.showTimeline() || (hasMobileData && footer === "timeline");
    setRootProperty("--show-timeline", show ? "1" : "0");
    setHidden(this.TIMELINE_CONTAINER, !show);
    // The phone's footer also holds playback and the live status, so it stays while either has something to show
    const empty = String(mobile && !show && !hasMobileData && this.LIVE_CONTROL.hidden);
    if (this.TRANSPORT.dataset.empty !== empty) this.TRANSPORT.dataset.empty = empty;
  }
}
