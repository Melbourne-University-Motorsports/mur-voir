// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import TabType from "./TabType";
import { applyTracksidePatch, diffTrackside, TracksidePatch } from "./Trackside";
import CarDynamicsRenderer from "./renderers/CarDynamicsRenderer";
import CellsRenderer from "./renderers/CellsRenderer";
import ConsoleRenderer from "./renderers/ConsoleRenderer";
import DocumentationRenderer from "./renderers/DocumentationRenderer";
import DriverInputsRenderer from "./renderers/DriverInputsRenderer";
import Field2dRenderer from "./renderers/Field2dRenderer";
import LapRenderer from "./renderers/LapRenderer";
import LineGraphRenderer from "./renderers/LineGraphRenderer";
import MetadataRenderer from "./renderers/MetadataRenderer";
import PointsRenderer from "./renderers/PointsRenderer";
import StatisticsRenderer from "./renderers/StatisticsRenderer";
import TabRenderer from "./renderers/TabRenderer";
import TableRenderer from "./renderers/TableRenderer";
import TracksideRenderer, { TracksideRendererCommand } from "./renderers/TracksideRenderer";
import VideoRenderer from "./renderers/VideoRenderer";

/**
 * How a tab's commands reach satellite windows when sending them whole is too much. Without an encoding, the
 * hub compares commands as JSON and sends each changed one whole. With one, the hub compares commands by
 * identity and sends a patch against the satellite's last command when `diff` returns one.
 */
export interface SatelliteEncoding<Command = any, Patch = any> {
  /** A patch from the last sent command to the next one, or null to send the next one whole. */
  diff(previous: Command, next: Command): Patch | null;
  /** Whether a patch changes nothing, so it is not sent. */
  isEmpty(patch: Patch): boolean;
  /** Runs in the satellite: the command the patch turns the last one into. */
  apply(previous: Command, patch: Patch): Command;
}

/** Trackside sends only the tiles that changed while the tile count stays the same. */
const TRACKSIDE_ENCODING: SatelliteEncoding<TracksideRendererCommand, TracksidePatch> = {
  diff: (previous, next) => (previous.tiles.length === next.tiles.length ? diffTrackside(previous, next) : null),
  isEmpty: (patch) => !patch.tiles.length && patch.graph === undefined && patch.message === undefined,
  apply: applyTracksidePatch
};

export interface SatelliteTab {
  /** Draws the tab in a satellite window, without a controller. */
  createRenderer(root: HTMLElement): TabRenderer;
  encoding?: SatelliteEncoding;
}

/** Satellite renderers and command encodings for every tab type. The hub reads the encodings too. */
export const SATELLITE_TABS: Record<TabType, SatelliteTab> = {
  [TabType.Documentation]: { createRenderer: (root) => new DocumentationRenderer(root) },
  [TabType.LineGraph]: { createRenderer: (root) => new LineGraphRenderer(root, false) },
  [TabType.Field2d]: { createRenderer: (root) => new Field2dRenderer(root) },
  [TabType.Table]: { createRenderer: (root) => new TableRenderer(root, false) },
  [TabType.Console]: { createRenderer: (root) => new ConsoleRenderer(root, false) },
  [TabType.Statistics]: { createRenderer: (root) => new StatisticsRenderer(root) },
  [TabType.Video]: { createRenderer: (root) => new VideoRenderer(root) },
  [TabType.Points]: { createRenderer: (root) => new PointsRenderer(root) },
  [TabType.Metadata]: { createRenderer: (root) => new MetadataRenderer(root) },
  [TabType.TrackMap]: { createRenderer: (root) => new LapRenderer(root, false) },
  [TabType.Laps]: { createRenderer: (root) => new LapRenderer(root, false) },
  [TabType.Trackside]: { createRenderer: (root) => new TracksideRenderer(root), encoding: TRACKSIDE_ENCODING },
  [TabType.DriverInputs]: { createRenderer: (root) => new DriverInputsRenderer(root) },
  [TabType.CarDynamics]: { createRenderer: (root) => new CarDynamicsRenderer(root) },
  [TabType.Cells]: { createRenderer: (root) => new CellsRenderer(root) }
};
