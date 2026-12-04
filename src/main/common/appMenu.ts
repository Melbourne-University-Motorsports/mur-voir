// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// The application menu: App, File, View, Tabs and Help. Desktop builds its native menu bar from it (adding the
// system items Electron provides) and Lite builds its title bar menus and keyboard shortcuts.

import { DEFAULT_LAYOUTS } from "../../shared/DefaultLayouts";
import { LiveSourceInfo } from "../../shared/LiveSourceInfo";
import { MainToHub } from "../../shared/MainMessages";
import { MessageSender } from "../../shared/NamedMessage";
import TabType, { getTabAccelerator } from "../../shared/TabType";
import { GITHUB_REPOSITORY } from "../github";
import { MenuItemEntry } from "./menus";

/** A Lite keyboard shortcut: the key (as KeyboardEvent.key, lower case) with Cmd or Ctrl, and maybe Shift. */
export interface LiteShortcut {
  key: string;
  shift?: boolean;
  /** How the menu shows the key. */
  label: string;
}

export type AppMenuItem = (MenuItemEntry & { liteShortcut?: LiteShortcut; submenu?: AppMenuItem[] }) | "separator";

export interface AppMenuSection {
  /** Lite's title bar has a button for each section; desktop's menu bar adds Edit and Window. */
  id: "app" | "file" | "view" | "tabs" | "help";
  label: string;
  items: AppMenuItem[];
}

/** What only one build's menu does. */
export type AppCommand =
  | "about"
  | "preferences"
  | "licenses"
  | "open-log"
  | "download-runs"
  | "export-layout"
  | "import-layout"
  // Desktop
  | "add-logs"
  | "show-assets-folder"
  | "toggle-custom-assets-folder"
  | "new-tab-popup"
  | "new-window"
  | "close-window"
  | "close-tab"
  // Lite
  | "upload-asset";

export interface AppMenuContext {
  platform: "desktop" | "lite";
  liveSources: LiveSourceInfo[];
  /** The live source the preferences pick. */
  selectedLiveSource: string | undefined;
  /** Desktop: whether a custom assets folder is set. */
  customAssetsFolder?: boolean;
  /** The New Tab submenu, from the tab registry. */
  newTabItems: AppMenuItem[];
  /** Sends a message to the hub the menu acts on (the focused window on desktop). */
  toHub: MessageSender<MainToHub>;
  run(command: AppCommand): void;
  selectLiveSource(id: string): void;
  openLink(url: string): void;
}

/** How Lite shows a New Tab shortcut ("⌥ G"), or "" for a tab type with none (its accelerator is a bare "Alt+"). */
export function liteTabShortcut(type: TabType): string {
  const key = getTabAccelerator(type).replace("Alt+", "");
  return key === "" ? "" : "\u2325 " + key;
}

/** The live source the preferences pick, falling back to MUR Telemetry, then the first source. */
export function selectedLiveSourceId(sources: LiveSourceInfo[], liveMode: string): string | undefined {
  return (
    sources.find((source) => source.id === liveMode)?.id ??
    sources.find((source) => source.id === "mur")?.id ??
    sources[0]?.id
  );
}

export function appMenu(context: AppMenuContext): AppMenuSection[] {
  const { platform, toHub, run } = context;
  const desktop = platform === "desktop";
  const onlyOn = (on: "desktop" | "lite", items: AppMenuItem[]) => (platform === on ? items : []);
  return [
    {
      id: "app",
      label: "App",
      items: [
        { label: desktop ? "About mur-voir" : "About mur-voir Lite", click: () => run("about") },
        {
          label: "Show Preferences",
          accelerator: "CmdOrCtrl+,",
          liteShortcut: { key: ",", shift: true, label: "," },
          click: () => run("preferences")
        },
        { label: "Show Licenses", click: () => run("licenses") },
        ...onlyOn("desktop", [
          "separator",
          { label: "Show Assets Folder", click: () => run("show-assets-folder") },
          {
            label: "Use Custom Assets Folder",
            checked: context.customAssetsFolder ?? false,
            click: () => run("toggle-custom-assets-folder")
          }
        ])
      ]
    },
    {
      id: "file",
      label: "File",
      items: [
        {
          label: "Open Log",
          accelerator: "CmdOrCtrl+O",
          liteShortcut: { key: "o", shift: true, label: "O" },
          click: () => run("open-log")
        },
        ...onlyOn("desktop", [
          { label: "Add New Log(s)…", accelerator: "CmdOrCtrl+Shift+O", click: () => run("add-logs") }
        ]),
        { label: "Download Runs…", click: () => run("download-runs") },
        { label: "Export Layout…", click: () => run("export-layout") },
        { label: "Import Layout…", click: () => run("import-layout") },
        ...DEFAULT_LAYOUTS.map(
          (layout): AppMenuItem => ({
            label: `Add ${layout.title} Layout`,
            click: () => toHub("add-default-layout", layout.id)
          })
        ),
        {
          label: "Connect…",
          accelerator: "CmdOrCtrl+K",
          liteShortcut: { key: "k", label: "K" },
          click: () => toHub("show-connect-dialog")
        },
        ...onlyOn("desktop", [
          {
            label: "Reconnect to Live Source",
            accelerator: "CmdOrCtrl+Alt+K",
            click: () => toHub("start-live", "robot")
          },
          { label: "Connect to Localhost", accelerator: "CmdOrCtrl+Shift+K", click: () => toHub("start-live", "sim") }
        ]),
        {
          label: "Live Source",
          submenu: context.liveSources.map((source) => ({
            label: source.name,
            checked: source.id === context.selectedLiveSource,
            click: () => context.selectLiveSource(source.id)
          }))
        },
        ...onlyOn("desktop", [
          { label: "Export Data…", accelerator: "CmdOrCtrl+E", click: () => toHub("start-export") },
          "separator",
          { label: "New Window", accelerator: "CommandOrControl+N", click: () => run("new-window") },
          { label: "Close Window", accelerator: "Shift+CmdOrCtrl+W", click: () => run("close-window") }
        ]),
        ...onlyOn("lite", [{ label: "Upload Asset", click: () => run("upload-asset") }])
      ]
    },
    {
      id: "view",
      label: "View",
      items: [
        {
          label: "Zoom to Enabled Range",
          accelerator: "CmdOrCtrl+\\",
          liteShortcut: { key: "\\", label: "\\" },
          click: () => toHub("zoom-enabled")
        },
        "separator",
        {
          label: "Toggle Sidebar",
          accelerator: "CmdOrCtrl+.",
          liteShortcut: { key: ".", label: "." },
          click: () => toHub("toggle-sidebar")
        },
        {
          label: "Toggle Controls",
          accelerator: "CmdOrCtrl+/",
          liteShortcut: { key: "/", label: "/" },
          click: () => toHub("toggle-controls")
        }
      ]
    },
    {
      id: "tabs",
      label: "Tabs",
      items: [
        { label: "New Tab", submenu: context.newTabItems },
        ...onlyOn("desktop", [
          // Hidden item for the keyboard shortcut
          {
            label: "New Tab (Shortcut)",
            visible: false,
            accelerator: "CmdOrCtrl+T",
            click: () => run("new-tab-popup")
          },
          { label: "New Pop-Out", accelerator: "CmdOrCtrl+Shift+T", click: () => toHub("new-satellite") }
        ]),
        "separator",
        {
          label: "Previous Tab",
          accelerator: "CmdOrCtrl+Left",
          liteShortcut: { key: "arrowleft", label: "←" },
          click: () => toHub("move-tab", -1)
        },
        {
          label: "Next Tab",
          accelerator: "CmdOrCtrl+Right",
          liteShortcut: { key: "arrowright", label: "→" },
          click: () => toHub("move-tab", 1)
        },
        "separator",
        {
          label: "Shift Left",
          accelerator: "CmdOrCtrl+[",
          liteShortcut: { key: "[", label: "[" },
          click: () => toHub("shift-tab", -1)
        },
        {
          label: "Shift Right",
          accelerator: "CmdOrCtrl+]",
          liteShortcut: { key: "]", label: "]" },
          click: () => toHub("shift-tab", 1)
        },
        "separator",
        {
          // The browser keeps Cmd/Ctrl+W for itself
          label: "Close Tab",
          accelerator: "CmdOrCtrl+W",
          liteShortcut: { key: "e", label: "E" },
          click: () => run("close-tab")
        }
      ]
    },
    {
      id: "help",
      label: "Help",
      items: [
        {
          label: "Report a Problem",
          click: () => context.openLink("https://github.com/" + GITHUB_REPOSITORY + "/issues")
        },
        { label: "GitHub Repository", click: () => context.openLink("https://github.com/" + GITHUB_REPOSITORY) },
        {
          label: "Based on AdvantageScope",
          click: () => context.openLink("https://github.com/Mechanical-Advantage/AdvantageScope")
        }
      ]
    }
  ];
}

/** The menu item a Lite key press triggers, if any. */
export function liteShortcutItem(
  sections: AppMenuSection[],
  event: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }
): MenuItemEntry | undefined {
  if (!event.metaKey && !event.ctrlKey) return undefined;
  const key = event.key.toLowerCase();
  for (const section of sections) {
    for (const item of section.items) {
      if (item === "separator" || item.liteShortcut === undefined) continue;
      if (item.liteShortcut.key === key && (item.liteShortcut.shift ?? false) === event.shiftKey) return item;
    }
  }
  return undefined;
}
