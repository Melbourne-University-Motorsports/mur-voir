// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { GraphColors } from "../../shared/Colors";
import { ChannelSettings, limitsInUnit } from "../../shared/LayoutState";
import LogField from "../../shared/log/LogField";
import { TracksideRendererCommand } from "../../shared/renderers/TracksideRenderer";
import { SourceListItemState, SourceListState } from "../../shared/SourceListConfig";
import {
  dbcDefinition,
  isTracksideLive,
  limitUnit,
  sameTracksideTile,
  tileLabel,
  tileState,
  TracksideTile
} from "../../shared/Trackside";
import { createUUID } from "../../shared/util";
import { isTextFrame, liveClock } from "../FrameScheduler";
import LayoutStore from "../LayoutStore";
import SourceList from "../SourceList";
import type { TracksideAlertSource } from "../TracksideAlerts";
import LineGraphController from "./LineGraphController";
import TabController from "./TabController";
import TracksideController_Config from "./TracksideController_Config";

/** Seconds of history the opted-in Trackside graph shows, ending at the live edge. */
const TRACKSIDE_GRAPH_SECONDS = 30;

/** Moves a visible tile to an insertion boundary while retaining hidden list entries. */
export function reorderTiles(sources: SourceListState, from: number, to: number): SourceListState {
  const visible = sources.flatMap((source, index) => (source.visible ? [index] : []));
  const result = sources.slice();
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    from >= visible.length ||
    to < 0 ||
    to > visible.length ||
    to === from ||
    to === from + 1
  )
    return result;
  const start = visible[from];
  const end = visible[to] ?? sources.length;
  const [source] = result.splice(start, 1);
  result.splice(end > start ? end - 1 : end, 0, source);
  return result;
}

/** Map opted-in tiles to the stock graph's numeric and discrete sources. */
export function tracksideGraphSources(sources: SourceListState) {
  const selected = sources.filter((source) => source.options.showInGraph === "true");
  const fields = selected.map((source, index) => ({
    ...source,
    visible: true,
    type: source.logType === "Number" ? "stepped" : "stripes",
    options: { color: GraphColors[index % GraphColors.length].key, size: "normal" }
  }));
  return {
    leftSources: fields.filter((source) => source.logType === "Number"),
    discreteSources: fields.filter((source) => source.logType !== "Number")
  };
}

export default class TracksideController implements TabController {
  UUID = createUUID();
  private sourceList: SourceList;
  private graphController: LineGraphController;
  private graphSources = "";
  private hasGraph = false;
  private lastCommand?: TracksideRendererCommand;
  private tiles = new WeakMap<
    SourceListItemState,
    {
      field: LogField | null;
      version: number;
      discard: number;
      time: number;
      logKey: string;
      metadata: string;
      dbcSignal: string | undefined;
      label: string;
      definition: ReturnType<typeof dbcDefinition>;
      profile: ReturnType<typeof window.log.getChannelProfile>;
      limits: ChannelSettings | undefined;
      freshness: string;
      tile: TracksideTile;
    }
  >();

  /** Limits are the layout's, keyed by field, so every tab and the alert strip share them. */
  constructor(
    root: HTMLElement,
    private layout = new LayoutStore()
  ) {
    // Use the stock graph pipeline for units, gaps and axes.
    const graphRoot = document.createElement("div");
    for (const axis of ["left", "right", "discrete"]) {
      const element = document.createElement("div");
      element.className = "line-graph-" + axis;
      graphRoot.append(element);
    }
    this.graphController = new LineGraphController(graphRoot, layout.laps);
    this.sourceList = new SourceList(root.firstElementChild as HTMLElement, TracksideController_Config, []);
    this.sourceList.getCriticalLimits = (key) => {
      const profile = window.log.getChannelProfile(key);
      const limitUnitId = profile.to ?? profile.unit;
      return {
        unit: limitUnit(profile),
        limitUnitId,
        limits: limitsInUnit(layout.getLimits(key), limitUnitId) ?? {}
      };
    };
    // Limits follow a tile when the DBC fallback moves it, e.g. from a cellular path to an MF4 key.
    this.sourceList.onFieldRemapped = (from, to) => layout.moveLimits(from, to);
  }
  dispose() {
    this.sourceList.stop();
    this.graphController.dispose();
  }
  reorderTiles(from: number, to: number) {
    this.sourceList.setState(reorderTiles(this.sourceList.getState(), from, to));
  }
  saveState() {
    return { sources: this.sourceList.getState() };
  }
  restoreState(state: unknown) {
    if (typeof state !== "object" || state === null) return;
    // The layout restores its limits before the tabs, so a re-pointed tile moves them here.
    if ("sources" in state) this.sourceList.setState(state.sources as SourceListState);
  }
  refresh() {
    this.sourceList.refresh();
  }
  private alertConfig: TracksideAlertSource[] = [];

  /** Alert labels and limits follow the tiles, including unavailable or hidden fields. */
  getAlertConfiguration(): TracksideAlertSource[] {
    const sources = this.sourceList.getState();
    if (
      sources.length === this.alertConfig.length &&
      sources.every(({ logKey, dbcSignal }, index) => {
        const entry = this.alertConfig[index];
        const limits = this.layout.getLimits(logKey);
        return (
          entry.key === logKey &&
          entry.dbcSignal === dbcSignal &&
          entry.low === limits?.low &&
          entry.high === limits?.high &&
          entry.lowUnit === limits?.lowUnit &&
          entry.highUnit === limits?.highUnit
        );
      })
    )
      return this.alertConfig;
    return (this.alertConfig = sources.map(({ logKey, dbcSignal }) => ({
      key: logKey,
      dbcSignal,
      ...this.layout.getLimits(logKey)
    })));
  }

  getActiveFields() {
    return this.sourceList.getActiveFields();
  }
  showTimeline() {
    return false;
  }
  followsLiveTime() {
    return this.hasGraph;
  }
  getCommand(): TracksideRendererCommand {
    const liveTime = liveClock.time();
    const time = liveTime ?? window.log.getTimestampRange()[1];
    const summary = window.session.liveStatus?.getLiveStatus();
    const liveEdge = isTracksideLive(summary, liveTime, time);
    const sources = this.sourceList.getState();
    const graphSources = JSON.stringify(sources.filter((source) => source.options.showInGraph === "true"));
    if (graphSources !== this.graphSources) {
      this.graphSources = graphSources;
      const state = tracksideGraphSources(sources);
      this.hasGraph = state.leftSources.length > 0 || state.discreteSources.length > 0;
      this.graphController.restoreState(state);
    }
    const graph = this.hasGraph ? this.graphController.getTrailingCommand(time, TRACKSIDE_GRAPH_SECONDS) : null;
    const message =
      liveEdge && summary.backend === "connected" && !summary.hasFreshData ? "Base connected, no car data" : "";
    const previous = this.lastCommand;
    let tiles = previous?.tiles;
    // Trackside readings are text. Use the shared text cadence while drawing an opted-in graph
    // at the full frame rate. Historical seeks and layout edits still draw on input frames.
    if (!previous || !liveEdge || isTextFrame() || (previous.message && !message)) {
      tiles = sources
        .filter((source) => source.visible)
        .map((source) => this.getTile(source, time, liveEdge ? summary : undefined));
      if (previous && tiles.length === previous.tiles.length && tiles.every((tile, i) => tile === previous.tiles[i])) {
        tiles = previous.tiles;
      }
    }
    if (previous && tiles === previous.tiles && graph === previous.graph && message === previous.message)
      return previous;
    return (this.lastCommand = { tiles: tiles!, graph, message });
  }

  private getTile(
    source: SourceListItemState,
    time: number,
    summary: ReturnType<NonNullable<typeof window.session.liveStatus>["getLiveStatus"]> | undefined
  ) {
    const { logKey, dbcSignal } = source;
    const log = window.log;
    const field = log.getField(logKey);
    const version = field?.getDataVersion() ?? 0;
    const discard = field?.getDiscardVersion() ?? 0;
    const sampleTime = Math.min(time, field?.getTimestamp(field.getTimestampCount() - 1) ?? -Infinity);
    const metadata = log.getMetadataString(logKey);
    const profile = log.getChannelProfile(logKey);
    const limits = this.layout.getLimits(logKey);
    const freshness = summary ? window.session.liveStatus!.getFieldFreshness(logKey) : null;
    const age =
      summary?.backend === "connected" && (freshness === "stale" || freshness === "offline")
        ? window.session.liveStatus!.getFieldAge(logKey)
        : null;
    const freshnessKey = summary ? [summary.backend, summary.hasFreshData, freshness, age?.toFixed(1)].join("|") : "";
    const previous = this.tiles.get(source);
    const sameDescriptor =
      previous?.logKey === logKey && previous.metadata === metadata && previous.dbcSignal === dbcSignal;
    if (
      sameDescriptor &&
      previous.field === field &&
      previous.version === version &&
      previous.discard === discard &&
      previous.time === sampleTime &&
      previous.profile === profile &&
      previous.limits === limits &&
      previous.freshness === freshnessKey
    ) {
      return previous.tile;
    }
    const range = field?.getRange(time, time, this.UUID);
    const value = range && range.timestamps[0] <= time ? range.values[0] : undefined;
    const label = sameDescriptor ? previous.label : tileLabel(metadata, logKey, dbcSignal);
    const definition = sameDescriptor ? previous.definition : dbcDefinition(metadata, logKey);
    let tile = tileState(
      logKey,
      value,
      profile,
      limitsInUnit(limits, profile.to ?? profile.unit),
      definition,
      summary ? { summary, freshness, age } : undefined,
      label
    );
    if (previous && sameTracksideTile(previous.tile, tile)) tile = previous.tile;
    this.tiles.set(source, {
      field,
      version,
      discard,
      time: sampleTime,
      logKey,
      metadata,
      dbcSignal,
      label,
      definition,
      profile,
      limits,
      freshness: freshnessKey,
      tile
    });
    return tile;
  }
}
