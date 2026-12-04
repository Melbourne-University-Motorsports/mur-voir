// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { ensureThemeContrast } from "../../shared/Colors";
import { colorSchemeKey } from "../../shared/ColorScheme";
import { axisDisplayUnit, formatChannelValue } from "../../shared/display/ChannelProfile";
import { formatSignedSeconds, heldValueAt, sectorDeltaText } from "../../shared/laps/LapAnalysis";
import { interpolate, lapSamples, sectorBlocks } from "../../shared/laps/LapEngine";
import LineGraphFilter from "../../shared/LineGraphFilter";
import DecimatedSeries from "../../shared/log/DecimatedSeries";
import LogField from "../../shared/log/LogField";
import LoggableType from "../../shared/log/LoggableType";
import { getLogValueText } from "../../shared/log/LogUtil";
import { LogValueSetNumber } from "../../shared/log/LogValueSets";
import { AKIT_TIMESTAMP_KEYS, getRobotStateRanges } from "../../shared/log/RobotState";
import { SteppedSeries, steppedWindows } from "../../shared/log/SteppedSeries";
import {
  LineGraphRendererCommand,
  LineGraphRendererCommand_Alert,
  LineGraphRendererCommand_AlertSet,
  LineGraphRendererCommand_DiscreteField,
  LineGraphRendererCommand_NumericField
} from "../../shared/renderers/LineGraphRenderer";
import { SelectionMode } from "../../shared/Selection";
import { SourceListState } from "../../shared/SourceListConfig";
import { isDarkMode } from "../../shared/ThemeMode";
import { clipGaps, TraceGapCache } from "../../shared/TraceGaps";
import { tileLabel } from "../../shared/Trackside";
import { Units } from "../../shared/units";
import { clampValue, createUUID, scaleValueClamped } from "../../shared/util";
import { getLapInputFields, LAP_COLORS, lapService } from "../LapService";
import { isMobileLayout } from "../MobileLayout";
import SourceList from "../SourceList";
import { LineGraphController_DiscreteConfig, LineGraphController_NumericConfig } from "./LineGraphController_Config";
import { previewNumberCommand } from "./NumberPreview";
import TabController from "./TabController";

type NumericCommandCacheValue = LineGraphRendererCommand_NumericField & { hasUnit: boolean };
export type LineGraphHeaderReadout = {
  label: string;
  color: string;
  value: string;
  axis: "left" | "right" | "discrete";
};
type ConvertedSamples = {
  config: string;
  history: number;
  discard: number;
  start: number;
  timestamps: number[];
  values: number[];
};

const graphSession = createUUID();
let graphDataRevision = 0;

/** Index of the first sample at or after `time` (binary search over sorted timestamps). */
function sampleIndex(timestamps: number[], time: number): number {
  let lo = 0;
  let hi = timestamps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timestamps[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Inserts a sample in time order unless one already exists at that time. */
function insertSample(data: LogValueSetNumber, time: number, value: number) {
  const index = sampleIndex(data.timestamps, time);
  if (data.timestamps[index] === time) return;
  data.timestamps.splice(index, 0, time);
  data.values.splice(index, 0, value);
}

/** The series value at `time`: exact when sampled, linear between neighbours, else the nearest end. */
function valueAtTime(data: LogValueSetNumber, time: number): number {
  const { timestamps, values } = data;
  if (timestamps.length === 0) return NaN;
  const index = sampleIndex(timestamps, time);
  if (timestamps[index] === time) return values[index];
  if (index === 0) return values[0];
  if (index === timestamps.length) return values[index - 1];
  return scaleValueClamped(time, [timestamps[index - 1], timestamps[index]], [values[index - 1], values[index]]);
}

export default class LineGraphController implements TabController {
  private events = new AbortController();
  dispose() {
    this.events.abort();
    this.leftSourceList.stop();
    this.discreteSourceList.stop();
    this.rightSourceList.stop();
  }

  UUID = createUUID();

  private periodStats = new WeakMap<LogField, TraceGapCache>();
  private convertedSamples = new WeakMap<LogField, ConvertedSamples>();
  private steppedSeries = new WeakMap<LogField, SteppedSeries>();
  private fieldIds = new WeakMap<LogField, number>();
  private nextFieldId = 0;
  private lastGraph?: { log: typeof window.log; key: string; command: LineGraphRendererCommand };

  private RANGE_MARGIN = 0.05;
  private MIN_AXIS_RANGE = 1e-5;
  private MAX_AXIS_RANGE = 1e20;
  private MAX_VALUE = 1e20;

  private leftSourceList: SourceList;
  private discreteSourceList: SourceList;
  private rightSourceList: SourceList;

  private leftLockedRange: [number, number] | null = null;
  private rightLockedRange: [number, number] | null = null;
  private leftUnitConversion: Units.UIUnitOptions = { autoTarget: null, preset: null };
  private rightUnitConversion: Units.UIUnitOptions = { autoTarget: null, preset: null };
  private leftFilter = LineGraphFilter.None;
  private rightFilter = LineGraphFilter.None;

  private leftNumericCommandCache: { [key: string]: NumericCommandCacheValue } = {};
  /** Reduced fields for wide views, kept between frames so live data is reduced only once. */
  private decimated = new Map<string, DecimatedSeries>();
  /** Unit conversions of reduced commands, whose previews read the exact sample from the log. */
  private rawPreviews = new WeakMap<NumericCommandCacheValue, (value: number) => number>();
  private rightNumericCommandCache: { [key: string]: NumericCommandCacheValue } = {};
  private leftUnitCache: Units.UnitConfig | null = null;
  private rightUnitCache: Units.UnitConfig | null = null;
  private showRobotMode = false;
  private lapMode = "time";
  private lapSelect: HTMLSelectElement;

  constructor(
    root: HTMLElement,
    private readonly invalidateVisibleFields?: () => void
  ) {
    const mode = document.createElement("select");
    this.lapSelect = mode;
    mode.className = "lap-axis-mode mv-select";
    mode.setAttribute("aria-label", "Line graph x-axis mode");
    [
      ["time", "Session time"],
      ["lapTime", "Lap time overlay · experimental"],
      ["distance", "Lap distance + ΔT · experimental"]
    ].forEach(([value, label]) => mode.add(new Option(label, value)));
    mode.onchange = () => {
      this.setLapMode(mode.value);
      this.updateAxisLabels();
    };
    const controls = document.createElement("div");
    controls.className = "graph-inline-controls";
    const modeLabel = document.createElement("label");
    modeLabel.className = "lap-axis-label";
    modeLabel.append("X axis", mode);
    controls.append(modeLabel);
    root.append(controls);
    // A sector double-clicked on the split bar is shared through the lap service, so the Track Map can zoom to it
    window.addEventListener(
      "sector-zoom",
      (event) => {
        const { lap, range } = (event as CustomEvent).detail;
        lapService.focus = { lap, range, id: event.timeStamp };
      },
      { signal: this.events.signal }
    );
    window.messagePort?.addEventListener(
      "message",
      (event) => {
        const message = event.data;
        if (message.name === "sector-zoom" && message.data.uuid === this.UUID) {
          lapService.focus = { ...message.data.focus, id: performance.now() };
        }
      },
      { signal: this.events.signal }
    );
    // Make source lists
    this.leftSourceList = new SourceList(
      root.getElementsByClassName("line-graph-left")[0] as HTMLElement,
      LineGraphController_NumericConfig,
      [() => this.rightSourceList.getState(), () => this.discreteSourceList.getState()],
      (rect) => {
        // Get auto unit info
        let source = this.leftSourceList.getState();
        let autoTarget = this.getAxisUnitAutoTarget(source, this.leftUnitConversion, true);
        let autoUnitGroup: string | "none" | "inconsistent" = "none";
        let autoUnitSelected: string | null = null;
        switch (autoTarget.status) {
          case "success":
            autoUnitGroup = Units.GROUP_BY_UNIT[autoTarget.unit];
            autoUnitSelected = this.leftUnitConversion.preset === null ? autoTarget.unit : null;
            break;

          case "inconsistent":
            autoUnitGroup = "inconsistent";
            break;
        }

        // Send message
        let sourceVisible = source.filter((item) => item.visible && window.log.getField(item.logKey) !== null);
        window.sendMainMessage("ask-edit-axis", {
          rect: rect,
          legend: "left",
          lockedRange: this.leftLockedRange,
          autoUnitGroup: autoUnitGroup,
          autoUnitSelected: autoUnitSelected,
          autoUnitDefault: sourceVisible.length === 1 ? window.log.getUnit(sourceVisible[0].logKey) : null,
          unitConversion: this.leftUnitConversion,
          filter: this.leftFilter,
          config: LineGraphController_NumericConfig
        });
      },
      (key: string, time: number) =>
        this.getPreview(key, time, this.leftNumericCommandCache, this.leftUnitCache, this.leftFilter)
    );
    this.leftSourceList.setTitle("Left Axis");

    this.rightSourceList = new SourceList(
      root.getElementsByClassName("line-graph-right")[0] as HTMLElement,
      LineGraphController_NumericConfig,
      [() => this.leftSourceList.getState(), () => this.discreteSourceList.getState()],
      (rect) => {
        // Get auto unit info
        let source = this.rightSourceList.getState();
        let autoTarget = this.getAxisUnitAutoTarget(source, this.rightUnitConversion, true);
        let autoUnitGroup: string | "none" | "inconsistent" = "none";
        let autoUnitSelected: string | null = null;
        switch (autoTarget.status) {
          case "success":
            autoUnitGroup = Units.GROUP_BY_UNIT[autoTarget.unit];
            autoUnitSelected = this.rightUnitConversion.preset === null ? autoTarget.unit : null;
            break;

          case "inconsistent":
            autoUnitGroup = "inconsistent";
            break;
        }

        // Send message
        let sourceVisible = source.filter((item) => item.visible && window.log.getField(item.logKey) !== null);
        window.sendMainMessage("ask-edit-axis", {
          rect: rect,
          legend: "right",
          lockedRange: this.rightLockedRange,
          unitConversion: this.rightUnitConversion,
          autoUnitGroup: autoUnitGroup,
          autoUnitSelected: autoUnitSelected,
          autoUnitDefault: sourceVisible.length === 1 ? window.log.getUnit(sourceVisible[0].logKey) : null,
          filter: this.rightFilter,
          config: LineGraphController_NumericConfig
        });
      },
      (key: string, time: number) =>
        this.getPreview(key, time, this.rightNumericCommandCache, this.rightUnitCache, this.rightFilter)
    );
    this.rightSourceList.setTitle("Right Axis");

    this.discreteSourceList = new SourceList(
      root.getElementsByClassName("line-graph-discrete")[0] as HTMLElement,
      LineGraphController_DiscreteConfig,
      [() => this.leftSourceList.getState(), () => this.rightSourceList.getState()],
      (rect) => {
        window.sendMainMessage("ask-edit-axis", {
          rect: rect,
          legend: "discrete",
          showRobotMode: this.showRobotMode,
          lapMode: this.lapMode,
          config: LineGraphController_DiscreteConfig
        });
      }
    );
    // The right axis is locked to ΔT in lap modes, which its title and list already say.
    this.rightSourceList.beforeAdd = () => this.lapMode === "time";
  }

  private axisTitle(source: SourceList, unit: Units.UnitConfig | null, filter: LineGraphFilter): string {
    const fields = source.getState().filter((f) => f.visible);
    const name = fields.length === 1 ? fields[0].logKey.split(/[/.]/).pop() : "Signals";
    const suffix = unit ? Units.getSuffixForFilter(unit.suffix, filter) : "";
    return fields.length ? name + (suffix ? ` [${suffix}]` : "") : "";
  }

  saveState(): unknown {
    return {
      leftSources: this.leftSourceList.getState(),
      rightSources: this.rightSourceList.getState(),
      discreteSources: this.discreteSourceList.getState(),

      leftLockedRange: this.leftLockedRange,
      rightLockedRange: this.rightLockedRange,

      leftUnitConversion: this.leftUnitConversion,
      rightUnitConversion: this.rightUnitConversion,

      leftFilter: this.leftFilter,
      rightFilter: this.rightFilter,
      showRobotMode: this.showRobotMode,
      lapMode: this.lapMode
    };
  }

  restoreState(state: unknown): void {
    if (typeof state !== "object" || state === null) return;

    if ("leftLockedRange" in state) {
      this.leftLockedRange = state.leftLockedRange as [number, number] | null;
    }
    if ("rightLockedRange" in state) {
      this.rightLockedRange = state.rightLockedRange as [number, number] | null;
    }
    if ("leftUnitConversion" in state) {
      this.leftUnitConversion = state.leftUnitConversion as Units.UIUnitOptions;
    }
    if ("rightUnitConversion" in state) {
      this.rightUnitConversion = state.rightUnitConversion as Units.UIUnitOptions;
    }
    if ("leftFilter" in state) {
      this.leftFilter = state.leftFilter as LineGraphFilter;
    }
    if ("rightFilter" in state) {
      this.rightFilter = state.rightFilter as LineGraphFilter;
    }
    if ("showRobotMode" in state) {
      this.showRobotMode = state.showRobotMode as boolean;
    }
    if ("lapMode" in state && ["time", "lapTime", "distance"].includes(String(state.lapMode))) {
      this.setLapMode(String(state.lapMode));
      this.lapSelect.value = this.lapMode;
    }
    this.updateAxisLabels();

    if ("leftSources" in state) {
      this.leftSourceList.setState(state.leftSources as SourceListState);
    }
    if ("rightSources" in state) {
      this.rightSourceList.setState(state.rightSources as SourceListState);
    }
    if ("discreteSources" in state) {
      this.discreteSourceList.setState(state.discreteSources as SourceListState);
    }
  }

  /** Updates the axis labels based on the locked and unit conversion status. */
  private updateAxisLabels() {
    let leftLabels: string[] = [];
    if (this.leftLockedRange !== null) {
      leftLabels.push("Locked");
    }
    if (this.leftUnitConversion.preset !== null) {
      if (this.leftUnitConversion.preset.type !== null || this.leftUnitConversion.preset.factor !== 1) {
        leftLabels.push("Converted");
      } else {
        leftLabels.push("No Units");
      }
    }
    switch (this.leftFilter) {
      case LineGraphFilter.Differentiate:
        leftLabels.push("Differentiated");
        break;
      case LineGraphFilter.Integrate:
        leftLabels.push("Integrated");
        break;
    }
    if (leftLabels.length > 0) {
      this.leftSourceList.setTitle("Left Axis [" + leftLabels.join(", ") + "]");
    } else {
      this.leftSourceList.setTitle("Left Axis");
    }

    for (const item of this.rightSourceList.getState()) {
      if (this.lapMode !== "time")
        this.rightSourceList.itemStatus.set(item.logKey, { text: "Hidden in lap mode · ΔT only", error: false });
      else this.rightSourceList.itemStatus.delete(item.logKey);
    }
    let rightLabels: string[] = [];
    if (this.rightLockedRange !== null) {
      rightLabels.push("Locked");
    }
    if (this.rightUnitConversion.preset !== null) {
      if (this.rightUnitConversion.preset.type !== null || this.rightUnitConversion.preset.factor !== 1) {
        rightLabels.push("Converted");
      } else {
        rightLabels.push("No Units");
      }
    }
    switch (this.rightFilter) {
      case LineGraphFilter.Differentiate:
        rightLabels.push("Differentiated");
        break;
      case LineGraphFilter.Integrate:
        rightLabels.push("Integrated");
        break;
    }
    if (this.lapMode !== "time") {
      this.rightSourceList.setTitle("ΔT [s] · locked (separate strip)");
    } else if (rightLabels.length > 0) {
      this.rightSourceList.setTitle("Right Axis [" + rightLabels.join(", ") + "]");
    } else {
      this.rightSourceList.setTitle("Right Axis");
    }
  }

  /** Adjusts the locked range and unit conversion for an axis. */
  editAxis(
    legend: string,
    lockedRange: [number, number] | null,
    unitConversion: Units.UIUnitOptions,
    filter: LineGraphFilter
  ) {
    switch (legend) {
      case "left":
        if (lockedRange === null) {
          this.leftLockedRange = null;
        } else if (lockedRange[0] === null && lockedRange[1] === null) {
          this.leftLockedRange = this.getCommand().leftRange;
        } else {
          this.leftLockedRange = lockedRange;
        }
        this.leftUnitConversion = unitConversion;
        this.leftFilter = filter;
        break;

      case "right":
        if (lockedRange === null) {
          this.rightLockedRange = null;
        } else if (lockedRange[0] === null && lockedRange[1] === null) {
          this.rightLockedRange = this.getCommand().rightRange;
        } else {
          this.rightLockedRange = lockedRange;
        }
        this.rightUnitConversion = unitConversion;
        this.rightFilter = filter;
        break;
    }
    this.updateAxisLabels();
  }

  /** Clears the fields for an axis. */
  clearAxis(legend: string) {
    switch (legend) {
      case "left":
        this.leftSourceList.clear();
        break;
      case "right":
        this.rightSourceList.clear();
        break;
      case "discrete":
        this.discreteSourceList.clear();
        break;
    }
  }

  /** Sets the state of the robot mode visualization. */
  setRobotModeVisible(showRobotMode: boolean) {
    this.showRobotMode = showRobotMode;
    window.requestAnimationFrame(() => this.refresh());
  }

  refresh(): void {
    this.leftSourceList.refresh();
    this.discreteSourceList.refresh();
    this.rightSourceList.refresh();
  }

  newAssets(): void {}

  private setLapMode(mode: string) {
    if (mode === this.lapMode) return;
    this.lapMode = mode;
    this.invalidateVisibleFields?.();
  }

  getActiveFields(): string[] {
    return [
      ...this.leftSourceList.getActiveFields(),
      ...this.discreteSourceList.getActiveFields(),
      ...this.rightSourceList.getActiveFields()
    ];
  }

  /** The lap axes need the lap detection inputs. */
  getBackgroundFieldSupplier() {
    return this.lapMode === "time" ? undefined : getLapInputFields;
  }

  getTimelineBands() {
    return this.lapMode === "time" ? undefined : lapService.bands();
  }

  showTimeline(): boolean {
    return false;
  }

  followsLiveTime(): boolean {
    return this.lapMode === "time";
  }

  getHeaderReadouts(): { timeText: string | null; items: LineGraphHeaderReadout[] } {
    const dark = isDarkMode();
    const log = window.log;
    const renderTime = window.selection.getRenderTime();
    const timelineRange = window.selection.getTimelineRange();
    const logRange = log.getTimestampRange();
    const time = renderTime ?? Math.min(logRange[1], timelineRange[1]);
    const mode = window.selection.getMode();
    const hovered = window.selection.getHoveredTime();
    const timeText =
      renderTime !== null &&
      Number.isFinite(time) &&
      (mode === SelectionMode.Static || mode === SelectionMode.Playback || hovered !== null)
        ? (renderTime + log.getTimestampDisplayOffset()).toFixed(1) + "s"
        : null;
    const items: LineGraphHeaderReadout[] = [];
    const addNumeric = (
      sourceList: SourceList,
      cache: { [key: string]: NumericCommandCacheValue },
      unitCache: Units.UnitConfig | null,
      filter: LineGraphFilter,
      axis: "left" | "right"
    ) => {
      for (const item of sourceList.getState()) {
        if (!item.visible) continue;
        const label = tileLabel(log.getMetadataString(item.logKey), item.logKey, item.dbcSignal);
        const color = ensureThemeContrast(item.options.color, dark);
        const value = Number.isFinite(time) ? this.getPreview(item.logKey, time, cache, unitCache, filter) ?? "—" : "—";
        items.push({ label, color, value, axis });
      }
    };
    addNumeric(this.leftSourceList, this.leftNumericCommandCache, this.leftUnitCache, this.leftFilter, "left");
    addNumeric(this.rightSourceList, this.rightNumericCommandCache, this.rightUnitCache, this.rightFilter, "right");
    for (const item of this.discreteSourceList.getState()) {
      if (!item.visible || item.type === "alerts") continue;
      const label = tileLabel(log.getMetadataString(item.logKey), item.logKey, item.dbcSignal);
      const color = ensureThemeContrast(item.options.color, dark);
      let value = "—";
      if (Number.isFinite(time)) {
        const range = log.getRange(item.logKey, time, time);
        const logType = log.getType(item.logKey);
        const index = range ? range.timestamps.findLastIndex((t) => t <= time) : -1;
        if (index >= 0 && logType !== null) {
          const raw = range!.values[index];
          const profile = log.getChannelProfile(item.logKey);
          value = profile.enumLabels ? formatChannelValue(raw, profile) : getLogValueText(raw, logType);
        }
      }
      items.push({ label, color, value, axis: "discrete" });
    }
    return { timeText, items };
  }

  private getPreview(
    key: string,
    time: number,
    commandCache: { [key: string]: NumericCommandCacheValue },
    unitCache: Units.UnitConfig | null,
    filter: LineGraphFilter
  ): string | null {
    if (!(key in commandCache)) return null;
    const command = commandCache[key];
    const convert = this.rawPreviews.get(command);
    if (convert !== undefined) {
      // Reduced data holds bucket extremes, not the sample at `time`
      const sample = window.log.getNumber(key, time, time);
      if (sample === undefined || sample.timestamps.length === 0) return null;
      const value = clampValue(convert(sample.values[0]), -this.MAX_VALUE, this.MAX_VALUE);
      return previewNumberCommand(
        key,
        time,
        { timestamps: [sample.timestamps[0]], values: [value], hasUnit: command.hasUnit },
        unitCache,
        filter
      );
    }
    const samples = steppedWindows.get(command);
    if (samples) {
      for (let i = samples.chunks.length - 1; i >= 0; i--) {
        const { timestamps, values } = samples.chunks[i];
        if (timestamps[0] <= time) {
          const index = timestamps.findLastIndex((timestamp) => timestamp <= time);
          return previewNumberCommand(
            key,
            time,
            { timestamps: [timestamps[index]], values: [values[index]], hasUnit: command.hasUnit },
            unitCache,
            filter
          );
        }
      }
      return null;
    }
    return previewNumberCommand(key, time, command, unitCache, filter);
  }

  /** Returns the auto target type for an axis, based on a manual override or field selection. */
  private getAxisUnitAutoTarget(
    source: SourceListState,
    options: Units.UIUnitOptions,
    ignorePreset = false
  ): { status: "success"; unit: string } | { status: "none" } | { status: "inconsistent" } | { status: "manual" } {
    // Exit if using manual conversion
    if (!ignorePreset && options.preset !== null) {
      return { status: "manual" };
    }

    // Exit if no visible fields
    let sourceVisible = source.filter((item) => item.visible && window.log.getField(item.logKey) !== null);
    if (sourceVisible.length === 0) {
      return { status: "none" };
    }

    // Use specified value if valid
    if (options.autoTarget !== null && options.autoTarget in Units.GROUP_BY_UNIT) {
      let autoTargetGroup = Units.GROUP_BY_UNIT[options.autoTarget];
      if (
        sourceVisible.every((item) => {
          let itemUnit = window.log.getUnit(item.logKey);
          return (
            itemUnit !== null && itemUnit in Units.GROUP_BY_UNIT && Units.GROUP_BY_UNIT[itemUnit] === autoTargetGroup
          );
        })
      ) {
        return { status: "success", unit: options.autoTarget };
      }
    }

    // Check for first valid unit
    let firstUnit: string | null = null;
    let firstUnitGroup: string | null = null;
    let unitsConsistent = true;
    for (let i = 0; i < sourceVisible.length; i++) {
      let unit = window.log.getUnit(sourceVisible[i].logKey);
      if (unit !== null && unit in Units.GROUP_BY_UNIT) {
        if (firstUnit === null) {
          firstUnit = unit;
          firstUnitGroup = Units.GROUP_BY_UNIT[unit];
        } else if (Units.GROUP_BY_UNIT[unit] !== firstUnitGroup) {
          unitsConsistent = false;
          break;
        }
      } else {
        unitsConsistent = false;
        break;
      }
    }

    // Return result
    if (firstUnit === null) {
      return { status: "none" };
    } else if (!unitsConsistent) {
      return { status: "inconsistent" };
    } else {
      // Prefer the channel profile's display unit (e.g. °C over raw K) so the axis matches the legend
      return {
        status: "success",
        unit: axisDisplayUnit(firstUnit, window.log.getChannelProfile(sourceVisible[0].logKey))
      };
    }
  }

  getCommand(liveTime?: number): LineGraphRendererCommand {
    const log = window.log;
    const logRange = log.getTimestampRange();
    const timeRange: [number, number] =
      liveTime === undefined
        ? this.lapMode === "time"
          ? window.selection.getTimelineRange()
          : logRange
        : [Math.max(logRange[0], liveTime - 30), liveTime];
    const timeSpan = timeRange[1] - timeRange[0];
    const selectionMode = liveTime === undefined ? window.selection.getMode() : SelectionMode.Locked;
    const selectedTime = liveTime === undefined ? window.selection.getSelectedTime() : liveTime;
    const hoveredTime = liveTime === undefined ? window.selection.getHoveredTime() : null;
    const grabZoomRange = liveTime === undefined ? window.selection.getGrabZoomRange() : null;
    const leftSources = this.leftSourceList.getState();
    const rightSources = this.rightSourceList.getState();
    const discreteSources = this.discreteSourceList.getState();
    const akitTimestampField = AKIT_TIMESTAMP_KEYS.find((key) => log.getField(key) !== null);
    const dark = isDarkMode();
    const mobile = isMobileLayout();
    const edge = Math.max(timeRange[1], logRange[1]);
    const gapsByKey = new Map<string, ReturnType<TraceGapCache["update"]>>();
    const numericSources = [...leftSources, ...rightSources];
    const getGaps = () =>
      numericSources.map(({ logKey, type }) => {
        const field = log.getField(logKey);
        if (type === "points" || field === null) return undefined;
        let stats = this.periodStats.get(field);
        if (!stats) this.periodStats.set(field, (stats = new TraceGapCache()));
        const freshness = window.liveStatus?.getFieldFreshness(logKey);
        const gaps = stats.update(
          log,
          logKey,
          edge,
          freshness === "stale" || freshness === "offline",
          window.liveStatus?.getTraceCoverage?.(logKey) ?? null
        );
        gapsByKey.set(logKey, gaps);
        return gaps;
      });
    const loadingFields = window.getLoadingFields();
    const visibleNumericSources = numericSources.filter((source) => source.visible);
    const stillLoading = visibleNumericSources.some(({ logKey }) => loadingFields.has(logKey));
    // A recorded viewport does not need a redraw when a live batch only appends outside it.
    const recordedViewport =
      this.lapMode === "time" &&
      !this.showRobotMode &&
      akitTimestampField === undefined &&
      this.leftFilter === LineGraphFilter.None &&
      this.rightFilter === LineGraphFilter.None &&
      selectionMode !== SelectionMode.Locked &&
      timeRange[1] < logRange[1] - 2 &&
      visibleNumericSources.some(({ logKey }) => window.liveStatus?.getTraceCoverage?.(logKey) != null);
    const gapState = recordedViewport ? null : getGaps();
    // Lap overlays and robot mode also depend on their own timeline inputs.
    let cacheKey: string | undefined;
    if (this.lapMode === "time" && !this.showRobotMode) {
      const keys = [
        ...leftSources.map(({ logKey }) => logKey),
        ...rightSources.map(({ logKey }) => logKey),
        ...discreteSources.flatMap(({ logKey, type, visible }) =>
          !visible
            ? []
            : type === "alerts"
            ? ["errors", "warnings", "infos"].map((level) => logKey + "/" + level)
            : [logKey]
        ),
        ...(akitTimestampField === undefined ? [] : [akitTimestampField])
      ];
      const revisions = keys.map((key) => {
        const field = log.getField(key);
        if (!field) return null;
        let id = this.fieldIds.get(field);
        if (id === undefined) this.fieldIds.set(field, (id = ++this.nextFieldId));
        const last = field.getTimestamp(field.getTimestampCount() - 1) ?? -Infinity;
        if (!recordedViewport || last <= timeRange[1]) {
          return [id, field.getDataVersion(), field.getDiscardVersion()];
        }
        const coverage = window.liveStatus?.getTraceCoverage?.(key);
        const visibleCoverage = coverage
          ?.filter(({ start, end }) => start <= timeRange[1] && end >= timeRange[0])
          .map(({ start, end, resolution }) => [
            Math.max(start, timeRange[0]),
            Math.min(end, timeRange[1]),
            resolution
          ]);
        return [id, log.getHistoryVersion(key), field.getDiscardVersion(), visibleCoverage];
      });
      cacheKey = JSON.stringify([
        timeRange,
        log.getTimestampDisplayOffset(),
        dark,
        colorSchemeKey(),
        mobile,
        log.getMetadataVersion(),
        revisions,
        gapState,
        leftSources,
        rightSources,
        discreteSources,
        this.leftFilter,
        this.rightFilter,
        this.leftUnitConversion,
        this.rightUnitConversion,
        this.leftLockedRange,
        this.rightLockedRange,
        stillLoading
      ]);
      const cached = this.lastGraph;
      if (cached?.log === log && cached.key === cacheKey) {
        const command = cached.command;
        if (
          command.selectionMode === selectionMode &&
          command.selectedTime === selectedTime &&
          command.hoveredTime === hoveredTime &&
          command.grabZoomRange?.[0] === grabZoomRange?.[0] &&
          command.grabZoomRange?.[1] === grabZoomRange?.[1]
        )
          return command;
        return (cached.command = { ...command, selectionMode, selectedTime, hoveredTime, grabZoomRange });
      }
    }
    if (recordedViewport) getGaps();

    const leftDataRange: [number, number] = [Infinity, -Infinity];
    const rightDataRange: [number, number] = [Infinity, -Infinity];
    const leftFieldsCommand: LineGraphRendererCommand_NumericField[] = [];
    const rightFieldsCommand: LineGraphRendererCommand_NumericField[] = [];
    let discreteFieldsCommand: LineGraphRendererCommand_DiscreteField[] = [];

    // Add numeric fields
    this.leftNumericCommandCache = {};
    this.rightNumericCommandCache = {};
    this.leftUnitCache = null;
    this.rightUnitCache = null;
    const akitTimestamps =
      akitTimestampField === undefined
        ? undefined
        : window.log.getNumber(akitTimestampField, -Infinity, Infinity)?.timestamps;
    let addNumeric = (
      source: SourceListState,
      dataRange: [number, number],
      command: LineGraphRendererCommand_NumericField[],
      unitConversion: Units.UIUnitOptions,
      setUnits: (unit: string | null) => void,
      filter: LineGraphFilter,
      commandCache: { [key: string]: NumericCommandCacheValue }
    ) => {
      // Get unit
      let autoTargetResult = this.getAxisUnitAutoTarget(source, unitConversion);
      if (autoTargetResult.status === "success") {
        setUnits(autoTargetResult.unit);
      } else if (unitConversion.preset?.to) {
        setUnits(unitConversion.preset.to);
      }

      // Process fields
      source.forEach((fieldItem) => {
        // A wide view of a long field (a live graph spanning the session) draws from a reduced copy, so
        // each frame costs the same however long the session runs
        let decimated: LogValueSetNumber | null = null;
        if (filter === LineGraphFilter.None && akitTimestamps === undefined && fieldItem.type !== "points") {
          let series = this.decimated.get(fieldItem.logKey);
          if (series === undefined) this.decimated.set(fieldItem.logKey, (series = new DecimatedSeries()));
          decimated = series.get(window.log, fieldItem.logKey, timeRange[0], timeRange[1]);
        }
        const field = log.getField(fieldItem.logKey);
        if (field?.getType() !== LoggableType.Number) return;
        const gaps = fieldItem.type === "points" ? undefined : gapsByKey.get(fieldItem.logKey);
        let convertValue = (value: number) => value;

        // Convert units
        let hasUnit = false;
        const sourceUnit = autoTargetResult.status === "success" ? log.getUnit(fieldItem.logKey) : null;
        if (autoTargetResult.status === "success") {
          if (
            sourceUnit !== null &&
            sourceUnit in Units.GROUP_BY_UNIT &&
            autoTargetResult.unit in Units.GROUP_BY_UNIT &&
            Units.GROUP_BY_UNIT[sourceUnit] === Units.GROUP_BY_UNIT[autoTargetResult.unit]
          ) {
            convertValue = (value) => Units.convert(value, sourceUnit, autoTargetResult.unit);
            hasUnit = true;
          }
        } else if (unitConversion.preset !== undefined) {
          convertValue = (value) =>
            Units.convertWithPreset(
              value,
              unitConversion.preset === null ? Units.NoopUnitConversion : unitConversion.preset
            );
          hasUnit = true;
        }

        // Reuse the converted overlap when a live viewport slides or grows. The raw timestamps
        // stay separate because clipping below can change the two boundary samples.
        const identity = !hasUnit || (convertValue(0) === 0 && convertValue(1) === 1 && convertValue(-7.5) === -7.5);

        const reusable = filter === LineGraphFilter.None && akitTimestamps === undefined && decimated === null;
        const config = JSON.stringify([autoTargetResult, unitConversion, sourceUnit]);
        const history = reusable ? log.getHistoryVersion(fieldItem.logKey) : -1;
        const discard = field.getDiscardVersion();

        const max = this.MAX_VALUE;
        const convertSample = (value: number) => {
          value = identity ? value : convertValue(value);
          return value < -max ? -max : value > max ? max : value;
        };
        const fieldStyle = {
          color: ensureThemeContrast(fieldItem.options.color, dark),
          type: fieldItem.type as LineGraphRendererCommand_NumericField["type"],
          size: (fieldItem.options.size ?? "normal") as LineGraphRendererCommand_NumericField["size"],
          hasUnit
        };
        if (
          fieldStyle.type === "stepped" &&
          this.lapMode === "time" &&
          reusable &&
          !gaps?.some(({ t0, t1 }) => t0 < timeRange[1] && t1 > timeRange[0]) &&
          timeSpan > 0 &&
          timeSpan <= 600 &&
          Number.isSafeInteger(Math.floor(timeRange[1]))
        ) {
          let series = this.steppedSeries.get(field);
          if (series === undefined) this.steppedSeries.set(field, (series = new SteppedSeries()));
          const samples = series.get(field, history, config, timeRange, convertSample);
          let times: number[] | undefined;
          let values: number[] | undefined;
          const item: NumericCommandCacheValue = {
            ...fieldStyle,
            gaps: gaps && [],
            get timestamps() {
              return (times ??= samples.chunks.flatMap((chunk) => chunk.timestamps));
            },
            get values() {
              return (values ??= samples.chunks.flatMap((chunk) => chunk.values));
            }
          };
          steppedWindows.set(item, samples);
          commandCache[fieldItem.logKey] = item;
          if (fieldItem.visible) {
            dataRange[0] = Math.min(dataRange[0], samples.min);
            dataRange[1] = Math.max(dataRange[1], samples.max);
            command.push(item);
          }
          return;
        }
        let data =
          decimated ??
          window.log.getNumber(
            fieldItem.logKey,
            filter === LineGraphFilter.Integrate ? -Infinity : timeRange[0],
            timeRange[1],
            undefined,
            filter === LineGraphFilter.Differentiate ? -1 : 0
          );
        if (data === undefined) return;

        // Add AdvantageKit samples
        if (akitTimestamps !== undefined) {
          // Only if its needed for rendering intermediate points, or for a filter.
          if (fieldItem.type !== "stepped" || filter !== LineGraphFilter.None) {
            let newData: LogValueSetNumber = { timestamps: [], values: [] };
            let sourceIndex = 0;
            let akitIndex = akitTimestamps.findIndex((akitTime) => akitTime >= data!.timestamps[0]);
            while (
              akitIndex < akitTimestamps.length &&
              akitTimestamps[akitIndex] <= data!.timestamps[data!.timestamps.length - 1]
            ) {
              while (
                sourceIndex < data!.timestamps.length - 1 &&
                akitTimestamps[akitIndex] >= data!.timestamps[sourceIndex + 1]
              ) {
                sourceIndex++;
              }
              newData.timestamps.push(akitTimestamps[akitIndex]);
              newData.values.push(data!.values[sourceIndex]);
              akitIndex++;
            }
            data = newData;
          }
        }

        // A gap endpoint can be an arrival the compressed series lacks. Filters need it as a sample so
        // the filtered trace and the gap agree there (an integral must stop growing at the gap start).
        if (filter !== LineGraphFilter.None && gaps !== undefined && data.timestamps.length > 0) {
          const first = data.timestamps[0];
          const last = Math.max(timeRange[1], data.timestamps[data.timestamps.length - 1]);
          for (const gap of gaps) {
            if (gap.anchorStart && gap.t0 >= first && gap.t0 <= last) insertSample(data, gap.t0, gap.v0);
            if (gap.anchorEnd && gap.t1 >= first && gap.t1 <= last) insertSample(data, gap.t1, gap.v1);
          }
        }

        // Apply filter
        switch (filter) {
          case LineGraphFilter.Differentiate:
            {
              let newValues: number[] = [];
              for (let i = 1; i < data.values.length; i++) {
                let prevIndex = Math.max(0, i - 1);
                let nextIndex = Math.min(data.values.length - 1, i + 1);
                newValues.push(
                  (data.values[nextIndex] - data.values[prevIndex]) /
                    (data.timestamps[nextIndex] - data.timestamps[prevIndex])
                );
              }
              data.values = newValues;
              data.timestamps.splice(0, 1); // Extra sample included in initial range
            }
            break;
          case LineGraphFilter.Integrate:
            {
              let newValues: number[] = [];
              let startIndex: number | undefined = undefined;
              let integral = 0;
              for (let i = 0; i < data.values.length; i++) {
                let prevIndex = Math.max(0, i - 1);
                if (data.timestamps[i] > timeRange[0] && startIndex === undefined) {
                  startIndex = Math.max(0, i - 1);
                }

                // Trapezoidal integration
                integral +=
                  (data.timestamps[i] - data.timestamps[prevIndex]) * (data.values[i] + data.values[prevIndex]) * 0.5;
                newValues.push(integral);
              }
              data.values = newValues.slice(startIndex);
              data.timestamps = data.timestamps.slice(startIndex);
            }
            break;
        }

        const previous = reusable ? this.convertedSamples.get(field) : undefined;
        const timestamps = data.timestamps;
        let offset = -1;
        if (previous?.config === config && previous.history === history && previous.discard === discard) {
          offset = previous.start === timeRange[0] ? 0 : previous.timestamps.indexOf(timestamps[0]);
        }
        const overlap = offset < 0 ? 0 : Math.min(timestamps.length, previous!.timestamps.length - offset);
        let values = overlap > 0 ? previous!.values.slice(offset, offset + overlap) : [];
        for (let i = overlap; i < timestamps.length; i++) values.push(convertSample(data.values[i]));
        if (reusable) {
          this.convertedSamples.set(field, { config, history, discard, start: timeRange[0], timestamps, values });
          data = { timestamps: timestamps.slice(), values: values.slice() };
        } else {
          data.values = values;
        }

        // Filtered gap endpoints come from the filtered, converted series (before the edges are trimmed)
        const filteredGaps =
          filter === LineGraphFilter.None || gaps === undefined
            ? undefined
            : gaps.map((gap) => ({
                ...gap,
                v0: valueAtTime(data!, gap.t0),
                v1: Number.isFinite(gap.t1) ? valueAtTime(data!, gap.t1) : gap.v1
              }));

        // Trim early point
        if (data.timestamps.length > 0 && data.timestamps[0] < timeRange[0]) {
          if (gaps?.some(({ t0, t1 }) => t0 < timeRange[0] && timeRange[0] < t1)) {
            data.timestamps.shift();
            data.values.shift();
          } else
            switch (fieldItem.type) {
              case "stepped":
                // Keep, adjust timestamp
                data.timestamps[0] = timeRange[0];
                break;
              case "smooth":
                // Interpolate to displayed value
                if (data.timestamps.length >= 2) {
                  data.values[0] = scaleValueClamped(
                    timeRange[0],
                    [data.timestamps[0], data.timestamps[1]],
                    [data.values[0], data.values[1]]
                  );
                }
                data.timestamps[0] = timeRange[0];
                break;
              case "points":
                // Remove, no effect on displayed range
                data.timestamps.shift();
                data.values.shift();
                break;
            }
        }

        // Trim late point
        if (data.timestamps.length > 0 && data.timestamps[data.timestamps.length - 1] > timeRange[1]) {
          if (
            data.timestamps.at(-2) === timeRange[1] ||
            gaps?.some(({ t0, t1 }) => t0 < timeRange[1] && timeRange[1] < t1)
          ) {
            data.timestamps.pop();
            data.values.pop();
          } else
            switch (fieldItem.type) {
              case "stepped":
              case "points":
                // Remove, no effect on displayed range
                data.timestamps.pop();
                data.values.pop();
                break;
              case "smooth":
                // Interpolate to displayed value
                if (data.timestamps.length >= 2) {
                  data.values[data.values.length - 1] = scaleValueClamped(
                    timeRange[1],
                    [data.timestamps[data.timestamps.length - 2], data.timestamps[data.timestamps.length - 1]],
                    [data.values[data.values.length - 2], data.values[data.values.length - 1]]
                  );
                  data.timestamps[data.timestamps.length - 1] = timeRange[1];
                } else {
                  data.timestamps.pop();
                  data.values.pop();
                }
                break;
            }
        } else if (
          !gaps?.some((gap) => gap.t1 === Infinity) &&
          fieldItem.type === "smooth" &&
          data.timestamps.length >= 1 &&
          data.timestamps[data.timestamps.length - 1] < timeRange[1]
        ) {
          // Assume constant until end of range
          data.timestamps.push(timeRange[1]);
          data.values.push(data.values[data.values.length - 1]);
        }

        // Update data range
        if (fieldItem.visible) {
          data.values.forEach((value) => {
            if (value < dataRange[0]) dataRange[0] = value;
            if (value > dataRange[1]) dataRange[1] = value;
          });
        }

        // Add field command
        let itemCommand: NumericCommandCacheValue = {
          gaps:
            filteredGaps !== undefined
              ? clipGaps(filteredGaps, timeRange[0], timeRange[1], (t) => t + timeRange[0])
              : gaps &&
                clipGaps(gaps, timeRange[0], timeRange[1], (t) => t + timeRange[0]).map((gap) => ({
                  ...gap,
                  v0: clampValue(convertValue(gap.v0), -this.MAX_VALUE, this.MAX_VALUE),
                  v1: clampValue(convertValue(gap.v1), -this.MAX_VALUE, this.MAX_VALUE)
                })),
          timestamps: data.timestamps,
          values: data.values,
          ...fieldStyle
        };
        if (fieldItem.visible) command.push(itemCommand);
        commandCache[fieldItem.logKey] = itemCommand;
        if (decimated !== null) this.rawPreviews.set(itemCommand, convertValue);
      });
    };
    addNumeric(
      this.leftSourceList.getState(),
      leftDataRange,
      leftFieldsCommand,
      this.leftUnitConversion,
      (unit: string | null) => (this.leftUnitCache = unit === null ? null : Units.ALL_UNITS[unit]),
      this.leftFilter,
      this.leftNumericCommandCache
    );
    addNumeric(
      this.rightSourceList.getState(),
      rightDataRange,
      rightFieldsCommand,
      this.rightUnitConversion,
      (unit: string | null) => (this.rightUnitCache = unit === null ? null : Units.ALL_UNITS[unit]),
      this.rightFilter,
      this.rightNumericCommandCache
    );

    // Add discrete fields
    if (this.showRobotMode) {
      let ranges = getRobotStateRanges(window.log);

      // Filter out ranges outside the time range
      let relevantRanges = ranges.filter(
        (range) => range.start <= timeRange[1] && (range.end === undefined || range.end > timeRange[0])
      );

      if (relevantRanges.length > 0) {
        let timestamps: number[] = [];
        let values: string[] = [];

        relevantRanges.forEach((range) => {
          let start = Math.max(range.start, timeRange[0]);
          let value = range.mode.charAt(0).toUpperCase() + range.mode.slice(1);
          if (timestamps.length > 0 && start <= timestamps[timestamps.length - 1]) {
            // Same timestamp, later range wins
            values[values.length - 1] = value;
          } else {
            timestamps.push(start);
            values.push(value);
          }
        });

        // Add final point to cap the range if needed
        let lastEnd = relevantRanges[relevantRanges.length - 1].end;
        if (lastEnd !== undefined && lastEnd <= timeRange[1]) {
          timestamps.push(lastEnd);
          values.push(""); // Terminate visual block
        }

        let light = !isDarkMode();
        let colorMap: { [key: string]: string } = {
          Disabled: light ? "#dddddd" : "#444444",
          Teleop: light ? "#5a83ff" : "#3957dd",
          Auto: light ? "#efab28" : "#c38615",
          Utility: light ? "#888888" : "#777777"
        };

        discreteFieldsCommand.push({
          timestamps: timestamps,
          values: values,
          color: colorMap["Disabled"], // fallback color
          colorMap: colorMap,
          type: "stripes",
          toggleReference: false
        });
      }
    }

    this.discreteSourceList.getState().forEach((fieldItem) => {
      if (!fieldItem.visible || fieldItem.type === "alerts") return;

      let data = window.log.getRange(fieldItem.logKey, timeRange[0], timeRange[1]);
      if (data === undefined) return;

      // Get toggle reference
      let toggleReference = window.log.getTimestamps([fieldItem.logKey]).indexOf(data.timestamps[0]) % 2 === 0;
      toggleReference = toggleReference !== window.log.getStripingReference(fieldItem.logKey);
      if (typeof data.values[0] === "boolean") toggleReference = !data.values[0];

      // Adjust early point
      if (data.timestamps.length > 0 && data.timestamps[0] < timeRange[0]) {
        data.timestamps[0] = timeRange[0];
      }

      // Trim late point
      if (data.timestamps.length > 0 && data.timestamps[data.timestamps.length - 1] > timeRange[1]) {
        data.timestamps.pop();
        data.values.pop();
      }

      // Convert to text
      let logType = window.log.getType(fieldItem.logKey);
      if (logType === null) return;
      const profile = window.log.getChannelProfile(fieldItem.logKey);
      data.values = data.values.map((value) =>
        profile.enumLabels ? formatChannelValue(value, profile) : getLogValueText(value, logType!)
      );

      // Add field command
      discreteFieldsCommand.push({
        timestamps: data.timestamps,
        values: data.values,
        color: ensureThemeContrast(fieldItem.options.color, dark),
        type: fieldItem.type as "stripes" | "graph",
        toggleReference: toggleReference
      });
    });

    // Process alerts
    let alerts: LineGraphRendererCommand_AlertSet = [];
    (["error", "warning", "info"] as const).forEach((alertType) => {
      this.discreteSourceList.getState().forEach((fieldItem) => {
        if (!fieldItem.visible || fieldItem.type !== "alerts") return;

        let valueSet = window.log.getStringArray(fieldItem.logKey + "/" + alertType + "s", -Infinity, Infinity);
        if (valueSet === undefined) return;

        let allAlerts: LineGraphRendererCommand_Alert[] = [];
        for (let i = 0; i < valueSet.values.length; i++) {
          // Add new alerts
          new Set(valueSet.values[i]).forEach((alertText) => {
            let currentCount = valueSet!.values[i].filter((x) => x === alertText).length;
            let activeCount = allAlerts.filter((x) => x.text === alertText && !isFinite(x.range[1])).length;
            if (currentCount > activeCount) {
              for (let count = 0; count < currentCount - activeCount; count++) {
                allAlerts.push({
                  type: alertType,
                  text: alertText,
                  range: [valueSet!.timestamps[i], Infinity]
                });
              }
            }
          });

          // Clear inactive alerts
          new Set(allAlerts.map((x) => x.text)).forEach((alertText) => {
            let currentCount = valueSet!.values[i].filter((x) => x === alertText).length;
            let activeCount = allAlerts.filter((x) => x.text === alertText && !isFinite(x.range[1])).length;
            if (activeCount > currentCount) {
              for (let count = 0; count < activeCount - currentCount; count++) {
                allAlerts.find((alert) => alert.text === alertText && !isFinite(alert.range[1]))!.range[1] =
                  valueSet!.timestamps[i];
              }
            }
          });
        }

        // Clear all remaining active alerts
        allAlerts.forEach((alert) => {
          if (alert.range[1] === Infinity) {
            alert.range[1] = timeRange[1];
          }
        });

        // Add alerts to main set
        allAlerts.forEach((alert) => {
          let row = -1;
          do {
            row++;
            while (alerts.length <= row) {
              alerts.push([]);
            }
          } while (!alerts[row].every((other) => other.range[1] <= alert.range[0] || other.range[0] >= alert.range[1]));
          alerts[row].push(alert);
        });
      });
    });

    // Remove offscreen alerts
    alerts = alerts.map((row) =>
      row.filter(
        (alert) =>
          !(alert.range[0] > timeRange[1] && alert.range[1] > timeRange[1]) &&
          !(alert.range[0] < timeRange[0] && alert.range[1] < timeRange[0])
      )
    );
    alerts = alerts.filter((row) => row.length > 0);

    // Get numeric ranges
    let calcRange = (dataRange: [number, number], lockedRange: [number, number] | null): [number, number] => {
      let range: [number, number];
      if (lockedRange === null) {
        let margin = (dataRange[1] - dataRange[0]) * this.RANGE_MARGIN;
        range = [dataRange[0] - margin, dataRange[1] + margin];
      } else {
        range = lockedRange;
      }
      if (!isFinite(range[0])) range[0] = -1;
      if (!isFinite(range[1])) range[1] = 1;
      return this.limitAxisRange(range);
    };
    let leftRange = calcRange(leftDataRange, this.leftLockedRange);
    let rightRange = calcRange(rightDataRange, this.rightLockedRange);
    let showLeftAxis = this.leftLockedRange !== null || leftFieldsCommand.length > 0;
    let showRightAxis = this.rightLockedRange !== null || rightFieldsCommand.length > 0;
    if (!showLeftAxis && !showRightAxis) {
      showLeftAxis = true;
    }

    // Return command
    leftFieldsCommand.reverse();
    rightFieldsCommand.reverse();
    const result: LineGraphRendererCommand = {
      leftTitle: this.axisTitle(this.leftSourceList, this.leftUnitCache, this.leftFilter),
      rightTitle: this.axisTitle(this.rightSourceList, this.rightUnitCache, this.rightFilter),
      timeRange: timeRange,
      displayOffset: window.log.getTimestampDisplayOffset(),
      selectionMode,
      selectedTime,
      hoveredTime,
      grabZoomRange,
      dataRevision: graphSession + ":" + ++graphDataRevision,

      leftRange: leftRange,
      rightRange: rightRange,
      showLeftAxis: showLeftAxis,
      showRightAxis: showRightAxis,
      leftUnits: this.leftUnitCache,
      rightUnits: this.rightUnitCache,
      leftFilter: this.leftFilter,
      rightFilter: this.rightFilter,
      priorityAxis:
        (this.leftLockedRange === null && this.rightLockedRange !== null) ||
        (leftFieldsCommand.length === 0 && rightFieldsCommand.length > 0)
          ? "right"
          : "left",
      leftFields: leftFieldsCommand,
      rightFields: rightFieldsCommand,
      discreteFields: discreteFieldsCommand,
      alerts: alerts
    };
    if (visibleNumericSources.length && !stillLoading && !result.discreteFields.length) {
      const hasNumericSamples = [...result.leftFields, ...result.rightFields].some((field) => {
        const samples = steppedWindows.get(field);
        return samples ? Number.isFinite(samples.min) : field.values.some(Number.isFinite);
      });
      if (!hasNumericSamples) result.message = "The selected fields have no numeric samples in this log.";
    }
    if (this.lapMode !== "time") {
      lapService.update();
      const reference = lapService.result.laps.find((l) => l.index === lapService.reference);
      const laps = lapService.result.laps.filter(
        (l) => l.valid && (lapService.overlays.includes(l.index) || l.index === lapService.reference)
      );
      if (!laps.length)
        result.message =
          "No laps found from the lap counter, beacon or GPS. Add manual splits under Lap setup in the Laps tab, or set the X axis to Session time.";
      const distance = this.lapMode === "distance";
      if (laps.length && distance && !laps.some((l) => l.grid.length && l.distance > 0))
        result.message =
          "Lap distance needs valid GPS or a speed with known units. Check Lap setup in the Laps tab, or set the X axis to Lap time or Session time.";
      // One hue per lap. Values stay as the raw samples; only the x position is mapped onto the lap.
      const convert = (fields: LineGraphRendererCommand_NumericField[]) =>
        fields.flatMap((field) =>
          laps.map((lap, i) => ({
            ...field,
            color: LAP_COLORS[i % LAP_COLORS.length],
            ...lapSamples(field.timestamps, field.values, lap, distance),
            gaps:
              field.gaps &&
              clipGaps(field.gaps, lap.start, lap.end, (t) =>
                distance
                  ? interpolate(
                      lap.grid.map((p) => p.time),
                      lap.grid.map((p) => p.distance),
                      t
                    )
                  : t
              )
          }))
        );
      result.leftFields = convert(result.leftFields);
      result.rightFields = convert(result.rightFields);
      {
        // The right axis is locked to ΔT, which is drawn in its own strip under the overlay
        result.rightFields = [];
        result.showRightAxis = false;
        result.rightTitle = "";
        result.rightUnits = null;
        if (reference) {
          const stripFields = laps
            .filter((lap) => lap.index !== reference.index)
            .map((lap) => ({
              timestamps: lap.grid.map((p) => (distance ? p.distance : p.time)),
              values: lap.grid.map((p) => lapService.delta(lap.index, p.distance)),
              color: LAP_COLORS[laps.indexOf(lap) % LAP_COLORS.length],
              type: "smooth" as const,
              size: "normal" as const
            }));
          const vs = stripFields.flatMap((f) => f.values).filter(Number.isFinite);
          const low = vs.reduce((a, b) => Math.min(a, b), 0),
            high = vs.reduce((a, b) => Math.max(a, b), 0);
          const pad = Math.max(0.05, (high - low) * 0.08);
          result.deltaStrip = {
            fields: stripFields,
            range: [low - pad, high + pad],
            title: `ΔT vs Lap ${reference.index} [s], + = slower`,
            referenceLabel: `Lap ${reference.index} (ref)`
          };
        }
      }
      const end = Math.max(1, ...laps.map((l) => (distance ? l.distance : l.end - l.start)));
      result.lapMode = this.lapMode;
      result.timeRange = [0, end];
      result.displayOffset = 0;
      result.xUnit = distance ? "m" : "s";
      const split = (lap: (typeof laps)[number]) =>
        reference && lap.index !== reference.index
          ? sectorDeltaText(lap.sectors, reference.sectors)
          : lap.sectors.map((t, j) => `S${j + 1} ${Number.isFinite(t) ? t.toFixed(2) + " s" : "—"}`).join(" · ");
      result.lapLabels = laps.map((lap, i) => ({
        text: `Lap ${lap.index}${lap.index === lapService.reference ? " (ref)" : ""}  ${(lap.end - lap.start).toFixed(
          2
        )} s  ${split(lap)}`,
        color: LAP_COLORS[i % LAP_COLORS.length]
      }));
      const sectorRef = reference ?? laps[0];
      if (sectorRef) {
        let cumulative = 0;
        result.sectorMarks = sectorRef.sectors.slice(0, -1).map((t, j) => {
          cumulative += t;
          return {
            x: distance
              ? interpolate(
                  sectorRef.grid.map((p) => p.time),
                  sectorRef.grid.map((p) => p.distance),
                  cumulative
                )
              : cumulative,
            label: `S${j + 2}`
          };
        });
      }
      const blocks = distance && reference ? sectorBlocks(reference) : [];
      if (reference && blocks.length) result.sectorBar = { lap: reference.index, blocks };
      const cursorLap =
        lapService.result.laps.find(
          (l) => result.selectedTime !== null && result.selectedTime >= l.start && result.selectedTime <= l.end
        ) ?? reference;
      const transform = (t: number | null) =>
        t === null || !cursorLap
          ? null
          : distance
          ? interpolate(
              cursorLap.grid.map((p) => p.time),
              cursorLap.grid.map((p) => p.distance),
              t - cursorLap.start
            )
          : t - cursorLap.start;
      result.selectedTime = transform(result.selectedTime);
      result.hoveredTime = transform(result.hoveredTime);
      // Each lap's own value (and ΔT) at the cursor, so overlaid laps are not collapsed into one number
      const cursorX = result.hoveredTime ?? result.selectedTime;
      if (cursorX !== null) {
        const perLap = laps.map(() => [] as string[]);
        const lapFields = result.leftFields;
        lapFields.forEach((field, k) => {
          const lapIndex = k % laps.length;
          const v = heldValueAt(field.timestamps, field.values, cursorX);
          if (Number.isFinite(v)) perLap[lapIndex].push(Number(v.toPrecision(4)).toString());
        });
        result.lapValues = perLap.map((v) => v.join(" / "));
        if (result.deltaStrip) {
          result.deltaStrip.readout = result.deltaStrip.fields.map((f) => ({
            text: formatSignedSeconds(interpolate(f.timestamps, f.values, cursorX)),
            color: f.color
          }));
        }
      }
      result.grabZoomRange = null;
      const seekLap = lapService.result.laps.find((l) => l.index === lapService.selected) ?? reference;
      if (seekLap)
        result.lapTimeline = {
          x: seekLap.grid.map((p) => (distance ? p.distance : p.time)),
          time: seekLap.grid.map((p) => seekLap.start + p.time)
        };
      result.discreteFields = [];
      result.alerts = [];
    }
    if (cacheKey !== undefined) this.lastGraph = { log, key: cacheKey, command: result };
    return result;
  }

  /** Adjusts the range to fit the extreme limits. */
  private limitAxisRange(range: [number, number]): [number, number] {
    let adjustedRange = [range[0], range[1]] as [number, number];
    if (adjustedRange[0] > this.MAX_VALUE) {
      adjustedRange[0] = this.MAX_VALUE;
    }
    if (adjustedRange[1] > this.MAX_VALUE) {
      adjustedRange[1] = this.MAX_VALUE;
    }
    if (adjustedRange[0] < -this.MAX_VALUE) {
      adjustedRange[0] = -this.MAX_VALUE;
    }
    if (adjustedRange[1] < -this.MAX_VALUE) {
      adjustedRange[1] = -this.MAX_VALUE;
    }
    if (adjustedRange[0] === adjustedRange[1]) {
      if (Math.abs(adjustedRange[0]) >= this.MAX_VALUE) {
        if (adjustedRange[0] > 0) {
          adjustedRange[0] *= 0.8;
        } else {
          adjustedRange[1] *= 0.8;
        }
      } else {
        adjustedRange[0]--;
        adjustedRange[1]++;
      }
    }
    if (adjustedRange[1] - adjustedRange[0] > this.MAX_AXIS_RANGE) {
      if (adjustedRange[0] + this.MAX_AXIS_RANGE < this.MAX_VALUE) {
        adjustedRange[1] = adjustedRange[0] + this.MAX_AXIS_RANGE;
      } else {
        adjustedRange[0] = adjustedRange[1] - this.MAX_AXIS_RANGE;
      }
    }
    if (adjustedRange[1] - adjustedRange[0] < this.MIN_AXIS_RANGE) {
      adjustedRange[1] = adjustedRange[0] + this.MIN_AXIS_RANGE;
    }
    return adjustedRange;
  }
}
