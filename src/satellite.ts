// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { frameTask } from "./hub/FrameScheduler";
import { currentColorScheme } from "./shared/ColorScheme";
import { MainToSatellite, SatelliteRender } from "./shared/MainMessages";
import { NamedMessage } from "./shared/NamedMessage";
import Preferences from "./shared/Preferences";
import { inlineStatus, RenderGuard } from "./shared/RenderGuard";
import { SATELLITE_TABS } from "./shared/SatelliteTabs";
import Selection, { SelectionMode } from "./shared/Selection";
import TabType, { getAllTabTypes, getTabIcon, rendererTemplateId } from "./shared/TabType";
import { LAYOUT_SIZE_EVENT } from "./shared/domWrite";
import { makeRenderContext, RenderContext, renderContextForTab } from "./shared/renderers/RenderContext";
import TabRenderer from "./shared/renderers/TabRenderer";
import { htmlEncode } from "./shared/util";

const renderGuard = new RenderGuard();
function guardedRender(action: () => void) {
  renderGuard.run(
    action,
    () => inlineStatus(document.body, "Unable to display this tab. Check its fields and options in the main window."),
    () => inlineStatus(document.body, "")
  );
}

const MAX_ASPECT_RATIO = 5;
const SAVE_PERIOD_MS = 250;

declare global {
  interface Window {
    preferences: Preferences | null;
    isBattery: boolean;
    selection: Selection;
  }
}

window.isBattery = false;

let renderer: TabRenderer | null = null;
let type: TabType | null = null;
let title: string | null = null;
let messagePort: MessagePort | null = null;
let lastAspectRatio: number | null = null;
let lastCommand: any = null;
let lastRevision: string | undefined = undefined;

/** Updates the current visualizer based on the type. */
function updateVisualizer() {
  renderer = null;
  if (type === null || !getAllTabTypes().includes(type)) return;

  // Update visible elements
  document.querySelectorAll<HTMLElement>("body > [id^='renderer']").forEach((element) => {
    element.hidden = element.id !== rendererTemplateId(type!);
  });

  // Create renderer
  renderer = SATELLITE_TABS[type].createRenderer(document.getElementById(rendererTemplateId(type)) as HTMLElement);
}

window.sendSatelliteMessage = (name: string, data?: unknown) => {
  messagePort?.postMessage({ name, data });
};
// The renderers a pop-out shares with the hub send through this
window.sendMainMessage = window.sendSatelliteMessage;

window.addEventListener("sector-zoom", (event) => {
  window.sendSatelliteMessage("sector-zoom", (event as CustomEvent).detail);
});

window.addEventListener("message", (event) => {
  if (event.data === "port") {
    messagePort = event.ports[0];
    messagePort.onmessage = (event) => {
      const message = event.data as NamedMessage<MainToSatellite>;
      switch (message.name) {
        case "set-preferences":
          window.preferences = message.data;
          break;

        case "set-battery":
          window.isBattery = message.data;
          break;

        case "set-type":
          type = message.data;
          lastCommand = null;
          lastRevision = undefined; // A new visualizer has drawn nothing yet
          updateVisualizer();
          scheduleSaveState();
          break;

        case "restore-state":
          type = message.data.type;
          lastCommand = null;
          lastRevision = undefined;
          updateVisualizer();
          renderer?.restoreState(message.data.visualizer);
          scheduleSaveState();
          break;

        case "render": {
          const frame: SatelliteRender = message.data;
          // A replayed revision (window shown or restored) is already on screen
          if (frame.revision !== undefined && frame.revision === lastRevision) break;
          const patch = frame.patch;
          // Only a tab with a satellite encoding sends patches, each against the command drawn before it
          const encoding = type !== null ? SATELLITE_TABS[type]?.encoding : undefined;
          if (patch && (!encoding || lastCommand === null || lastRevision !== frame.baseRevision)) break;
          lastRevision = frame.revision;
          // Update title
          let titleElement = document.getElementsByTagName("title")[0] as HTMLElement;
          let newTitle = frame.title;
          if (newTitle !== title) {
            titleElement.innerHTML =
              (type !== null ? getTabIcon(type) + " " : "") + htmlEncode(newTitle) + " &mdash; mur-voir";
            title = newTitle;
          }

          // Render frame
          // Commands change a visualizer's saved state only when it first draws; input covers the rest
          if (lastCommand === null) scheduleSaveState();
          lastCommand = patch ? encoding!.apply(lastCommand, patch) : frame.command;
          if (renderer) {
            guardedRender(() => renderer!.render(lastCommand, satelliteRenderContext(), patch));
            let aspectRatio = renderer.getAspectRatio();
            processAspectRatio(aspectRatio);
            reportTimestampRange(false);
          }
          break;
        }

        default: {
          const unknown: never = message;
          console.warn("Unknown message from main process", unknown);
          break;
        }
      }
    };
  }
});

let renderContext: RenderContext | null = null;

/** A satellite is a wide window of its own, with no controller and no tab chrome. */
function satelliteRenderContext(): RenderContext {
  renderContext = makeRenderContext(renderContext, {
    layout: "desktop",
    colorScheme: currentColorScheme(),
    satellite: true,
    touchGestures: false
  });
  return type === null ? renderContext : renderContextForTab(renderContext, type);
}

function redrawLastCommand() {
  if (renderer === null || lastCommand === null) {
    return;
  }
  guardedRender(() => renderer!.render(lastCommand, satelliteRenderContext()));
  let aspectRatio = renderer.getAspectRatio();
  if (aspectRatio) processAspectRatio(aspectRatio);
}
window.addEventListener("resize", redrawLastCommand);
window.addEventListener(LAYOUT_SIZE_EVENT, redrawLastCommand);

function processAspectRatio(aspectRatio: number | null) {
  if (aspectRatio !== lastAspectRatio) {
    lastAspectRatio = aspectRatio;
    if (aspectRatio !== null) {
      if (aspectRatio > MAX_ASPECT_RATIO) aspectRatio = MAX_ASPECT_RATIO;
      if (aspectRatio < 1 / MAX_ASPECT_RATIO) aspectRatio = 1 / MAX_ASPECT_RATIO;
    }
    window.sendSatelliteMessage("set-aspect-ratio", { aspectRatio });
  }
}

/** A renderer that shows part of the log (Table) tells the hub's controller which range to load. */
function reportTimestampRange(closing: boolean) {
  if (!renderer?.getTimestampRange || renderer.UUID === undefined) return;
  window.sendSatelliteMessage("add-table-range", {
    uuid: renderer.UUID,
    range: closing ? null : renderer.getTimestampRange()
  });
}

window.addEventListener("beforeunload", () => reportTimestampRange(true));

window.addEventListener("keydown", (event) => {
  if (
    event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLTextAreaElement ||
    (event.target instanceof HTMLElement && event.target.isContentEditable)
  ) {
    return;
  }
  switch (event.code) {
    case "Space":
      event.preventDefault();
      window.selection.togglePlayback();
      break;

    case "KeyL":
      event.preventDefault();
      window.selection.toggleLock();
      break;

    case "ArrowLeft":
    case "ArrowRight":
      event.preventDefault();
      window.selection.stepCycle(event.code === "ArrowRight");
      break;
  }
});

// The visualizer's state changes through input and commands, so check shortly after either instead of on a
// timer; an idle satellite then never wakes for it. Only changes are sent.
let lastSavedState = "";
const stateSave = frameTask(
  "state save",
  () => {
    const state = { type: type, visualizer: renderer?.saveState() };
    const serialized = JSON.stringify(state);
    if (serialized === lastSavedState) return;
    lastSavedState = serialized;
    window.sendSatelliteMessage("save-state", state);
  },
  { period: SAVE_PERIOD_MS, trigger: "requests", deadline: "first" }
);
function scheduleSaveState() {
  stateSave.request(SAVE_PERIOD_MS);
}
for (const event of ["pointerup", "wheel", "keyup", "resize", "change"]) {
  window.addEventListener(event, scheduleSaveState, { capture: true, passive: true });
}

// Mock selection, send setter calls back to hub

class MockSelection implements Selection {
  getMode(): SelectionMode {
    throw new Error("Method not implemented.");
  }

  getHoveredTime(): number | null {
    throw new Error("Method not implemented.");
  }

  setHoveredTime(value: number | null): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "setHoveredTime", args: [value] });
  }

  getSelectedTime(): number | null {
    throw new Error("Method not implemented.");
  }

  setSelectedTime(time: number): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "setSelectedTime", args: [time] });
  }

  goIdle(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "goIdle", args: [] });
  }

  play(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "play", args: [] });
  }

  pause(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "pause", args: [] });
  }

  togglePlayback(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "togglePlayback", args: [] });
  }

  lock(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "lock", args: [] });
  }

  unlock(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "unlock", args: [] });
  }

  toggleLock(): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "toggleLock", args: [] });
  }

  stepCycle(isForward: boolean): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "stepCycle", args: [isForward] });
  }

  setLiveConnected(timeSupplier: () => number): void {
    throw new Error("Method not implemented.");
  }

  setLiveDisconnected(): void {
    throw new Error("Method not implemented.");
  }
  resetLiveSegment(): void {
    throw new Error("Method not implemented.");
  }

  setVideoTime(): void {
    throw new Error("Method not implemented.");
  }

  getCurrentLiveTime(): number | null {
    throw new Error("Method not implemented.");
  }

  getRenderTime(): number | null {
    throw new Error("Method not implemented.");
  }

  setPlaybackSpeed(speed: number): void {
    throw new Error("Method not implemented.");
  }

  setPlaybackLooping(looping: boolean): void {
    throw new Error("Method not implemented.");
  }

  setGrabZoomRange(range: [number, number] | null) {
    window.sendSatelliteMessage("call-selection-setter", { name: "setGrabZoomRange", args: [range] });
  }

  getGrabZoomRange(): [number, number] | null {
    throw new Error("Method not implemented.");
  }

  finishGrabZoom() {
    window.sendSatelliteMessage("call-selection-setter", { name: "finishGrabZoom" });
  }

  getTimelineRange(): [number, number] {
    throw new Error("Method not implemented.");
  }

  getTimelineIsMaxZoom(): boolean {
    throw new Error("Method not implemented.");
  }

  setTimelineRange(range: [number, number], lockMaxZoom: boolean) {
    throw new Error("Method not implemented.");
  }

  applyTimelineScroll(dx: number, dy: number, widthPixels: number): void {
    window.sendSatelliteMessage("call-selection-setter", { name: "applyTimelineScroll", args: [dx, dy, widthPixels] });
  }
}

window.selection = new MockSelection();
