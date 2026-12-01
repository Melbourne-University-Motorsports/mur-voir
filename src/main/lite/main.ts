// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import TinyPopupMenu, { MenuItem, Submenu } from "tiny-popup-menu";
import WorkerManager from "../../hub/WorkerManager";
import { AdvantageScopeAssets } from "../../shared/AdvantageScopeAssets";
import { BUILD_DATE, COPYRIGHT, LITE_VERSION } from "../../shared/buildConstants";
import ButtonRect from "../../shared/ButtonRect";
import { ensureThemeContrast } from "../../shared/Colors";
import { applyColorScheme } from "../../shared/ColorScheme";
import { DEFAULT_LAYOUTS, getDefaultLayout } from "../../shared/DefaultLayouts";
import { Field2dCameraMode } from "../../shared/Field2dCameraMode";
import { HubState } from "../../shared/HubState";
import LineGraphFilter from "../../shared/LineGraphFilter";
import { LiveSourceInfo } from "../../shared/LiveSourceInfo";
import {
  archiveBase,
  ArchiveClient,
  ArchiveError,
  MemorySink,
  readRunParam,
  runLink,
  RunRef,
  sameRun,
  withRunParam
} from "../../shared/mur/archive";
import type { CsvTableSetup } from "../../shared/mur/archiveCsv";
import { ArchiveJob, JobKind, JobSink } from "../../shared/mur/archiveJob";
import NamedMessage from "../../shared/NamedMessage";
import { DEFAULT_PREFS, mergePreferences } from "../../shared/Preferences";
import { SourceListConfig, SourceListItemState, SourceListTypeMemory } from "../../shared/SourceListConfig";
import {
  getDefaultTabTitle,
  getTabAccelerator,
  getTabIcon,
  LITE_COMPATIBLE_TABS,
  NEW_TAB_TYPES
} from "../../shared/TabType";
import { applyThemeMode, isDarkMode } from "../../shared/ThemeMode";
import { Units } from "../../shared/units";
import { htmlEncode } from "../../shared/util";
import { GITHUB_REPOSITORY } from "../github";
import { loadAssets } from "./assetLoader";
import { LocalStorageKeys } from "./localStorageKeys";

let HUB_FRAME: HTMLIFrameElement;
let POPUP_FRAME: HTMLIFrameElement;
let POINTER_BLOCK: HTMLElement;
let TOO_SMALL_WARNING: HTMLElement;
let MOBILE_WARNING: HTMLElement;
let MENU_ANCHOR: HTMLElement;

let hubPort: MessagePort | null = null;
let popupMenu = new TinyPopupMenu();
let assetsPromise: Promise<AdvantageScopeAssets>;
let liveSources: LiveSourceInfo[] = []; // From LiveSourceRegistry, reported by the hub
let popupRequiresForceClose = false;
let popupCloseCallback: (() => void) | null = null;

// Download runs (see openDownloadRuns)
/** The popup lists the default vehicle; a ?run= link for another vehicle opens through its own client. */
const archiveClient = new ArchiveClient(archiveBase(window.location.origin));
const clientFor = (vehicle: string) =>
  vehicle === archiveClient.vehicle ? archiveClient : new ArchiveClient(archiveClient.base, undefined, vehicle);
let archivePort: MessagePort | null = null;
let archiveJob: ArchiveJob | null = null;
/** What the hub shows: live telemetry arriving, and the run open from the archive. */
let viewSource: { live: boolean; run: RunRef | null } = { live: false, run: null };
/** A run named by ?run= on load that hasn't opened yet; the URL keeps it until it opens or is abandoned. */
let pendingLinkRun: RunRef | null = null;

/**
 * Applies the saved theme and color scheme to this page, the hub and the open popup. The stylesheets and canvases
 * follow, so a change applies without a reload.
 */
function applyLiteLook() {
  const prefs = { ...DEFAULT_PREFS };
  const raw = localStorage.getItem(LocalStorageKeys.PREFS);
  if (raw !== null) mergePreferences(prefs, JSON.parse(raw));
  applyThemeMode(prefs.theme); // Includes the frames
  for (const doc of [document, HUB_FRAME?.contentDocument, POPUP_FRAME?.contentDocument]) {
    if (doc?.documentElement) applyColorScheme(prefs.colorScheme, doc);
  }
}

function menuLabel(label: string, shortcut: string) {
  return document.body.classList.contains("phone-hub") ? label : `${label} (${shortcut})`;
}

function newTabMenuItems(): MenuItem[] {
  return NEW_TAB_TYPES.filter((type) => LITE_COMPATIBLE_TABS.includes(type)).map((type) => ({
    content: menuLabel(
      `${getTabIcon(type)} ${getDefaultTabTitle(type)}`,
      getTabAccelerator(type).replace("Alt+", "\u2325 ")
    ),
    callback: () => sendMessage(hubPort, "new-tab", type)
  }));
}

/**
 * In an iOS home screen app, the page's 100% and 100dvh leave out the status bar, which left an empty strip
 * at the bottom. navigator.standalone is true only there, so size the page to the whole screen from the
 * screen size, turned to match the orientation. The hub frame is still inset by the safe areas.
 */
function fitStandaloneScreen() {
  const root = document.documentElement;
  const screen = window.screen;
  const landscape = window.innerWidth > window.innerHeight;
  const [width, height] =
    landscape === screen.width > screen.height ? [screen.width, screen.height] : [screen.height, screen.width];
  // A window narrower than the screen (iPad split view) is not full screen, so keep the browser's own size
  const fullScreen =
    (navigator as Navigator & { standalone?: boolean }).standalone === true && Math.abs(window.innerWidth - width) <= 1;
  root.classList.toggle("standalone-screen", fullScreen);
  if (fullScreen) {
    root.style.setProperty("--standalone-width", `${width}px`);
    root.style.setProperty("--standalone-height", `${height}px`);
  } else {
    root.style.removeProperty("--standalone-width");
    root.style.removeProperty("--standalone-height");
  }
}

/**
 * With the on-screen keyboard up, the visual viewport is shorter than the page while the page keeps its size,
 * so the bottom of the hub sat behind the keyboard. The hub frame is made to end above the keyboard (see
 * --keyboard-inset in index.html), and the hub is told, so the controls sheet can use the space.
 * Written from the visualViewport API and not tried on a device: headless Chromium has no keyboard.
 */
function trackKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let open = false;
  const update = () => {
    const pageHeight = Math.max(window.innerHeight, root.getBoundingClientRect().height);
    const covered = Math.round(pageHeight - viewport.offsetTop - viewport.height);
    // Only a phone, and not a pinch zoom, which also shrinks the visual viewport
    const keyboard = document.body.classList.contains("phone-hub") && viewport.scale <= 1.01 && covered > 120;
    if (keyboard) root.style.setProperty("--keyboard-inset", `${covered}px`);
    else root.style.removeProperty("--keyboard-inset");
    // iOS pans the page up to show a focused field; the hub is already above the keyboard, so pan back
    if (keyboard && viewport.offsetTop > 0) window.scrollTo(0, 0);
    if (keyboard !== open) {
      open = keyboard;
      sendMessage(hubPort, "mobile-keyboard", keyboard);
    }
  };
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
}

/**
 * Open a new popup menu
 * @param rect The rectangle for the button, in hub frame coordinates
 * @param items The menu items to include
 */
function openMenu(rect: ButtonRect, items: (MenuItem | Submenu | "-")[]) {
  const frame = HUB_FRAME.getBoundingClientRect(); // Offset from the page by any safe areas
  const x = frame.x + rect.x;
  const y = frame.y + rect.y;
  MENU_ANCHOR.style.left = x.toString() + "px";
  MENU_ANCHOR.style.top = y.toString() + "px";
  MENU_ANCHOR.style.width = rect.width.toString() + "px";
  MENU_ANCHOR.style.height = rect.height.toString() + "px";
  MENU_ANCHOR.onclick = (event) => {
    popupMenu.open({
      event: event,
      position: y + rect.height / 2 > window.innerHeight / 2 ? "top" : "bottom",
      menuItems: items
    });
  };
  MENU_ANCHOR.click();
}
window.addEventListener("resize", () => popupMenu.close());
popupMenu.on("open", () => {
  POINTER_BLOCK.hidden = false;
});
popupMenu.on("close", () => {
  POINTER_BLOCK.hidden = true;
});

/**
 * Open a new popup window with a message port
 * @param path The path to the HTML of the popup page
 * @param size The dimensions of the popup
 * @param type Whether the dimensions are fixed pixel values or percentages
 * @param messageCallback Callback for incoming messages
 * @returns The message port for outgoing messages
 */
function openPopupWindow(
  path: string,
  size: [number, number],
  type: "pixels" | "percent",
  messageCallback?: (message: NamedMessage | any, port: MessagePort) => void,
  requireForceClose = false
): Promise<MessagePort> {
  return new Promise((resolve) => {
    runPopupCloseCallback();
    popupRequiresForceClose = requireForceClose;

    POPUP_FRAME.style.width = size[0].toString() + (type === "pixels" ? "px" : "%");
    POPUP_FRAME.style.height = size[1].toString() + (type === "pixels" ? "px" : "%");
    POPUP_FRAME.onload = () => {
      applyLiteLook();
      POPUP_FRAME.hidden = false;
      HUB_FRAME.classList.add("background");

      // Set up message ports
      const channel = new MessageChannel();
      POPUP_FRAME.contentWindow?.postMessage("port", "*", [channel.port1]);
      if (messageCallback !== undefined) {
        channel.port2.addEventListener("message", (event) => {
          messageCallback(event.data, channel.port2);
        });
      }
      channel.port2.start();
      resolve(channel.port2);

      // Close events
      if (!requireForceClose) {
        window.onclick = () => closePopupWindow();
        POPUP_FRAME.contentWindow?.addEventListener(
          "keydown",
          (event) => {
            if (event.code === "Escape") {
              if (!POPUP_FRAME.contentDocument?.querySelector(":popover-open")) closePopupWindow();
            } else {
              processKeydown(event as KeyboardEvent);
            }
          },
          { capture: true }
        );
      }
      POPUP_FRAME.contentWindow?.focus();
    };
    POPUP_FRAME.src = path;
  });
}

/** Close any open popup windows */
function closePopupWindow(forceClose = false) {
  if (popupRequiresForceClose && !forceClose) return;
  window.onclick = null;
  POPUP_FRAME.onload = null;
  POPUP_FRAME.hidden = true;
  POPUP_FRAME.src = "";
  HUB_FRAME.classList.remove("background");
  window.focus();
  runPopupCloseCallback();
}

function runPopupCloseCallback() {
  const callback = popupCloseCallback;
  popupCloseCallback = null;
  callback?.();
}

/**
 * Sends a message to a port.
 * @param window The window target
 * @param name The name of the message
 * @param data Arbitrary data to include
 * @returns Whether the operation was successful
 */
function sendMessage(port: MessagePort | null, name: string, data?: any, transfer: Transferable[] = []): boolean {
  try {
    port?.postMessage({ name: name, data: data }, transfer);
  } catch (e) {
    // The caller gets false.
    return false;
  }
  return true;
}

/** Opens a popup window for source list help. */
function openSourceListHelp(config: SourceListConfig) {
  openPopupWindow("www/sourceListHelp.html", [30, 65], "percent").then((port) => {
    sendMessage(port, "set-config", config);
  });
}

/** Opens a popup window for preferences. */
function openPreferences() {
  const width = 400;
  const optionRows = 8;
  const titleRows = 2;
  const height = optionRows * 27 + titleRows * 34 + 54;
  openPopupWindow("www/preferences.html", [width, height], "pixels", (message) => {
    closePopupWindow();
    sendMessage(hubPort, "set-preferences", message);
    localStorage.setItem(LocalStorageKeys.PREFS, JSON.stringify(message));
    applyLiteLook();
  }).then((port) => {
    let prefs = DEFAULT_PREFS;
    let prefsRaw = localStorage.getItem(LocalStorageKeys.PREFS);
    if (prefsRaw !== null) mergePreferences(prefs, JSON.parse(prefsRaw));
    port.postMessage({ platform: "lite", prefs: prefs });
  });
}

// Keep File objects rather than duplicate large byte arrays while the importer runs.
let uploadedFiles = new Map<string, File>();

function chooseFile(accept: string, multiple: boolean, callback: (files: File[]) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.multiple = multiple;
  input.onchange = () => callback(Array.from(input.files ?? []));
  input.click();
}

function openLocalLog() {
  chooseFile(".wpilog,.wpilogxz,.rlog,.log,.csv,.jsonl,.dbc,.json", true, (files) => {
    uploadedFiles = new Map(files.map((file) => [file.name, file]));
    const logs = files.filter((file) => /\.(wpilog|wpilogxz|rlog|log|csv|jsonl)$/i.test(file.name));
    sendMessage(hubPort, "open-files", {
      files: logs.filter((file) => !file.name.endsWith(".markers.csv")).map((file) => file.name),
      merge: false
    });
  });
}

let layoutExportId = 0;
let pendingLayoutExport: { id: number; timeout: number } | null = null;

function requestLayoutExport() {
  if (pendingLayoutExport !== null) return;
  const id = ++layoutExportId;
  const timeout = window.setTimeout(() => {
    pendingLayoutExport = null;
    window.alert("Failed to export layout: the hub response timed out. Please try again.");
  }, 3000);
  pendingLayoutExport = { id, timeout };
  sendMessage(hubPort, "export-layout", id);
}

function exportLayout(state: HubState) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify({ version: LITE_VERSION, hubs: [state], satellites: [] }, null, 2)], {
      type: "application/json"
    })
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "mur-voir-layout.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importLayout() {
  chooseFile(".json", false, async ([file]) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const state = data.hubs?.[0];
      if (!state?.sidebar || !Array.isArray(state.tabs?.tabs)) throw new Error("Unrecognized layout format");
      sendMessage(hubPort, "restore-state", state);
    } catch (error) {
      window.alert("Failed to import layout: " + String(error));
    }
  });
}

/** Copies text, falling back to a hidden textarea where the async clipboard is blocked. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Expected where the async clipboard is blocked. The textarea fallback follows.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    // The caller tells the user the copy failed.
  }
  area.remove();
  return copied;
}

/** Links name this page, so a dev server's links open on that server. Hosted Lite is the default origin. */
function liteRunLink(run: RunRef): string {
  return runLink(run, window.location.origin + window.location.pathname);
}

/** The popup knows runs by name; they are the listed vehicle's, or the ?run= link's run. */
function runRefFor(name: string): RunRef {
  return pendingLinkRun?.name === name ? pendingLinkRun : { vehicle: archiveClient.vehicle, name };
}

/** The open run as the popup marks it: only a run of the listed vehicle. */
function popupContext() {
  const run = viewSource.run?.vehicle === archiveClient.vehicle ? viewSource.run.name : null;
  return { live: viewSource.live, run };
}

/** The ?run= link has opened or was abandoned: the hub may start live data again. */
function settlePendingLinkRun() {
  pendingLinkRun = null;
  sendMessage(hubPort, "hold-live-auto-start", false);
}

/** Keeps ?run= in the address bar in step with the open run. */
function syncRunParam() {
  const run = pendingLinkRun ?? viewSource.run;
  const href = withRunParam(window.location.href, run);
  if (href !== window.location.href) window.history.replaceState(window.history.state, "", href);
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function convertArchiveCsv(mf4: Blob, signal: AbortSignal, table: boolean): Promise<Blob> {
  signal.throwIfAborted();
  const worker = new Worker("bundles/archiveCsvWorker.js", { type: "module" });
  let abort: (() => void) | undefined;
  let optionsPort: MessagePort | undefined;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<Blob | string | CsvTableSetup>) => {
        if (data instanceof Blob) {
          resolve(data);
        } else if (typeof data === "string") {
          reject(new ArchiveError("bad_response", "Couldn't export CSV: " + data));
        } else {
          const channel = new MessageChannel();
          optionsPort = channel.port1;
          optionsPort.onmessage = ({ data }) => worker.postMessage(data);
          if (archivePort === null || !sendMessage(archivePort, "csv-table-setup", data, [channel.port2])) {
            channel.port2.close();
            reject(new Error("Couldn't open CSV Table options"));
          }
        }
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error("Couldn't run the CSV converter"));
      worker.postMessage({ mf4, table });
    });
  } finally {
    if (abort !== undefined) signal.removeEventListener("abort", abort);
    optionsPort?.close();
    worker.terminate();
  }
}

/**
 * A run in memory, held once as Blob parts (see MemorySink). When complete, the browser saves that Blob
 * or the hub opens it as a File; neither copies the bytes. Opening then makes the one copy the importer
 * needs (historical-start), which is transferred, not copied, to the hub and its worker.
 */
function memorySink(run: RunRef, kind: JobKind): JobSink {
  const sink = new MemorySink();
  return {
    write: (chunk) => sink.write(chunk),
    reset: () => sink.reset(),
    size: () => sink.size(),
    discard: async () => sink.reset(),
    finish: async (size, signal) => {
      if (sink.size() !== size) throw new Error(`The download has ${sink.size()} of ${size} bytes`);
      const filename = run.name + ".mf4";
      if (kind === "export-csv" || kind === "export-csv-table") {
        const table = kind === "export-csv-table";
        const csv = await convertArchiveCsv(sink.blob(), signal, table);
        signal.throwIfAborted();
        saveBlob(csv, run.name + (table ? "-table.csv" : ".csv"));
      } else if (kind === "download") {
        saveBlob(sink.blob(), filename);
      } else {
        uploadedFiles = new Map([[filename, sink.file(filename)]]);
        sendMessage(hubPort, "open-files", { files: [filename], merge: false, run });
      }
      sink.reset();
    }
  };
}

function startArchiveJob(kind: JobKind, names: string[], vehicle = archiveClient.vehicle) {
  if (archiveJob?.running) return;
  archiveJob?.cancel();
  const job = new ArchiveJob(
    clientFor(vehicle),
    kind,
    names,
    (name) => memorySink({ vehicle, name }, kind),
    (state) => {
      if (archiveJob === job) sendMessage(archivePort, "set-job", state);
    },
    kind === "download" ? "Downloads" : null
  );
  archiveJob = job;
  popupRequiresForceClose = true;
  void runArchiveJob(job);
}

async function runArchiveJob(job: ArchiveJob) {
  const done = await job.run();
  if (archiveJob !== job) return;
  popupRequiresForceClose = job.running;
  if (done && job.state.kind === "open") {
    archiveJob = null;
    closePopupWindow(true);
  }
}

/** File > Download runs…: the MUR run archive. `openOnStart` opens that run at once (a ?run= link). */
function openDownloadRuns(openOnStart: RunRef | null = null) {
  const width = Math.min(720, window.innerWidth - 40);
  const height = Math.min(500, window.innerHeight - 40);
  openPopupWindow("www/download.html", [width, height], "pixels", async (message: NamedMessage, port) => {
    switch (message.name) {
      case "load":
        try {
          const page = await archiveClient.listRuns({ before: message.data.before });
          sendMessage(port, "set-runs", { ...page, append: message.data.before !== null });
        } catch (error) {
          sendMessage(port, "list-error", error instanceof Error ? error.message : String(error));
        }
        break;

      case "download":
        startArchiveJob("download", message.data);
        break;

      case "export-csv":
        startArchiveJob("export-csv", [message.data]);
        break;

      case "export-csv-table":
        startArchiveJob("export-csv-table", [message.data]);
        break;

      case "open":
        if (message.data.how === "newTab") {
          window.open(liteRunLink(runRefFor(message.data.name)), "_blank");
          closePopupWindow(true);
        } else {
          const run = runRefFor(message.data.name);
          startArchiveJob("open", [run.name], run.vehicle);
        }
        break;

      case "retry":
        if (archiveJob !== null && !archiveJob.running) {
          popupRequiresForceClose = true;
          void runArchiveJob(archiveJob);
        }
        break;

      case "cancel-job":
        archiveJob?.cancel();
        archiveJob = null;
        popupRequiresForceClose = false;
        sendMessage(port, "set-job", null);
        break;

      case "copy-link": {
        const link = liteRunLink(runRefFor(message.data));
        sendMessage(port, "link-copied", { ok: await copyText(link), link });
        break;
      }

      case "close":
        closePopupWindow(true);
        break;
    }
  }).then((port) => {
    archivePort = port;
    popupCloseCallback = () => {
      archiveJob?.cancel();
      archiveJob = null;
      archivePort = null;
      if (pendingLinkRun !== null && !sameRun(viewSource.run, pendingLinkRun)) {
        settlePendingLinkRun();
        syncRunParam();
      }
    };
    sendMessage(port, "set-context", popupContext());
    sendMessage(port, "set-platform", "lite");
    if (openOnStart !== null) sendMessage(port, "start-open", openOnStart.name);
  });
}

/** Opens a popup window for uploading assets. */
async function openUploadAsset() {
  let port = await openPopupWindow("www/uploadAsset.html", [360, 120], "pixels", async () => {
    closePopupWindow();
    sendMessage(hubPort, "set-assets", await loadAssets());
  });
  port.postMessage(null);
}

async function initHub() {
  // Create message ports
  const channel = new MessageChannel();
  HUB_FRAME.contentWindow?.postMessage("port", "*", [channel.port1]);
  hubPort = channel.port2;
  hubPort.addEventListener("message", (event) => {
    handleHubMessage(event.data);
  });
  hubPort.start();

  // Propagate the hub's title to the parent tab
  const hubTitleElement = HUB_FRAME.contentDocument?.querySelector("title");
  if (hubTitleElement) {
    const syncTitle = () => {
      if (hubTitleElement.textContent) document.title = hubTitleElement.textContent;
    };
    new MutationObserver(syncTitle).observe(hubTitleElement, {
      childList: true,
      characterData: true,
      subtree: true
    });
    syncTitle();
  }

  // Init messages
  sendMessage(hubPort, "set-version", {
    platform: "lite",
    platformRelease: "",
    platformArch: "",
    appVersion: LITE_VERSION
  });
  // ?vehicle=<id>&run=<name> opens that run from the archive (below). Hold the live auto-start, which
  // set-preferences triggers, until it has opened, so live data can never replace it.
  pendingLinkRun = readRunParam(window.location.href);
  if (pendingLinkRun !== null) sendMessage(hubPort, "hold-live-auto-start", true);
  let prefs = DEFAULT_PREFS;
  let prefsRaw = localStorage.getItem(LocalStorageKeys.PREFS);
  if (prefsRaw !== null) mergePreferences(prefs, JSON.parse(prefsRaw));
  sendMessage(hubPort, "set-preferences", prefs);
  sendMessage(hubPort, "set-assets", await assetsPromise);
  let typeMemory = localStorage.getItem(LocalStorageKeys.TYPE_MEMORY);
  if (typeMemory !== null) sendMessage(hubPort, "restore-type-memory", JSON.parse(typeMemory));
  let state: HubState | null = null;
  let stateStr = localStorage.getItem(LocalStorageKeys.STATE);
  if (stateStr !== null) {
    state = JSON.parse(stateStr);
  }
  // A browser with no saved layout starts with the bundled default layout.
  if (state === null) state = getDefaultLayout("default")?.state ?? null;
  if (state !== null) sendMessage(hubPort, "restore-state", state);
  // ?layout=<id> adds a bundled layout's tabs unless they are already open, then leaves the URL so
  // a reload doesn't re-run it. The hub applies restore-state first, so it sees the saved tabs.
  const url = new URL(window.location.href);
  const layoutId = url.searchParams.get("layout");
  if (layoutId !== null) {
    if (getDefaultLayout(layoutId) !== undefined) {
      sendMessage(hubPort, "add-default-layout", { id: layoutId, ifMissing: true });
    }
    url.searchParams.delete("layout");
    window.history.replaceState(null, "", url.toString());
  }
  sendMessage(hubPort, "show-when-ready");

  // The parameters stay in the address bar while the run is open.
  if (pendingLinkRun !== null) openDownloadRuns(pendingLinkRun);

  // The safe areas around the hub take the colour of its layout. Its width, not the page's, picks that
  // layout, because a phone in landscape has side insets. 767px is the hub's mobile breakpoint.
  const phoneHub = HUB_FRAME.contentWindow?.matchMedia("(max-width: 767px)");
  const updatePhoneHub = () => document.body.classList.toggle("phone-hub", phoneHub?.matches);
  phoneHub?.addEventListener("change", updatePhoneHub);
  updatePhoneHub();

  // Add cursor event handlers
  HUB_FRAME.contentWindow?.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
  HUB_FRAME.contentWindow?.addEventListener("mousedown", (event) => {
    if (
      event.target !== null &&
      typeof event.target === "object" &&
      "tagName" in event.target &&
      typeof event.target.tagName === "string" &&
      (event.target.tagName.toLowerCase() === "input" || event.target.tagName.toLowerCase() === "select")
    ) {
      // Input, allow propagation
      return;
    }
    event.preventDefault();
  });
  HUB_FRAME.contentWindow?.addEventListener("mousemove", (event) => event.preventDefault());

  // Add key handling event
  HUB_FRAME.contentWindow?.addEventListener("keydown", (event) => processKeydown(event as KeyboardEvent), {
    capture: true
  });
}

async function handleHubMessage(message: NamedMessage) {
  switch (message.name) {
    case "show":
      HUB_FRAME.style.opacity = "100%";
      // The loading placeholders would otherwise show through the safe areas.
      document.querySelectorAll<HTMLElement>(".side-bar-loading-background, .viewer-loading").forEach((element) => {
        element.style.display = "none";
      });
      break;

    case "set-live-sources":
      liveSources = message.data;
      break;

    case "set-view-source":
      viewSource = { live: message.data.live, run: message.data.run };
      if (pendingLinkRun !== null && sameRun(viewSource.run, pendingLinkRun)) settlePendingLinkRun();
      syncRunParam();
      sendMessage(archivePort, "set-context", popupContext());
      break;

    case "open-download-runs":
      openDownloadRuns();
      break;

    case "copy-run-link": {
      const link = liteRunLink(message.data);
      sendMessage(hubPort, "run-link-copied", { ok: await copyText(link), link });
      break;
    }

    case "show-open-log":
      openLocalLog();
      break;

    case "open-files-request":
      sendMessage(hubPort, "open-files", { files: message.data.files, merge: false });
      break;

    case "alert":
    case "error":
      window.alert(message.data.content);
      break;

    case "export-layout":
      if (pendingLayoutExport === null || message.data.id !== pendingLayoutExport.id) break;
      window.clearTimeout(pendingLayoutExport.timeout);
      pendingLayoutExport = null;
      exportLayout(message.data.state);
      break;

    case "save-state":
      localStorage.setItem(LocalStorageKeys.STATE, JSON.stringify(message.data));
      localStorage.setItem(LocalStorageKeys.SIDEBAR_WIDTH, JSON.stringify(message.data.sidebar.width));
      break;

    case "save-type-memory":
      let typeMemoryRaw = localStorage.getItem(LocalStorageKeys.TYPE_MEMORY);
      let typeMemory: SourceListTypeMemory = typeMemoryRaw === null ? {} : JSON.parse(typeMemoryRaw);
      let originalTypeMemoryStr = JSON.stringify(typeMemory);
      Object.entries(message.data as SourceListTypeMemory).forEach(([memoryId, fields]) => {
        if (memoryId in typeMemory) {
          typeMemory[memoryId] = { ...typeMemory[memoryId], ...fields };
        } else {
          typeMemory[memoryId] = fields;
        }
      });
      let newTypeMemoryStr = JSON.stringify(typeMemory);
      if ((typeMemoryRaw === null || originalTypeMemoryStr) !== newTypeMemoryStr) {
        localStorage.setItem(LocalStorageKeys.TYPE_MEMORY, JSON.stringify(typeMemory));
      }
      break;

    case "update-preferences":
      {
        let prefs = DEFAULT_PREFS;
        let prefsRaw = localStorage.getItem(LocalStorageKeys.PREFS);
        if (prefsRaw !== null) mergePreferences(prefs, JSON.parse(prefsRaw));
        mergePreferences(prefs, message.data);
        localStorage.setItem(LocalStorageKeys.PREFS, JSON.stringify(prefs));
        applyLiteLook();
        sendMessage(hubPort, "set-preferences", prefs);
      }
      break;

    case "historical-start":
      {
        const uuid: string = message.data.uuid;
        const path: string = message.data.path;

        let extension = path.split(".").pop();

        try {
          const uploaded = uploadedFiles.get(path);
          if (!uploaded) throw new Error(`${path} is no longer open; open it again`);
          // The one copy the importer needs; it is transferred below, not copied again
          let array = new Uint8Array(await uploaded.arrayBuffer());
          let error: string | null = null;
          if (extension === "wpilogxz") {
            array = await WorkerManager.request("bundles/xzWorker.js", array);
            if (array.length === 0) error = "Failed to decompress WPILOG file.";
          }

          const files: (Uint8Array | null)[] = await (async () => {
            const read = async (name: string) => {
              const file = uploadedFiles.get(name);
              return file ? new Uint8Array(await file.arrayBuffer()) : null;
            };
            const stem = path.replace(/\.[^.]+$/, "");
            if (extension === "csv") return [array, await read(path + ".enums.json")];
            if (extension === "log") {
              const dbcs = Array.from(uploadedFiles.values()).filter((file) => file.name.endsWith(".dbc"));
              const pack = dbcs.length
                ? new TextEncoder().encode(
                    JSON.stringify(
                      Object.fromEntries(await Promise.all(dbcs.map(async (file) => [file.name, await file.text()])))
                    )
                  )
                : null;
              return [array, await read(stem + ".json"), await read(stem + ".markers.csv"), pack];
            }
            return [array];
          })();
          // Transfer the buffers: a structured clone would copy a whole run again
          const buffers = new Set(files.flatMap((file) => (file === null ? [] : [file.buffer as ArrayBuffer])));
          sendMessage(hubPort, "historical-data", { files, error, uuid }, Array.from(buffers));
        } catch (error) {
          sendMessage(hubPort, "historical-data", { files: [null], error: String(error), uuid });
        }
      }
      break;

    case "historical-start-raw":
      {
        const uuid: string = message.data.uuid;
        const extension: string = message.data.extension;

        if (extension === "wpilogxz") {
          const decompressed = await WorkerManager.request("bundles/xzWorker.js", message.data.data);
          sendMessage(hubPort, "historical-data", {
            files: [decompressed],
            error: decompressed.length === 0 ? "Failed to decompress WPILOG file." : null,
            uuid: uuid
          });
        } else {
          sendMessage(hubPort, "historical-data", {
            files: [message.data.data],
            error: null,
            uuid: uuid
          });
        }
      }
      break;

    case "open-link":
      window.open(message.data, "_blank");
      break;

    case "ask-open-sidebar-context-menu":
      // Sidebar context menu is currently not implemented in the Lite version since the only current options require HTTPS APIs (navigator.clipboard APIs).
      break;

    case "ask-open-tuning-context-menu":
      break;

    case "open-app-menu":
      {
        let menuItems: (MenuItem | Submenu | "-")[] = [];
        const modifier = navigator.userAgent.includes("Macintosh") ? "\u2318" : "Ctrl";
        switch (message.data.index) {
          case 0:
            // App menu
            menuItems = [
              {
                content: "About mur-voir Lite",
                callback() {
                  let detailLines: string[] = [];
                  detailLines.push("Version: " + LITE_VERSION);
                  detailLines.push("Build Date: " + BUILD_DATE);
                  detailLines.push("User Agent: " + navigator.userAgent);
                  let detail = detailLines.join("\n");
                  window.alert("======= mur-voir Lite =======\n" + COPYRIGHT + "\n\n" + detail);
                }
              },
              {
                content: menuLabel("Show Preferences", `\u21e7 ${modifier} ,`),
                callback() {
                  openPreferences();
                }
              },
              {
                content: `Show Licenses`,
                callback() {
                  openPopupWindow("www/licenses.html", [50, 75], "percent");
                }
              }
            ];
            break;

          case 1:
            // File menu
            let prefs = DEFAULT_PREFS;
            let prefsRaw = localStorage.getItem(LocalStorageKeys.PREFS);
            if (prefsRaw !== null) mergePreferences(prefs, JSON.parse(prefsRaw));
            menuItems = [
              {
                content: menuLabel("Open Log", `\u21e7 ${modifier} O`),
                callback() {
                  openLocalLog();
                }
              },
              { content: "Download Runs…", callback: () => openDownloadRuns() },
              { content: "Export Layout…", callback: requestLayoutExport },
              { content: "Import Layout…", callback: importLayout },
              ...DEFAULT_LAYOUTS.map((layout) => ({
                content: `Add ${layout.title} Layout`,
                callback() {
                  sendMessage(hubPort, "add-default-layout", layout.id);
                }
              })),
              {
                content: menuLabel("Connect…", `${modifier} K`),
                callback() {
                  sendMessage(hubPort, "show-connect-dialog");
                }
              },
              {
                content: "Live Source",
                items: liveSources.map((source) => {
                  const selectedId = liveSources.find((other) => other.id === prefs.liveMode)?.id ?? liveSources[0]?.id;
                  return {
                    content: (selectedId === source.id ? "\u2714 " : "") + source.name,
                    callback() {
                      prefs.liveMode = source.id;
                      localStorage.setItem(LocalStorageKeys.PREFS, JSON.stringify(prefs));
                      applyLiteLook();
                      sendMessage(hubPort, "set-preferences", prefs);
                      sendMessage(hubPort, "start-live", "robot");
                    }
                  };
                })
              },
              {
                content: `Upload Asset`,
                callback() {
                  openUploadAsset();
                }
              }
            ];
            break;

          case 2:
            // View menu
            menuItems = [
              {
                content: menuLabel("Zoom to Enabled Range", `${modifier} \\`),
                callback() {
                  sendMessage(hubPort, "zoom-enabled");
                }
              },
              "-",
              {
                content: menuLabel("Toggle Sidebar", `${modifier} .`),
                callback() {
                  sendMessage(hubPort, "toggle-sidebar");
                }
              },
              {
                content: menuLabel("Toggle Controls", `${modifier} /`),
                callback() {
                  sendMessage(hubPort, "toggle-controls");
                }
              }
            ];
            break;

          case 3:
            // Tabs menu
            menuItems = [
              {
                content: "New Tab",
                items: newTabMenuItems()
              },
              "-",
              {
                content: menuLabel("Previous Tab", `${modifier} \u2190`),
                callback() {
                  sendMessage(hubPort, "move-tab", -1);
                }
              },
              {
                content: menuLabel("Next Tab", `${modifier} \u2192`),
                callback() {
                  sendMessage(hubPort, "move-tab", 1);
                }
              },
              "-",
              {
                content: menuLabel("Shift Left", `${modifier} [`),
                callback() {
                  sendMessage(hubPort, "shift-tab", -1);
                }
              },
              {
                content: menuLabel("Shift Right", `${modifier} ]`),
                callback() {
                  sendMessage(hubPort, "shift-tab", 1);
                }
              },
              "-",
              {
                content: menuLabel("Close Tab", `${modifier} E`),
                callback() {
                  sendMessage(hubPort, "close-tab");
                }
              }
            ];
            break;

          case 5:
            // Help menu
            menuItems = [
              {
                content: "Report a Problem",
                callback() {
                  window.open("https://github.com/" + GITHUB_REPOSITORY + "/issues", "_blank");
                }
              },
              {
                content: "GitHub Repository",
                callback() {
                  window.open("https://github.com/" + GITHUB_REPOSITORY, "_blank");
                }
              },
              {
                content: "Based on AdvantageScope",
                callback() {
                  window.open("https://github.com/Mechanical-Advantage/AdvantageScope", "_blank");
                }
              }
            ];
            break;
        }
        const rect: ButtonRect = message.data.rect;
        openMenu(rect, menuItems);
      }
      break;

    case "close-app-menu":
      popupMenu.close();
      break;

    case "ask-playback-options":
      let menuItems: (MenuItem | Submenu | "-")[] = [];
      Array(0.25, 0.5, 1, 1.5, 2, 4, 8).forEach((value) => {
        menuItems.push({
          content: (value === message.data.speed ? "\u2714 " : "") + (value * 100).toString() + "%",
          callback() {
            sendMessage(hubPort, "set-playback-options", { speed: value, looping: message.data.looping });
          }
        });
      });
      menuItems.push("-");
      menuItems.push({
        content: (message.data.looping ? "\u2714 " : "") + "Loop Visible Range",
        callback() {
          sendMessage(hubPort, "set-playback-options", { speed: message.data.speed, looping: !message.data.looping });
        }
      });
      openMenu(message.data.rect, menuItems);
      break;

    case "ask-tab-list":
      openMenu(
        message.data.rect,
        (message.data.tabs as (string | null)[]).flatMap((label, index) =>
          label === null
            ? []
            : [
                {
                  // The check column is there on every row, so icons and names line up
                  content: `<span class="menu-check">${
                    index === message.data.selected ? "\u2714" : ""
                  }</span>${htmlEncode(label)}`,
                  className: "menu-row",
                  callback() {
                    sendMessage(hubPort, "select-tab", index);
                  }
                }
              ]
        )
      );
      break;

    case "ask-new-tab":
      openMenu(message.data, newTabMenuItems());
      break;

    case "source-list-type-prompt":
      {
        let uuid: string = message.data.uuid;
        let config: SourceListConfig = message.data.config;
        let state: SourceListItemState = message.data.state;
        let rect: ButtonRect = message.data.rect;
        let menuItems: (MenuItem | Submenu | "-")[] = [];

        let respond = () => {
          sendMessage(hubPort, "source-list-type-response", {
            uuid: uuid,
            state: state
          });
        };

        // Make colorred text
        let getStyle = (value: string): string => {
          if (value.startsWith("#")) {
            return `color: ${ensureThemeContrast(value, isDarkMode())};`;
          } else {
            return "";
          }
        };

        // Add options
        let currentTypeConfig = config.types.find((typeConfig) => typeConfig.key === state.type)!;
        if (currentTypeConfig.options.length === 1) {
          let optionConfig = currentTypeConfig.options[0];
          optionConfig.values.forEach((optionValue) => {
            menuItems.push({
              content: (optionValue.key === state.options[optionConfig.key] ? "\u2714 " : "") + optionValue.display,
              style: getStyle(optionValue.key),
              callback() {
                state.options[optionConfig.key] = optionValue.key;
                respond();
              }
            });
          });
        } else {
          currentTypeConfig.options.forEach((optionConfig) => {
            menuItems.push({
              content: optionConfig.display,
              items: optionConfig.values.map((optionValue) => {
                return {
                  content: (optionValue.key === state.options[optionConfig.key] ? "\u2714 " : "") + optionValue.display,
                  style: getStyle(optionValue.key),
                  callback() {
                    state.options[optionConfig.key] = optionValue.key;
                    respond();
                  }
                };
              })
            });
          });
        }

        // Add type options
        let validTypes = config.types.filter(
          (typeConfig) =>
            typeConfig.sourceTypes.includes(state.logType) && typeConfig.childOf === currentTypeConfig.childOf
        );
        if (validTypes.length > 1) {
          if (menuItems.length > 0) {
            menuItems.push("-");
          }
          validTypes.forEach((typeConfig) => {
            let current = state.type === typeConfig.key;
            let optionConfig = current
              ? undefined
              : typeConfig.options.find((optionConfig) => optionConfig.key === typeConfig.initialSelectionOption);
            if (optionConfig === undefined) {
              menuItems.push({
                content: (current ? "\u2714 " : "") + typeConfig.display,
                callback() {
                  state.type = typeConfig.key;
                  let newOptions: { [key: string]: string } = {};
                  typeConfig.options.forEach((optionConfig) => {
                    if (
                      optionConfig.key in state.options &&
                      optionConfig.values
                        .map((valueConfig) => valueConfig.key)
                        .includes(state.options[optionConfig.key])
                    ) {
                      newOptions[optionConfig.key] = state.options[optionConfig.key];
                    } else {
                      newOptions[optionConfig.key] = optionConfig.values[0].key;
                    }
                  });
                  state.options = newOptions;
                  respond();
                }
              });
            } else {
              menuItems.push({
                content: (current ? "\u2714 " : "") + typeConfig.display,
                items: optionConfig.values.map((optionValue) => {
                  return {
                    content: optionValue.display,
                    style: getStyle(optionValue.key),
                    callback() {
                      state.type = typeConfig.key;
                      let newOptions: { [key: string]: string } = {};
                      typeConfig.options.forEach((optionConfig) => {
                        if (
                          optionConfig.key in state.options &&
                          optionConfig.values
                            .map((valueConfig) => valueConfig.key)
                            .includes(state.options[optionConfig.key])
                        ) {
                          newOptions[optionConfig.key] = state.options[optionConfig.key];
                        } else {
                          newOptions[optionConfig.key] = optionConfig.values[0].key;
                        }
                      });
                      state.options = newOptions;
                      state.options[typeConfig.initialSelectionOption!] = optionValue.key;
                      respond();
                    }
                  };
                })
              });
            }
          });
        }

        if (menuItems.length === 0) {
          menuItems.push({
            content: "No Options",
            className: "disabled"
          });
        }

        menuItems.push("-");
        menuItems.push({
          content: "Help",
          callback() {
            openSourceListHelp(config);
          }
        });
        openMenu(rect, menuItems);
      }
      break;

    case "source-list-clear-prompt":
      openMenu(message.data.rect, [
        {
          content: "Clear All",
          callback() {
            sendMessage(hubPort, "source-list-clear-response", {
              uuid: message.data.uuid
            });
          }
        }
      ]);
      break;

    case "source-list-help":
      openSourceListHelp(message.data);
      break;

    case "ask-edit-axis":
      {
        let legend: string = message.data.legend;
        const menuItems: (MenuItem | Submenu | "-")[] = [];

        if (legend === "discrete") {
          let showRobotMode: boolean = message.data.showRobotMode;
          // Discrete controls
          menuItems.push({
            content: (showRobotMode ? "\u2714 " : "") + "Show Robot Mode",
            callback() {
              sendMessage(hubPort, "set-robot-mode-visible", { showRobotMode: !showRobotMode });
            }
          });
        } else {
          // Left and right controls
          let lockedRange: [number, number] | null = message.data.lockedRange;
          let autoUnitGroup: string | "none" | "inconsistent" = message.data.autoUnitGroup;
          let autoUnitSelected: string | null = message.data.autoUnitSelected;
          let autoUnitDefault: string | null = message.data.autoUnitDefault;
          let unitConversion: Units.UIUnitOptions = message.data.unitConversion;
          let filter: LineGraphFilter = message.data.filter;

          menuItems.push({
            content: (lockedRange !== null ? "\u2714 " : "") + "Lock Axis",
            callback() {
              sendMessage(hubPort, "edit-axis", {
                legend: legend,
                lockedRange: lockedRange === null ? [null, null] : null,
                unitConversion: unitConversion,
                filter: filter
              });
            }
          });
          menuItems.push({
            content: "Edit Range",
            className: lockedRange !== null ? "" : "disabled",
            async callback() {
              let port = await openPopupWindow("www/editRange.html", [300, 108], "pixels", (message) => {
                closePopupWindow();
                sendMessage(hubPort, "edit-axis", {
                  legend: legend,
                  lockedRange: message,
                  unitConversion: unitConversion,
                  filter: filter
                });
              });
              port.postMessage(lockedRange);
            }
          });
          menuItems.push("-");
          let updateRecents = (newUnitConversion: Units.UnitConversionPreset) => {
            let newUnitConversionStr = JSON.stringify(newUnitConversion);
            if (newUnitConversionStr !== JSON.stringify(Units.NoopUnitConversion)) {
              let recentUnitsRaw = localStorage.getItem(LocalStorageKeys.RECENT_UNITS);
              let recentUnits: Units.UnitConversionPreset[] = recentUnitsRaw === null ? [] : JSON.parse(recentUnitsRaw);
              recentUnits = recentUnits.filter((x) => JSON.stringify(x) !== newUnitConversionStr);
              recentUnits.splice(0, 0, newUnitConversion);
              while (recentUnits.length > Units.MAX_RECENT_UNITS) {
                recentUnits.pop();
              }
              localStorage.setItem(LocalStorageKeys.RECENT_UNITS, JSON.stringify(recentUnits));
            }
          };
          switch (autoUnitGroup) {
            case "none":
              menuItems.push({
                content: "(No Unit Metadata)",
                className: "disabled"
              });
              break;

            case "inconsistent":
              menuItems.push({
                content: "(Inconsistent Units)",
                className: "disabled"
              });
              break;

            default:
              Object.keys(Units.UNIT_GROUPS[autoUnitGroup]).forEach((unit) => {
                menuItems.push({
                  content:
                    (autoUnitSelected === unit ? "\u2714 " : "") +
                    unit.charAt(0).toUpperCase() +
                    unit.slice(1) +
                    (unit === autoUnitDefault ? " [Default]" : ""),
                  callback() {
                    unitConversion.autoTarget = unit;
                    unitConversion.preset = null;
                    sendMessage(hubPort, "edit-axis", {
                      legend: legend,
                      lockedRange: lockedRange,
                      unitConversion: unitConversion,
                      filter: filter
                    });
                  }
                });
              });
              break;
          }
          let recentUnitsRaw = localStorage.getItem(LocalStorageKeys.RECENT_UNITS);
          let recentUnits: Units.UnitConversionPreset[] = recentUnitsRaw === null ? [] : JSON.parse(recentUnitsRaw);
          menuItems.push({
            content: "Manual Units",
            items: [
              {
                content: "Edit Conversion",
                async callback() {
                  let port = await openPopupWindow("www/unitConversion.html", [300, 162], "pixels", (message) => {
                    closePopupWindow();
                    if (message === null) return;
                    unitConversion.autoTarget = null;
                    unitConversion.preset = message;
                    sendMessage(hubPort, "edit-axis", {
                      legend: legend,
                      lockedRange: lockedRange,
                      unitConversion: unitConversion,
                      filter: filter
                    });
                    updateRecents(unitConversion.preset!);
                  });
                  port.postMessage(unitConversion.preset ?? Units.NoopUnitConversion);
                }
              },
              {
                content: (unitConversion.preset !== null ? "\u2714 " : "") + "Disable Automatic Units",
                callback() {
                  unitConversion.autoTarget = null;
                  if (unitConversion.preset === null) {
                    unitConversion.preset = Units.NoopUnitConversion;
                  } else {
                    unitConversion.preset = null;
                  }
                  sendMessage(hubPort, "edit-axis", {
                    legend: legend,
                    lockedRange: lockedRange,
                    unitConversion: unitConversion,
                    filter: filter
                  });
                }
              },
              {
                content: "Reset Units",
                className:
                  unitConversion.preset !== null &&
                  JSON.stringify(unitConversion.preset) !== JSON.stringify(Units.NoopUnitConversion)
                    ? ""
                    : "disabled",
                callback() {
                  unitConversion.autoTarget = null;
                  unitConversion.preset = Units.NoopUnitConversion;
                  sendMessage(hubPort, "edit-axis", {
                    legend: legend,
                    lockedRange: lockedRange,
                    unitConversion: unitConversion,
                    filter: filter
                  });
                }
              },
              ...(recentUnits.length > 0
                ? [
                    {
                      content: "\u2014 Recent Presets \u2014",
                      className: "disabled"
                    }
                  ]
                : []),
              ...recentUnits.map((preset) => {
                let fromToText =
                  preset.from === undefined || preset.to === undefined
                    ? ""
                    : preset.from?.replace(/(^\w|\s\w|\/\w)/g, (m) => m.toUpperCase()) +
                      " \u2192 " +
                      preset.to?.replace(/(^\w|\s\w|\/\w)/g, (m) => m.toUpperCase());
                let factorText = preset.factor === 1 ? "" : "x" + preset.factor.toString();
                let bothPresent = fromToText.length > 0 && factorText.length > 0;
                return {
                  content: fromToText + (bothPresent ? ", " : "") + factorText,
                  callback() {
                    unitConversion.autoTarget = null;
                    unitConversion.preset = preset;
                    sendMessage(hubPort, "edit-axis", {
                      legend: legend,
                      lockedRange: lockedRange,
                      unitConversion: unitConversion,
                      filter: filter
                    });
                    updateRecents(preset);
                  }
                };
              })
            ]
          });
          menuItems.push("-");
          menuItems.push({
            content: (filter === LineGraphFilter.Differentiate ? "\u2714 " : "") + "Differentiate",
            callback() {
              sendMessage(hubPort, "edit-axis", {
                legend: legend,
                lockedRange: lockedRange,
                unitConversion: unitConversion,
                filter: filter === LineGraphFilter.Differentiate ? LineGraphFilter.None : LineGraphFilter.Differentiate
              });
            }
          });
          menuItems.push({
            content: (filter === LineGraphFilter.Integrate ? "\u2714 " : "") + "Integrate",
            callback() {
              sendMessage(hubPort, "edit-axis", {
                legend: legend,
                lockedRange: lockedRange,
                unitConversion: unitConversion,
                filter: filter === LineGraphFilter.Integrate ? LineGraphFilter.None : LineGraphFilter.Integrate
              });
            }
          });
          menuItems.push("-");
        }

        // Always include help and clear buttons
        menuItems.push({
          content: "Help",
          callback() {
            openSourceListHelp(message.data.config);
          }
        });
        menuItems.push({
          content: "Clear All",
          callback() {
            sendMessage(hubPort, "clear-axis", legend);
          }
        });
        const rect: ButtonRect = message.data.rect;
        openMenu(rect, menuItems);
      }
      break;

    case "ask-rename-tab":
      {
        const rect = message.data.rect;
        openMenu(rect, [
          {
            content: "Rename Tab",
            async callback() {
              let port = await openPopupWindow("www/renameTab.html", [300, 81], "pixels", (renameMessage) => {
                closePopupWindow();
                const newName: string = renameMessage;
                sendMessage(hubPort, "rename-tab", {
                  index: message.data.index,
                  name: newName
                });
              });
              port.postMessage(message.data.name);
            }
          }
        ]);
      }
      break;

    case "ask-2d-camera":
      {
        let position: [number, number] = message.data.position;
        let selectedIndex: Field2dCameraMode = message.data.selectedIndex;
        let menuItems: (MenuItem | Submenu | "-")[] = [
          {
            content: (selectedIndex === Field2dCameraMode.Unlocked ? "\u2714 " : "") + "Unlocked",
            callback() {
              sendMessage(hubPort, "set-2d-camera", Field2dCameraMode.Unlocked);
            }
          },
          {
            content: (selectedIndex === Field2dCameraMode.Robot ? "\u2714 " : "") + "Locked to Robot",
            callback() {
              sendMessage(hubPort, "set-2d-camera", Field2dCameraMode.Robot);
            }
          },
          {
            content:
              (selectedIndex === Field2dCameraMode.RobotAndRotation ? "\u2714 " : "") + "Locked to Robot & Rotation",
            callback() {
              sendMessage(hubPort, "set-2d-camera", Field2dCameraMode.RobotAndRotation);
            }
          }
        ];
        openMenu({ x: position[0], y: position[1], width: 0, height: 0 }, menuItems);
      }
      break;

    default:
      console.warn("Unknown message from hub", message);
      break;
  }
}

/**
 * Process keyboard shortcuts
 * @param event The event
 * @returns Whether a shortcut was triggered
 */
function processKeydown(event: KeyboardEvent): boolean {
  let triggered = true;
  let modifier = event.metaKey || event.ctrlKey;
  let lowerKey = event.key.toLowerCase();
  if (event.shiftKey && modifier && lowerKey === "o") {
    openLocalLog();
  } else if (!event.shiftKey && modifier && lowerKey === "k") {
    sendMessage(hubPort, "show-connect-dialog");
  } else if (!event.shiftKey && modifier && lowerKey === "\\") {
    sendMessage(hubPort, "zoom-enabled");
  } else if (!event.shiftKey && modifier && lowerKey === ".") {
    sendMessage(hubPort, "toggle-sidebar");
  } else if (!event.shiftKey && modifier && lowerKey === "/") {
    sendMessage(hubPort, "toggle-controls");
  } else if (!event.shiftKey && modifier && lowerKey === "arrowleft") {
    sendMessage(hubPort, "move-tab", -1);
  } else if (!event.shiftKey && modifier && lowerKey === "arrowright") {
    sendMessage(hubPort, "move-tab", 1);
  } else if (!event.shiftKey && modifier && lowerKey === "[") {
    sendMessage(hubPort, "shift-tab", -1);
  } else if (!event.shiftKey && modifier && lowerKey === "]") {
    sendMessage(hubPort, "shift-tab", 1);
  } else if (!event.shiftKey && modifier && lowerKey === "e") {
    sendMessage(hubPort, "close-tab");
  } else if (event.shiftKey && modifier && lowerKey === ",") {
    openPreferences();
  } else if (!event.shiftKey && !modifier && event.altKey && !event.code.startsWith("Alt")) {
    triggered = false;
    NEW_TAB_TYPES.filter((tabType) => LITE_COMPATIBLE_TABS.includes(tabType)).forEach((tabType) => {
      let accelerator = getTabAccelerator(tabType).replace("Alt+", "").toLowerCase();
      if (accelerator.length > 0 && event.code.slice(-1).toLowerCase() === accelerator) {
        sendMessage(hubPort, "new-tab", tabType);
        triggered = true;
      }
    });
  } else if (event.code === "Escape") {
    closePopupWindow();
  } else {
    triggered = false;
  }
  if (triggered) {
    event.preventDefault();
  }
  return triggered;
}

// Get elements on page load
window.addEventListener("load", () => {
  // Load assets
  assetsPromise = loadAssets();

  // Get HTML elements
  HUB_FRAME = document.getElementsByClassName("hub-frame")[0] as HTMLIFrameElement;
  POPUP_FRAME = document.getElementsByClassName("popup-frame")[0] as HTMLIFrameElement;
  POINTER_BLOCK = document.getElementsByClassName("pointer-block")[0] as HTMLElement;
  TOO_SMALL_WARNING = document.getElementsByClassName("too-small")[0] as HTMLElement;
  MOBILE_WARNING = TOO_SMALL_WARNING.getElementsByClassName("mobile-warning")[0] as HTMLElement;
  MENU_ANCHOR = document.getElementsByClassName("menu-anchor")[0] as HTMLElement;
  applyLiteLook();

  fitStandaloneScreen();
  window.addEventListener("resize", fitStandaloneScreen);
  window.addEventListener("orientationchange", fitStandaloneScreen);
  window.addEventListener("pageshow", fitStandaloneScreen);
  trackKeyboard();

  // Set up too small warning
  let updateTooSmallWarning = () => {
    TOO_SMALL_WARNING.hidden = window.innerWidth >= 320 && window.innerHeight >= 280;
    let userAgent = navigator.userAgent.toLowerCase();
    MOBILE_WARNING.hidden =
      !userAgent.includes("iphone") && !userAgent.includes("android") && !userAgent.includes("mobile");
  };
  window.addEventListener("resize", () => updateTooSmallWarning());
  updateTooSmallWarning();

  // Set up pointer block
  POINTER_BLOCK.addEventListener("click", () => {
    popupMenu.close();
  });

  // Prevent dragging
  document.addEventListener("mousedown", (event) => event.preventDefault());
  document.addEventListener("mousemove", (event) => event.preventDefault());

  // Set up keyboard shortcuts
  window.addEventListener(
    "keydown",
    (event) => {
      if (!processKeydown(event)) {
        HUB_FRAME.contentWindow?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: event.key,
            code: event.code,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey
          })
        );
      }
    },
    { capture: true }
  );
  window.addEventListener(
    "keyup",
    (event) => {
      HUB_FRAME.contentWindow?.dispatchEvent(
        new KeyboardEvent("keyup", {
          key: event.key,
          code: event.code,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey
        })
      );
    },
    { capture: true }
  );

  // Handle hub loading
  if (HUB_FRAME.contentWindow?.document.readyState === "complete") {
    initHub();
  } else {
    HUB_FRAME.addEventListener("load", () => {
      initHub();
    });
  }
});
