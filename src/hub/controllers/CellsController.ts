// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { CELLS_MODES, Cell, CellsCommand, CellsMode, CellsOptions, CellsView, cellsRange } from "../../shared/Cells";
import { limitsInUnit } from "../../shared/LayoutState";
import { SourceListConfig, SourceListState } from "../../shared/SourceListConfig";
import { isTracksideLive } from "../../shared/Trackside";
import { Units } from "../../shared/units";
import { createUUID } from "../../shared/util";
import { liveClock } from "../FrameScheduler";
import LayoutStore from "../LayoutStore";
import SourceList from "../SourceList";
import TabController from "./TabController";

const sourceConfig = (title: string): SourceListConfig => ({
  title,
  autoAdvance: false,
  allowChildrenFromDrag: true,
  types: [
    {
      key: "number",
      display: title,
      symbol: "numbers",
      showInTypeName: false,
      color: "#000000",
      darkColor: "#ffffff",
      sourceTypes: ["Number"],
      singleField: false,
      showDocs: false,
      options: []
    }
  ]
});

/** Segment sizes and limits belong to the layout, so a tab saves only its sources and locked range. */
type CellsState = Record<CellsMode, { sources: SourceListState; options: Pick<CellsOptions, "lockedRange"> }>;

export default class CellsController implements TabController {
  UUID = createUUID();
  private sources: Record<CellsMode, SourceList>;
  private options: Record<CellsMode, CellsOptions>;
  private syncOptions: (() => void)[] = [];
  private syncedKey = "";
  private syncedLog?: typeof window.log;
  private unsubscribe = () => {};
  private lastCommand?: CellsCommand;

  constructor(
    root: HTMLElement,
    private layout = new LayoutStore()
  ) {
    const segments = layout.getCar().cellSegmentSize;
    this.options = {
      voltages: { segmentSize: segments.voltages },
      temperatures: { segmentSize: segments.temperatures }
    };
    this.sources = {
      voltages: new SourceList(root.querySelector(".cells-voltage-sources")!, sourceConfig("Voltages"), []),
      temperatures: new SourceList(root.querySelector(".cells-temperature-sources")!, sourceConfig("Temperatures"), [])
    };
    for (const mode of CELLS_MODES) {
      this.sources[mode].onFieldRemapped = (from, to) => layout.moveLimits(from, to);
      const section = root.querySelector<HTMLElement>('[data-cells-options="' + mode + '"]')!;
      for (const input of section.querySelectorAll<HTMLInputElement>(".cells-options input")) {
        const key = input.name as "low" | "high" | "segmentSize";
        const sync = (edited = false) => {
          // Another tab can change the layout while this one is open. Typing keeps its text.
          if (!edited && document.activeElement === input) return;
          const value =
            key === "segmentSize" ? this.layout.getCar().cellSegmentSize[mode] : this.sharedLimit(mode, key);
          input.value = value?.toString() ?? "";
        };
        this.syncOptions.push(sync);
        input.onchange = () => {
          const value = input.valueAsNumber;
          const next = Number.isFinite(value) ? value : undefined;
          if (input.checkValidity()) {
            if (key === "segmentSize") {
              if (next !== undefined) this.layout.setCar({ cellSegmentSize: { [mode]: next } });
            } else this.setSharedLimit(mode, key, next);
          }
          sync(true);
        };
      }
    }
    const lock = root.querySelector<HTMLButtonElement>('[data-cells-options="temperatures"] .cells-options button')!;
    const syncLock = () => {
      const range = this.options.temperatures.lockedRange;
      lock.setAttribute("aria-pressed", String(range !== undefined));
      lock.title = range ? `Unlock range (${range[0].toFixed(3)} to ${range[1].toFixed(3)})` : "Lock current range";
      lock.setAttribute("aria-label", lock.title);
      lock.querySelector("img")!.src = range ? "symbols/lock.svg" : "symbols/lockopenright.svg";
    };
    lock.onclick = () => {
      const view = this.lastCommand?.temperatures;
      const options = this.options.temperatures;
      if (options.lockedRange) this.options.temperatures = { ...options, lockedRange: undefined };
      else if (view?.cells.some(({ value }) => value !== undefined)) {
        this.options.temperatures = { ...options, lockedRange: cellsRange(view, "temperatures") };
      }
      syncLock();
    };
    this.syncOptions.push(syncLock);
    this.syncOptions.forEach((sync) => sync());
    this.unsubscribe = layout.subscribe(() => this.syncLayout());
  }

  private keys(mode: CellsMode) {
    return this.sources[mode].getState().map((source) => source.logKey);
  }

  private limitDisplay(mode: CellsMode, key: string) {
    const profile = window.log.getChannelProfile(key);
    const target = mode === "temperatures" ? "celsius" : "volts";
    const unit =
      !profile.from || Units.GROUP_BY_UNIT[profile.from] === Units.GROUP_BY_UNIT[target] ? target : profile.from;
    return { unit, legacyUnit: profile.to ?? (profile.unit || unit) };
  }

  private cellLimits(mode: CellsMode, key: string) {
    const limits = this.layout.getLimits(key);
    if (!limits) return undefined;
    const { unit, legacyUnit } = this.limitDisplay(mode, key);
    return limitsInUnit(limits, unit, legacyUnit);
  }

  /** The limit every cell of a view shares, or undefined if they differ or have none. */
  private sharedLimit(mode: CellsMode, side: "low" | "high") {
    const values = this.keys(mode).map((key) => this.cellLimits(mode, key)?.[side]);
    return values.every((value) => value === values[0]) ? values[0] : undefined;
  }

  /** The low and high boxes set that limit on every cell of the view, keeping each cell's other limit. */
  private setSharedLimit(mode: CellsMode, side: "low" | "high", value: number | undefined) {
    const keys = this.keys(mode);
    const limits = keys.map((key) => ({ ...this.cellLimits(mode, key), [side]: value }));
    if (limits.some(({ low, high }) => low !== undefined && high !== undefined && low > high)) return;
    keys.forEach((key) => this.layout.setLimit(key, side, value, this.limitDisplay(mode, key).unit));
  }

  /** Shows layout edits made elsewhere, and limits for fields just added to the lists. */
  private syncLayout() {
    const key = JSON.stringify([
      this.layout.version,
      window.log.getMetadataVersion(),
      this.keys("voltages"),
      this.keys("temperatures")
    ]);
    if (key === this.syncedKey && window.log === this.syncedLog) return;
    this.syncedLog = window.log;
    this.syncedKey = key;
    const segments = this.layout.getCar().cellSegmentSize;
    for (const mode of CELLS_MODES)
      if (this.options[mode].segmentSize !== segments[mode])
        this.options[mode] = { ...this.options[mode], segmentSize: segments[mode] };
    this.syncOptions.forEach((sync) => sync());
  }

  private lists() {
    return [this.sources.voltages, this.sources.temperatures];
  }

  dispose() {
    this.lists().forEach((list) => list.stop());
    this.unsubscribe();
  }

  saveState(): CellsState {
    const options = (mode: CellsMode) => {
      const range = this.options[mode].lockedRange;
      return range ? { lockedRange: range } : {};
    };
    return {
      voltages: { sources: this.sources.voltages.getState(), options: options("voltages") },
      temperatures: { sources: this.sources.temperatures.getState(), options: options("temperatures") }
    };
  }

  restoreState(state: unknown) {
    if (!state || typeof state !== "object") return;
    const saved = state as Partial<CellsState>;
    for (const mode of CELLS_MODES) {
      const view = saved[mode];
      if (!view) continue;
      this.sources[mode].setState(view.sources);
      const lockedRange = view.options?.lockedRange;
      this.options[mode] = {
        segmentSize: this.options[mode].segmentSize,
        ...(mode === "temperatures" && lockedRange ? { lockedRange } : {})
      };
    }
    this.syncLayout();
  }

  refresh() {
    this.lists().forEach((list) => list.refresh());
    this.syncLayout();
  }

  getActiveFields() {
    return this.lists().flatMap((list) => list.getActiveFields());
  }

  showTimeline() {
    return true;
  }

  getCommand(): CellsCommand {
    this.syncLayout();
    const log = window.log;
    const time = window.selection.getRenderTime() ?? log.getTimestampRange()[1];
    const live = window.session.liveStatus;
    const liveTime = liveClock.time();
    const atLiveEdge = live && isTracksideLive(live.getLiveStatus(), liveTime, time);
    const read = (key: string, temperature: boolean): Omit<Cell, "number" | "key"> => {
      const field = log.getField(key);
      const samples = (field?.getNumberArrivals()?.field ?? field)?.getNumber(time, time, this.UUID);
      const value = samples?.values[0];
      if (!samples || samples.timestamps[0] > time || value === undefined || !Number.isFinite(value)) return {};
      const sampleTime = samples.timestamps[0];
      const freshness = atLiveEdge ? live.getFieldFreshness(key) : null;
      const sampleAge = Math.max(0, time - sampleTime);
      const stale = freshness === null ? sampleAge > 3 : freshness === "stale" || freshness === "offline";
      const unit = log.getChannelProfile(key).from;
      const target = temperature ? "celsius" : "volts";
      const convert = unit && Units.GROUP_BY_UNIT[unit] === Units.GROUP_BY_UNIT[target];
      return {
        value: convert ? Units.convert(value, unit, target) : value,
        staleAge: stale ? Math.round(((atLiveEdge ? live.getFieldAge(key) : null) ?? sampleAge) * 10) / 10 : undefined
      };
    };
    const build = (mode: CellsMode): CellsView => {
      const old = this.lastCommand?.[mode];
      const cells = this.sources[mode].getState().flatMap((source, index) => {
        if (!source.visible) return [];
        const key = source.logKey;
        const sample = read(key, mode === "temperatures");
        const limits = this.cellLimits(mode, key);
        return [{ number: index + 1, key, ...sample, ...limits }];
      });
      const options = this.options[mode];
      if (
        old?.options === options &&
        cells.length === old.cells.length &&
        cells.every((cell, i) => {
          const last = old.cells[i];
          return (
            cell.number === last.number &&
            cell.key === last.key &&
            cell.value === last.value &&
            cell.low === last.low &&
            cell.high === last.high &&
            cell.staleAge === last.staleAge
          );
        })
      )
        return old;
      return { cells, options };
    };
    const voltages = build("voltages");
    const temperatures = build("temperatures");
    if (this.lastCommand?.voltages === voltages && this.lastCommand.temperatures === temperatures)
      return this.lastCommand;
    return (this.lastCommand = { voltages, temperatures });
  }
}
