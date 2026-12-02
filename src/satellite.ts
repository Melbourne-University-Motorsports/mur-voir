// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { AdvantageScopeAssets } from "./shared/AdvantageScopeAssets";
import { currentColorScheme } from "./shared/ColorScheme";
import NamedMessage from "./shared/NamedMessage";
import Preferences from "./shared/Preferences";
import { inlineStatus, RenderGuard } from "./shared/RenderGuard";
import Selection, { SelectionMode } from "./shared/Selection";
import TabType, { getAllTabTypes, getTabIcon } from "./shared/TabType";
import { applyTracksidePatch } from "./shared/Trackside";
import { LAYOUT_SIZE_EVENT } from "./shared/domWrite";
import CarDynamicsRenderer from "./shared/renderers/CarDynamicsRenderer";
import CellsRenderer from "./shared/renderers/CellsRenderer";
import ConsoleRenderer from "./shared/renderers/ConsoleRenderer";
import DocumentationRenderer from "./shared/renderers/DocumentationRenderer";
import DriverInputsRenderer from "./shared/renderers/DriverInputsRenderer";
import Field2dRenderer from "./shared/renderers/Field2dRenderer";
import LapRenderer from "./shared/renderers/LapRenderer";
import LineGraphRenderer from "./shared/renderers/LineGraphRenderer";
import MetadataRenderer from "./shared/renderers/MetadataRenderer";
import PointsRenderer from "./shared/renderers/PointsRenderer";
import { makeRenderContext, RenderContext, renderContextForTab } from "./shared/renderers/RenderContext";
import StatisticsRenderer from "./shared/renderers/StatisticsRenderer";
import TabRenderer from "./shared/renderers/TabRenderer";
import TableRenderer from "./shared/renderers/TableRenderer";
import TracksideRenderer from "./shared/renderers/TracksideRenderer";
import VideoRenderer from "./shared/renderers/VideoRenderer";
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
    assets: AdvantageScopeAssets | null;
    preferences: Preferences | null;
    isBattery: boolean;
    selection: Selection;
    sendMainMessage: (name: string, data?: any) => void;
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
    element.hidden = element.id !== "renderer" + type!.toString();
  });

  // Create renderer
  let root = document.getElementById("renderer" + type.toString()) as HTMLElement;
  switch (type) {
    case TabType.Documentation:
      renderer = new DocumentationRenderer(root);
      break;
    case TabType.LineGraph:
      renderer = new LineGraphRenderer(root, false);
      break;
    case TabType.Field2d:
      renderer = new Field2dRenderer(root);
      break;
    case TabType.Table:
      renderer = new TableRenderer(root, false);
      break;
    case TabType.Console:
      renderer = new ConsoleRenderer(root, false);
      break;
    case TabType.Statistics:
      renderer = new StatisticsRenderer(root);
      break;
    case TabType.Video:
      renderer = new VideoRenderer(root);
      break;
    case TabType.Cells:
      renderer = new CellsRenderer(root);
      break;
    case TabType.Trackside:
      renderer = new TracksideRenderer(root);
      break;
    case TabType.Points:
      renderer = new PointsRenderer(root);
      break;
    case TabType.DriverInputs:
      renderer = new DriverInputsRenderer(root);
      break;
    case TabType.CarDynamics:
      renderer = new CarDynamicsRenderer(root);
      break;
    case TabType.TrackMap:
    case TabType.Laps:
      renderer = new LapRenderer(root, false);
      break;
    case TabType.Metadata:
      renderer = new MetadataRenderer(root);
      break;
  }
}

window.sendMainMessage = (name: string, data?: any) => {
  if (messagePort !== null) {
    let message: NamedMessage = { name: name, data: data };
    messagePort.postMessage(message);
  }
};

window.addEventListener("sector-zoom", (event) => {
  window.sendMainMessage("sector-zoom", (event as CustomEvent).detail);
});

window.addEventListener("message", (event) => {
  if (event.data === "port") {
    messagePort = event.ports[0];
    messagePort.onmessage = (event) => {
      let message: NamedMessage = event.data;
      switch (message.name) {
        case "set-assets":
          window.assets = message.data;
          break;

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

        case "render":
          // A replayed revision (window shown or restored) is already on screen
          if (message.data.revision !== undefined && message.data.revision === lastRevision) break;
          const patch = message.data.patch;
          if (patch && (lastCommand === null || lastRevision !== message.data.baseRevision)) break;
          lastRevision = message.data.revision;
          // Update title
          let titleElement = document.getElementsByTagName("title")[0] as HTMLElement;
          let newTitle = message.data.title;
          if (newTitle !== title) {
            titleElement.innerHTML =
              (type !== null ? getTabIcon(type) + " " : "") + htmlEncode(newTitle) + " &mdash; mur-voir";
            title = newTitle;
          }

          // Render frame
          // Commands change a visualizer's saved state only when it first draws; input covers the rest
          if (lastCommand === null) scheduleSaveState();
          lastCommand = patch ? applyTracksidePatch(lastCommand, patch) : message.data.command;
          if (renderer) {
            guardedRender(() => {
              if (patch && renderer instanceof TracksideRenderer)
                renderer.render(lastCommand, satelliteRenderContext(), patch);
              else renderer!.render(lastCommand, satelliteRenderContext());
            });
            let aspectRatio = renderer.getAspectRatio();
            processAspectRatio(aspectRatio);

            // Update table range
            if (type === TabType.Table) {
              let tableRenderer = renderer as TableRenderer;
              window.sendMainMessage("add-table-range", {
                uuid: tableRenderer.UUID,
                range: tableRenderer.getTimestampRange()
              });
            }
          }
          break;

        case "set-2d-camera":
          if (type === TabType.Field2d) {
            (renderer as Field2dRenderer).set2DCamera(message.data);
            scheduleSaveState(); // The camera mode is part of the saved state
          }
          break;

        default:
          console.warn("Unknown message from main process", message);
          break;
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
    window.sendMainMessage("set-aspect-ratio", { aspectRatio, lock: type !== TabType.Field2d });
  }
}

window.addEventListener("beforeunload", () => {
  if (type === TabType.Table) {
    let tableRenderer = renderer as TableRenderer;
    window.sendMainMessage("add-table-range", {
      uuid: tableRenderer.UUID,
      range: null
    });
  }
});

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
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSaveState() {
  if (saveTimer !== null) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const state = { type: type, visualizer: renderer?.saveState() };
    const serialized = JSON.stringify(state);
    if (serialized === lastSavedState) return;
    lastSavedState = serialized;
    window.sendMainMessage("save-state", state);
  }, SAVE_PERIOD_MS);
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
    window.sendMainMessage("call-selection-setter", { name: "setHoveredTime", args: [value] });
  }

  getSelectedTime(): number | null {
    throw new Error("Method not implemented.");
  }

  setSelectedTime(time: number): void {
    window.sendMainMessage("call-selection-setter", { name: "setSelectedTime", args: [time] });
  }

  goIdle(): void {
    window.sendMainMessage("call-selection-setter", { name: "goIdle", args: [] });
  }

  play(): void {
    window.sendMainMessage("call-selection-setter", { name: "play", args: [] });
  }

  pause(): void {
    window.sendMainMessage("call-selection-setter", { name: "pause", args: [] });
  }

  togglePlayback(): void {
    window.sendMainMessage("call-selection-setter", { name: "togglePlayback", args: [] });
  }

  lock(): void {
    window.sendMainMessage("call-selection-setter", { name: "lock", args: [] });
  }

  unlock(): void {
    window.sendMainMessage("call-selection-setter", { name: "unlock", args: [] });
  }

  toggleLock(): void {
    window.sendMainMessage("call-selection-setter", { name: "toggleLock", args: [] });
  }

  stepCycle(isForward: boolean): void {
    window.sendMainMessage("call-selection-setter", { name: "stepCycle", args: [isForward] });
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
    window.sendMainMessage("call-selection-setter", { name: "setGrabZoomRange", args: [range] });
  }

  getGrabZoomRange(): [number, number] | null {
    throw new Error("Method not implemented.");
  }

  finishGrabZoom() {
    window.sendMainMessage("call-selection-setter", { name: "finishGrabZoom" });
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
    window.sendMainMessage("call-selection-setter", { name: "applyTimelineScroll", args: [dx, dy, widthPixels] });
  }
}

window.selection = new MockSelection();
