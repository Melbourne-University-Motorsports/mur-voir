// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { TabState } from "../shared/HubState";
import TabType from "../shared/TabType";
import CarDynamicsRenderer from "../shared/renderers/CarDynamicsRenderer";
import CellsRenderer from "../shared/renderers/CellsRenderer";
import ConsoleRenderer from "../shared/renderers/ConsoleRenderer";
import DocumentationRenderer from "../shared/renderers/DocumentationRenderer";
import DriverInputsRenderer from "../shared/renderers/DriverInputsRenderer";
import Field2dRenderer from "../shared/renderers/Field2dRenderer";
import LapRenderer from "../shared/renderers/LapRenderer";
import LineGraphRenderer from "../shared/renderers/LineGraphRenderer";
import MetadataRenderer from "../shared/renderers/MetadataRenderer";
import PointsRenderer from "../shared/renderers/PointsRenderer";
import StatisticsRenderer from "../shared/renderers/StatisticsRenderer";
import TabRenderer from "../shared/renderers/TabRenderer";
import TableRenderer from "../shared/renderers/TableRenderer";
import TracksideRenderer from "../shared/renderers/TracksideRenderer";
import VideoRenderer from "../shared/renderers/VideoRenderer";
import CarDynamicsController from "./controllers/CarDynamicsController";
import CellsController from "./controllers/CellsController";
import ConsoleController from "./controllers/ConsoleController";
import DriverInputsController from "./controllers/DriverInputsController";
import Field2dController from "./controllers/Field2dController";
import LapController from "./controllers/LapController";
import LineGraphController from "./controllers/LineGraphController";
import MetadataController from "./controllers/MetadataController";
import PointsController from "./controllers/PointsController";
import StatisticsController from "./controllers/StatisticsController";
import TabController, { NoopController } from "./controllers/TabController";
import TableController from "./controllers/TableController";
import TracksideController from "./controllers/TracksideController";
import VideoController from "./controllers/VideoController";

export interface HubTab {
  controller: TabController;
  renderer: TabRenderer;
}

export interface HubTabEntry {
  /** Builds the tab from copies of its controls and renderer templates. */
  create(controls: HTMLElement, root: HTMLElement, invalidateVisibleFields: () => void): HubTab;
  /** Whether a saved layout's controls height predates the current controls and is replaced by the default. */
  ignoreSavedControlsHeight?(saved: TabState): boolean;
}

/** Layouts from before the lap tabs had source lists saved a height of 0. */
const oldLapControls = (saved: TabState) =>
  saved.controlsHeight === 0 && !(saved.controller as { sourceLists?: boolean } | null)?.sourceLists;

/** How the hub builds each tab type. `TabType.ts` describes the types; `SatelliteTabs.ts` builds satellite renderers. */
export const HUB_TABS: Record<TabType, HubTabEntry> = {
  [TabType.Documentation]: {
    create: (_, root) => ({ controller: new NoopController(), renderer: new DocumentationRenderer(root) })
  },
  [TabType.LineGraph]: {
    create: (controls, root, invalidateVisibleFields) => ({
      controller: new LineGraphController(controls, invalidateVisibleFields),
      renderer: new LineGraphRenderer(root, true)
    })
  },
  [TabType.Field2d]: {
    create: (controls, root) => ({ controller: new Field2dController(controls), renderer: new Field2dRenderer(root) })
  },
  [TabType.Table]: {
    create: (_, root) => ({ controller: new TableController(root), renderer: new TableRenderer(root, true) })
  },
  [TabType.Console]: {
    create: (_, root) => ({ controller: new ConsoleController(root), renderer: new ConsoleRenderer(root, true) })
  },
  [TabType.Statistics]: {
    create: (controls, root) => ({
      controller: new StatisticsController(controls),
      renderer: new StatisticsRenderer(root)
    })
  },
  [TabType.Video]: {
    create: (controls, root) => ({ controller: new VideoController(controls), renderer: new VideoRenderer(root) })
  },
  [TabType.Points]: {
    create: (controls, root) => ({ controller: new PointsController(controls), renderer: new PointsRenderer(root) })
  },
  [TabType.Metadata]: {
    create: (_, root) => ({ controller: new MetadataController(), renderer: new MetadataRenderer(root) })
  },
  [TabType.TrackMap]: {
    create: (controls, root) => ({
      controller: new LapController(root, true, controls),
      renderer: new LapRenderer(root)
    }),
    ignoreSavedControlsHeight: oldLapControls
  },
  [TabType.Laps]: {
    create: (controls, root) => ({
      controller: new LapController(root, false, controls),
      renderer: new LapRenderer(root)
    }),
    ignoreSavedControlsHeight: oldLapControls
  },
  [TabType.Trackside]: {
    create: (controls, root) => {
      const controller = new TracksideController(controls);
      const renderer = new TracksideRenderer(root, (from, to) => controller.reorderTiles(from, to));
      return { controller, renderer };
    }
  },
  [TabType.DriverInputs]: {
    create: (controls, root) => ({
      controller: new DriverInputsController(controls),
      renderer: new DriverInputsRenderer(root)
    })
  },
  [TabType.CarDynamics]: {
    create: (controls, root) => ({
      controller: new CarDynamicsController(controls),
      renderer: new CarDynamicsRenderer(root)
    })
  },
  [TabType.Cells]: {
    create: (controls, root) => ({ controller: new CellsController(controls), renderer: new CellsRenderer(root) })
  }
};
