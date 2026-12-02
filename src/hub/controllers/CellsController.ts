// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { CELLS_MODES, Cell, CellsCommand, CellsMode, CellsOptions, CellsView, cellsRange } from "../../shared/Cells";
import { SourceListConfig, SourceListState } from "../../shared/SourceListConfig";
import { isTracksideLive } from "../../shared/Trackside";
import { Units } from "../../shared/units";
import { createUUID } from "../../shared/util";
import { liveClock } from "../FrameScheduler";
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

type CellsState = Record<CellsMode, { sources: SourceListState; options: CellsOptions }>;

export default class CellsController implements TabController {
  UUID = createUUID();
  private sources: Record<CellsMode, SourceList>;
  private options: Record<CellsMode, CellsOptions> = {
    voltages: { segmentSize: 18 },
    temperatures: { segmentSize: 18 }
  };
  private syncOptions: (() => void)[] = [];
  private lastCommand?: CellsCommand;

  constructor(root: HTMLElement) {
    this.sources = {
      voltages: new SourceList(root.querySelector(".cells-voltage-sources")!, sourceConfig("Voltages"), []),
      temperatures: new SourceList(root.querySelector(".cells-temperature-sources")!, sourceConfig("Temperatures"), [])
    };
    for (const mode of CELLS_MODES) {
      const section = root.querySelector<HTMLElement>('[data-cells-options="' + mode + '"]')!;
      for (const input of section.querySelectorAll<HTMLInputElement>(".cells-options input")) {
        const key = input.name as "low" | "high" | "segmentSize";
        const sync = () => (input.value = this.options[mode][key]?.toString() ?? "");
        this.syncOptions.push(sync);
        input.onchange = () => {
          const value = input.valueAsNumber;
          if (input.checkValidity()) {
            const options = this.options[mode];
            const next = Number.isFinite(value) ? value : undefined;
            if (
              (key !== "low" || next === undefined || next <= (options.high ?? Infinity)) &&
              (key !== "high" || next === undefined || next >= (options.low ?? -Infinity))
            ) {
              this.options[mode] = { ...options, [key]: next ?? (key === "segmentSize" ? 18 : undefined) };
            }
          }
          sync();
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
  }

  private lists() {
    return [this.sources.voltages, this.sources.temperatures];
  }

  dispose() {
    this.lists().forEach((list) => list.stop());
  }

  saveState(): CellsState {
    return {
      voltages: { sources: this.sources.voltages.getState(), options: this.options.voltages },
      temperatures: { sources: this.sources.temperatures.getState(), options: this.options.temperatures }
    };
  }

  restoreState(state: unknown) {
    if (!state || typeof state !== "object") return;
    const saved = state as Partial<CellsState>;
    for (const mode of CELLS_MODES) {
      const view = saved[mode];
      if (!view) continue;
      this.sources[mode].setState(view.sources);
      const { low, high, segmentSize, lockedRange } = view.options ?? {};
      this.options[mode] = {
        ...(mode === "temperatures" ? { low, high, lockedRange } : {}),
        segmentSize: Math.max(1, Math.floor(segmentSize || 18))
      };
    }
    this.syncOptions.forEach((sync) => sync());
  }

  refresh() {
    this.lists().forEach((list) => list.refresh());
  }

  newAssets() {}

  getActiveFields() {
    return this.lists().flatMap((list) => list.getActiveFields());
  }

  showTimeline() {
    return true;
  }

  getCommand(): CellsCommand {
    const log = window.log;
    const time = window.selection.getRenderTime() ?? log.getTimestampRange()[1];
    const live = window.liveStatus;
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
        return [{ number: index + 1, key, ...sample }];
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
