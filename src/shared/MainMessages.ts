// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// The messages between the pages (hub, satellite, popups) and the main process. Electron's main process
// (src/main/electron) and Lite's (src/main/lite) both handle these maps, so a message one of them forgets, or a
// misspelled name, fails `npm run typecheck`. Each map goes from a message name to its data; `undefined` means the
// message carries none.

import { AdvantageScopeAssets } from "./AdvantageScopeAssets";
import ButtonRect from "./ButtonRect";
import ExportOptions from "./ExportOptions";
import { Field2dCameraMode } from "./Field2dCameraMode";
import { HubState } from "./HubState";
import LineGraphFilter from "./LineGraphFilter";
import { LiveSourceInfo } from "./LiveSourceInfo";
import { MessageSender } from "./NamedMessage";
import Preferences from "./Preferences";
import { SourceListConfig, SourceListItemState, SourceListTypeMemory } from "./SourceListConfig";
import TabType from "./TabType";
import { TracksidePatch } from "./Trackside";
import { ArchiveRun, RunRef } from "./mur/archive";
import { JobState } from "./mur/archiveJob";
import { Units } from "./units";

// DATA SHAPES

/** A dialog's text. */
export interface DialogText {
  title: string;
  content: string;
}

/** What a hub shows, reported every time it changes. */
export interface ViewSource {
  /** Live telemetry is arriving, not just a connection object. */
  live: boolean;
  run: RunRef | null;
  /** The MUR server this window connected to this session, or null before any MUR connection. */
  archiveAddress: string | null;
}

/** A Trackside tile's critical limits, offered in its field menu. */
export interface CriticalLimitsPrompt {
  uuid: string;
  unit: string;
  limits: { low?: number; high?: number };
}

/** The numeric axis menu of a line graph. */
export interface NumericAxisPrompt {
  rect: ButtonRect;
  legend: "left" | "right";
  lockedRange: [number, number] | null;
  autoUnitGroup: string | "none" | "inconsistent";
  autoUnitSelected: string | null;
  autoUnitDefault: string | null;
  unitConversion: Units.UIUnitOptions;
  filter: LineGraphFilter;
  config: SourceListConfig;
}

/** The discrete axis menu of a line graph. */
export interface DiscreteAxisPrompt {
  rect: ButtonRect;
  legend: "discrete";
  showRobotMode: boolean;
  lapMode: string;
  config: SourceListConfig;
}

/** A change to one axis of a line graph, chosen in its menu. */
export interface AxisEdit {
  legend: string;
  /** `[null, null]` locks the axis to the range it shows now. */
  lockedRange: [number, number] | [null, null] | null;
  unitConversion: Units.UIUnitOptions;
  filter: LineGraphFilter;
}

/** A selection setter a satellite calls on its hub's selection. */
export type SelectionSetterCall =
  | { name: "setHoveredTime"; args: [number | null] }
  | { name: "setSelectedTime"; args: [number] }
  | { name: "stepCycle"; args: [boolean] }
  | { name: "setGrabZoomRange"; args: [[number, number] | null] }
  | { name: "applyTimelineScroll"; args: [number, number, number] }
  | {
      name: "goIdle" | "play" | "pause" | "togglePlayback" | "lock" | "unlock" | "toggleLock" | "finishGrabZoom";
      args?: [];
    };

/** A sector double-clicked on a line graph's split bar. */
export interface SectorFocus {
  lap: number;
  range: [number, number];
}

/** A satellite's saved state. */
export interface SatelliteState {
  type: TabType | null;
  visualizer: unknown;
}

/** A pop-out's new frame: a whole command, or a Trackside patch against the revision the pop-out drew last. */
export type SatelliteUpdate = { uuid: string; title: string; revision: string } & (
  | { command: unknown; patch?: undefined; baseRevision?: undefined }
  | { patch: TracksidePatch; baseRevision: string; command?: undefined }
);

/** A frame sent to a pop-out window. */
export type SatelliteRender = { title: string; revision?: string } & (
  | { command: unknown; patch?: undefined; baseRevision?: undefined }
  | { patch: TracksidePatch; baseRevision: string; command?: undefined }
);

/** Log file contents read by the main process for a historical source. */
export type HistoricalData =
  | { uuid: string; files: (Uint8Array | null)[]; error: string | null; csvSize?: number }
  | { uuid: string; csvRead: { id: number; data: Uint8Array } | { id: number; error: string } };

/** Progress of a video the main process is decoding. */
export type VideoData =
  | { uuid: string }
  | { uuid: string; error: true }
  | { uuid: string; imgFolder: string; fps: number; totalFrames: number | null; completedFrames: number | null };

// HUB

/** Messages a renderer sends; renderers run in hubs and in pop-outs, so both maps carry these. */
export interface RendererToMain {
  error: DialogText;
  "export-console": string;
  "ask-2d-camera": { position: [number, number]; selectedIndex: Field2dCameraMode };
  "update-preferences": Partial<Preferences>;
}

/** Messages from a hub page to the main process. */
export interface HubToMain extends RendererToMain {
  show: undefined;
  alert: DialogText;
  "set-view-source": ViewSource;
  /** Not sent by the hub itself; tools/screenshot.mjs opens the popup with it. */
  "open-download-runs": undefined;
  "copy-run-link": RunRef;
  "show-open-log": undefined;
  "open-files-request": { files: string[] };
  "export-layout": { id: number; state: HubState };
  "save-state": HubState;
  "save-type-memory": SourceListTypeMemory;
  "set-live-sources": LiveSourceInfo[];
  "historical-start": { uuid: string; path: string };
  "historical-start-raw": { uuid: string; data: Uint8Array; extension: string };
  "historical-csv-read": { uuid: string; id: number; offset: number; length: number };
  "historical-csv-close": { uuid: string };
  "open-link": string;
  "ask-open-sidebar-context-menu": { title: string; fullTitle: string; position: [number, number] };
  "ask-open-tuning-context-menu": { isTuningMode: boolean; values: string; position: [number, number] };
  "open-app-menu": { index: number; rect: ButtonRect };
  "close-app-menu": { index: number };
  "ask-playback-options": { speed: number; looping: boolean; rect: ButtonRect };
  "ask-new-tab": ButtonRect;
  /** `tabs` holds each tab's menu label, or null for a tab the bar hides. */
  "ask-tab-list": { rect: ButtonRect; tabs: (string | null)[]; selected: number };
  "source-list-type-prompt": {
    uuid: string;
    config: SourceListConfig;
    state: SourceListItemState;
    rect: ButtonRect;
    criticalLimits?: CriticalLimitsPrompt;
  };
  "source-list-clear-prompt": { uuid: string; rect: ButtonRect };
  "source-list-help": SourceListConfig;
  "ask-edit-axis": NumericAxisPrompt | DiscreteAxisPrompt;
  "ask-rename-tab": { index: number; name: string; rect: ButtonRect };
  "create-satellite": { uuid: string; type: TabType };
  "update-satellite": SatelliteUpdate;
  "prompt-export": { path: string | null; incompleteWarning: boolean; supportsAkit: boolean };
  "write-export": { path: string; content: string | Uint8Array };
  "set-exporting": boolean;
  "select-video": { uuid: string };
  "update-touch-bar-slider": number;
}

/** Messages from the main process to a hub page. */
export interface MainToHub {
  "show-when-ready": undefined;
  /** Lite asks for the layout to save; the hub answers with "export-layout" and this id. */
  "export-layout": number;
  "restore-state": HubState;
  /** A bundled layout's id; Lite's ?layout= link adds `ifMissing` so a bookmarked link doesn't add copies. */
  "add-default-layout": string | { id: string; ifMissing?: boolean };
  "restore-type-memory": SourceListTypeMemory;
  "set-fullscreen": boolean;
  "set-focused": boolean;
  "set-battery": boolean;
  "set-version": { platform: string; platformRelease: string; platformArch: string; appVersion: string };
  "set-preferences": Preferences;
  /** Lite: true while a ?run= link opens, false once it has opened or was abandoned. */
  "hold-live-auto-start": boolean;
  "set-assets": AdvantageScopeAssets;
  "set-active-satellites": string[];
  "call-selection-setter": SelectionSetterCall & { uuid: string };
  "sector-zoom": { uuid: string; focus: SectorFocus };
  "zoom-enabled": undefined;
  "historical-data": HistoricalData;
  "open-files": { files: string[]; merge: boolean; run?: RunRef };
  "run-link-copied": { ok: boolean; link: string };
  "show-connect-dialog": undefined;
  "start-live": "robot" | "sim";
  "set-playback-options": { speed: number; looping: boolean };
  "toggle-sidebar": undefined;
  "toggle-controls": undefined;
  "new-tab": TabType;
  "mobile-keyboard": boolean;
  "new-satellite": undefined;
  "move-tab": number;
  "shift-tab": number;
  "close-tab": undefined;
  "select-tab": number;
  "rename-tab": { index: number; name: string };
  "source-list-type-response": { uuid: string; state: SourceListItemState };
  "source-list-clear-response": { uuid: string };
  "set-robot-mode-visible": { showRobotMode: boolean };
  "edit-trackside-limits": { uuid: string; key: string; limits: { low?: number; high?: number } };
  "edit-axis": AxisEdit;
  "clear-axis": string;
  "set-2d-camera": Field2dCameraMode;
  "add-table-range": { controllerUUID: string; rendererUUID: string; range: [number, number] | null };
  "video-data": VideoData;
  "start-export": undefined;
  "cancel-export": undefined;
  "prepare-export": { path: string; options: ExportOptions };
  "finish-export": undefined;
  "update-touch-bar-slider": number;
}

// SATELLITE (desktop pop-out windows)

/** Messages from a pop-out page to the main process. */
export interface SatelliteToMain extends RendererToMain {
  "set-aspect-ratio": { aspectRatio: number | null; lock: boolean };
  "add-table-range": { uuid: string; range: [number, number] | null };
  "save-state": SatelliteState;
  "sector-zoom": SectorFocus;
  "call-selection-setter": SelectionSetterCall;
  "open-link": string;
}

/** Messages from the main process to a pop-out page. */
export interface MainToSatellite {
  "set-assets": AdvantageScopeAssets;
  "set-preferences": Preferences;
  "set-battery": boolean;
  "set-type": TabType;
  "restore-state": SatelliteState;
  render: SatelliteRender;
  "set-2d-camera": Field2dCameraMode;
}

// POPUPS

/** Messages from the Download runs popup (www/download.html) to the main process. */
export interface DownloadToMain {
  load: { before: string | null };
  download: string[];
  open: { name: string; how: "replace" | "newTab" };
  retry: undefined;
  "cancel-job": undefined;
  "copy-link": string;
  close: undefined;
}

/** Messages from the main process to the Download runs popup. */
export interface MainToDownload {
  /** `process.platform` on desktop, "lite" in the browser. */
  "set-platform": string;
  /** `run` is the open run's name when it belongs to the listed vehicle. */
  "set-context": { live: boolean; run: string | null };
  "set-runs": { runs: ArchiveRun[]; next: string | null; append: boolean };
  "list-error": string;
  /** Desktop before any MUR connection: there is no server to list. */
  "need-connection": undefined;
  "set-job": JobState | null;
  /** A ?run= link: open this run straight away. */
  "start-open": string;
  "link-copied": { ok: boolean; link: string };
  "set-focused": boolean;
}

/** Messages from the main process to the source list help popup (www/sourceListHelp.html). */
export interface MainToSourceListHelp {
  "set-config": SourceListConfig;
}

declare global {
  interface Window {
    /**
     * Sends a message the hub and the pop-outs both send, for the renderers they share. Each page assigns its own
     * sender, so the main process gets the message in its own page's map.
     */
    sendMainMessage: MessageSender<RendererToMain>;
    /** The hub page's sender: only the hub's messages. Set by hub.ts. */
    sendHubMessage: MessageSender<HubToMain>;
    /** A pop-out page's sender: only a pop-out's messages. Set by satellite.ts. */
    sendSatelliteMessage: MessageSender<SatelliteToMain>;
  }
}
