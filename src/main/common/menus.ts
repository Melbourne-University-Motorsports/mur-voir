// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// The menus the hub asks for, as plain data. Electron's main process turns them into native menus and Lite's into
// popup menus, so both show the same items and send the same answers.

import ButtonRect from "../../shared/ButtonRect";
import { Field2dCameraMode } from "../../shared/Field2dCameraMode";
import LineGraphFilter from "../../shared/LineGraphFilter";
import { CriticalLimitsPrompt, HubToMain, NumericAxisPrompt } from "../../shared/MainMessages";
import { SourceListConfig, SourceListItemState } from "../../shared/SourceListConfig";
import { Units } from "../../shared/units";
import { MainHost } from "./MainHost";
import { addRecentUnits, readRecentUnits } from "./store";

export type MenuEntry = MenuItemEntry | "separator";

export interface MenuItemEntry {
  label: string;
  /** A check mark when true. Items that can be checked set it either way. */
  checked?: boolean;
  /** False greys the item out. */
  enabled?: boolean;
  /** False hides the item; desktop uses hidden items for extra keyboard shortcuts. */
  visible?: boolean;
  /** A colour swatch ("#rrggbb"), for options that pick a trace colour. */
  color?: string;
  /** Electron accelerator syntax, e.g. "CmdOrCtrl+K". Lite shows its own shortcuts. */
  accelerator?: string;
  click?: () => void;
  submenu?: MenuEntry[];
}

/** Where a menu opens: beside the button (`right`), below it, or where the pointer is (desktop only). */
export interface MenuAnchor {
  rect: ButtonRect;
  place: "right" | "below" | "pointer";
}

/** A point, as a zero-sized rectangle. */
export function pointRect(position: [number, number]): ButtonRect {
  return { x: position[0], y: position[1], width: 0, height: 0 };
}

/** Playback speed and looping, from the play button's context menu. */
export function showPlaybackOptions(host: MainHost, data: HubToMain["ask-playback-options"]) {
  const { speed, looping } = data;
  host.showMenu(
    [
      ...[0.25, 0.5, 1, 1.5, 2, 4, 8].map(
        (value): MenuEntry => ({
          label: (value * 100).toString() + "%",
          checked: value === speed,
          click: () => host.send("set-playback-options", { speed: value, looping })
        })
      ),
      "separator",
      {
        label: "Loop Visible Range",
        checked: looping,
        click: () => host.send("set-playback-options", { speed, looping: !looping })
      }
    ],
    { rect: data.rect, place: "right" }
  );
}

/** The 2D field camera modes. `select` sends the choice to the page that asked. */
export function cameraMenu(selected: Field2dCameraMode, select: (mode: Field2dCameraMode) => void): MenuEntry[] {
  const item = (label: string, mode: Field2dCameraMode): MenuEntry => ({
    label,
    checked: selected === mode,
    click: () => select(mode)
  });
  return [
    item("Unlocked", Field2dCameraMode.Unlocked),
    item("Locked to Robot", Field2dCameraMode.Robot),
    item("Locked to Robot & Rotation", Field2dCameraMode.RobotAndRotation)
  ];
}

/** Rename for a tab's context menu. */
export function showRenameTabMenu(host: MainHost, data: HubToMain["ask-rename-tab"]) {
  host.showMenu(
    [
      {
        label: "Rename Tab",
        click: () => host.renameTab(data.name, (name) => host.send("rename-tab", { index: data.index, name }))
      }
    ],
    { rect: data.rect, place: "pointer" }
  );
}

/** Clear All for a source list. */
export function showSourceListClearMenu(host: MainHost, data: HubToMain["source-list-clear-prompt"]) {
  host.showMenu([{ label: "Clear All", click: () => host.send("source-list-clear-response", { uuid: data.uuid }) }], {
    rect: data.rect,
    place: "right"
  });
}

/** Asks for one critical limit of a Trackside field and sends it to the hub. */
export function editCriticalLimit(host: MainHost, prompt: CriticalLimitsPrompt, key: string, side: "low" | "high") {
  const { uuid, unit, limits } = prompt;
  host.editRange({ kind: "limit", range: [limits.low ?? null, limits.high ?? null], field: key, unit, side }, (range) =>
    host.send("edit-trackside-limits", {
      uuid,
      key,
      limits: { low: range[0] ?? undefined, high: range[1] ?? undefined }
    })
  );
}

/** A source list item's menu: its options and type, or a Trackside tile's critical limits. */
export function showSourceListTypeMenu(host: MainHost, data: HubToMain["source-list-type-prompt"]) {
  const anchor: MenuAnchor = { rect: data.rect, place: "right" };
  const { uuid, config, state, criticalLimits } = data;
  if (criticalLimits) {
    host.showMenu(
      (["low", "high"] as const).map((side) => ({
        label: side === "low" ? "Set critical minimum" : "Set critical maximum",
        click: () => editCriticalLimit(host, criticalLimits, state.logKey, side)
      })),
      anchor
    );
    return;
  }
  const respond = () => host.send("source-list-type-response", { uuid, state });
  host.showMenu(
    sourceListTypeMenu(config, state, respond, () => host.showSourceListHelp(config)),
    anchor
  );
}

/** The options and type choices for one source list item. Choices change `state`, then call `respond`. */
export function sourceListTypeMenu(
  config: SourceListConfig,
  state: SourceListItemState,
  respond: () => void,
  showHelp: () => void
): MenuEntry[] {
  const items: MenuEntry[] = [];
  const color = (value: string) => (value.startsWith("#") ? value : undefined);

  // Options of the current type
  const currentTypeConfig = config.types.find((typeConfig) => typeConfig.key === state.type)!;
  const optionItems = (optionConfig: (typeof currentTypeConfig.options)[number]) =>
    optionConfig.values.map(
      (optionValue): MenuEntry => ({
        label: optionValue.display,
        checked: optionValue.key === state.options[optionConfig.key],
        color: color(optionValue.key),
        click: () => {
          state.options[optionConfig.key] = optionValue.key;
          respond();
        }
      })
    );
  if (currentTypeConfig.options.length === 1) {
    items.push(...optionItems(currentTypeConfig.options[0]));
  } else {
    currentTypeConfig.options.forEach((optionConfig) => {
      items.push({ label: optionConfig.display, submenu: optionItems(optionConfig) });
    });
  }

  // Other types this field can show as
  const validTypes = config.types.filter(
    (typeConfig) => typeConfig.sourceTypes.includes(state.logType) && typeConfig.childOf === currentTypeConfig.childOf
  );
  if (validTypes.length > 1) {
    if (items.length > 0) items.push("separator");
    validTypes.forEach((typeConfig) => {
      const current = state.type === typeConfig.key;
      // Switching type keeps the options the new type also has, and takes the first value for the rest
      const switchType = () => {
        state.type = typeConfig.key;
        const newOptions: { [key: string]: string } = {};
        typeConfig.options.forEach((optionConfig) => {
          const kept =
            optionConfig.key in state.options &&
            optionConfig.values.map((valueConfig) => valueConfig.key).includes(state.options[optionConfig.key]);
          newOptions[optionConfig.key] = kept ? state.options[optionConfig.key] : optionConfig.values[0].key;
        });
        state.options = newOptions;
      };
      const initialOption = current
        ? undefined
        : typeConfig.options.find((optionConfig) => optionConfig.key === typeConfig.initialSelectionOption);
      if (initialOption === undefined) {
        items.push({
          label: typeConfig.display,
          checked: current,
          click: () => {
            switchType();
            respond();
          }
        });
      } else {
        items.push({
          label: typeConfig.display,
          submenu: initialOption.values.map((optionValue) => ({
            label: optionValue.display,
            color: color(optionValue.key),
            click: () => {
              switchType();
              state.options[typeConfig.initialSelectionOption!] = optionValue.key;
              respond();
            }
          }))
        });
      }
    });
  }

  if (items.length === 0) items.push({ label: "No Options", enabled: false });
  items.push("separator", { label: "Help", click: showHelp });
  return items;
}

/** A line graph axis menu: locking, units, filters, help and clearing. */
export function showAxisMenu(host: MainHost, prompt: HubToMain["ask-edit-axis"]) {
  const items: MenuEntry[] = [];
  if (prompt.legend === "discrete") {
    const showRobotMode = prompt.showRobotMode;
    items.push({
      label: "Show Robot Mode",
      checked: showRobotMode,
      click: () => host.send("set-robot-mode-visible", { showRobotMode: !showRobotMode })
    });
  } else {
    items.push(...numericAxisItems(host, prompt), "separator");
  }
  items.push(
    { label: "Help", click: () => host.showSourceListHelp(prompt.config) },
    { label: "Clear All", click: () => host.send("clear-axis", prompt.legend) }
  );
  host.showMenu(items, { rect: prompt.rect, place: "right" });
}

function numericAxisItems(host: MainHost, prompt: NumericAxisPrompt): MenuEntry[] {
  const { legend, lockedRange, autoUnitGroup, autoUnitSelected, autoUnitDefault, unitConversion, filter } = prompt;
  const edit = (change: { lockedRange?: [number, number] | [null, null] | null; filter?: LineGraphFilter }) =>
    host.send("edit-axis", {
      legend,
      lockedRange: change.lockedRange !== undefined ? change.lockedRange : lockedRange,
      unitConversion,
      filter: change.filter ?? filter
    });
  const usePreset = (preset: Units.UnitConversionPreset) => {
    unitConversion.autoTarget = null;
    unitConversion.preset = preset;
    edit({});
    addRecentUnits(host.store, preset);
  };
  const items: MenuEntry[] = [
    {
      label: "Lock Axis",
      checked: lockedRange !== null,
      click: () => edit({ lockedRange: lockedRange === null ? [null, null] : null })
    },
    {
      label: "Edit Range",
      enabled: lockedRange !== null,
      // An axis range comes back as two numbers
      click: () =>
        host.editRange({ kind: "axis", range: lockedRange! }, (range) =>
          edit({ lockedRange: range as [number, number] })
        )
    },
    "separator"
  ];

  // Automatic units
  switch (autoUnitGroup) {
    case "none":
      items.push({ label: "(No Unit Metadata)", enabled: false });
      break;
    case "inconsistent":
      items.push({ label: "(Inconsistent Units)", enabled: false });
      break;
    default:
      Object.keys(Units.UNIT_GROUPS[autoUnitGroup]).forEach((unit) => {
        items.push({
          label: unit.charAt(0).toUpperCase() + unit.slice(1) + (unit === autoUnitDefault ? " [Default]" : ""),
          checked: autoUnitSelected === unit,
          click: () => {
            unitConversion.autoTarget = unit;
            unitConversion.preset = null;
            edit({});
          }
        });
      });
      break;
  }

  // Manual units
  const recentUnits = readRecentUnits(host.store);
  const capitalize = (text: string) => text.replace(/(^\w|\s\w|\/\w)/g, (m) => m.toUpperCase());
  items.push({
    label: "Manual Units",
    submenu: [
      {
        label: "Edit Conversion",
        click: () =>
          host.editUnitConversion(unitConversion.preset ?? Units.NoopUnitConversion, (preset) => {
            if (preset !== null) usePreset(preset);
          })
      },
      {
        label: "Disable Automatic Units",
        checked: unitConversion.preset !== null,
        click: () => {
          unitConversion.autoTarget = null;
          unitConversion.preset = unitConversion.preset === null ? Units.NoopUnitConversion : null;
          edit({});
        }
      },
      {
        label: "Reset Units",
        enabled:
          unitConversion.preset !== null &&
          JSON.stringify(unitConversion.preset) !== JSON.stringify(Units.NoopUnitConversion),
        click: () => {
          unitConversion.autoTarget = null;
          unitConversion.preset = Units.NoopUnitConversion;
          edit({});
        }
      },
      ...(recentUnits.length > 0 ? [{ label: "— Recent Presets —", enabled: false }] : []),
      ...recentUnits.map((preset): MenuEntry => {
        const fromTo =
          preset.from === undefined || preset.to === undefined
            ? ""
            : capitalize(preset.from) + " → " + capitalize(preset.to);
        const factor = preset.factor === 1 ? "" : "x" + preset.factor.toString();
        return {
          label: fromTo + (fromTo.length > 0 && factor.length > 0 ? ", " : "") + factor,
          click: () => usePreset(preset)
        };
      })
    ]
  });
  items.push("separator");

  // Filters
  const toggleFilter = (target: LineGraphFilter) => edit({ filter: filter === target ? LineGraphFilter.None : target });
  items.push(
    {
      label: "Differentiate",
      checked: filter === LineGraphFilter.Differentiate,
      click: () => toggleFilter(LineGraphFilter.Differentiate)
    },
    {
      label: "Integrate",
      checked: filter === LineGraphFilter.Integrate,
      click: () => toggleFilter(LineGraphFilter.Integrate)
    }
  );
  return items;
}
