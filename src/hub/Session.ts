// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// What this window is showing: the live connection and its status, or the archive run it opened, and
// whether its layout may be saved yet. The hub changes it; the sidebar, tabs and title bar read it.

import { LiveLink, liveLink } from "../shared/ConnectionStatus";
import { RunRef } from "../shared/mur/archive";
import { LiveConnection } from "./dataSources/LiveConnection";
import { LiveDataSource, LiveDataSourceStatus } from "./dataSources/LiveDataSource";
import { LiveStatusProvider } from "./dataSources/LiveStatus";

/** The live source whose server also keeps the run archive. */
export const ARCHIVE_SOURCE_ID = "mur";

export default class Session {
  /** The live connection, from connecting until it stops or a log replaces it. */
  connection: LiveConnection | null = null;
  /** The live source once its connection is active. */
  source: LiveDataSource | null = null;
  /** The connection has reached Active since it started. */
  active = false;
  /** The connection has delivered a log. */
  received = false;
  /**
   * Set from connecting until a log replaces the session or the user cancels it, so a lost or failed
   * connection still shows.
   */
  open = false;
  /** When the current attempt began or the link was lost, or null while connected. */
  lostAt: number | null = null;
  autoStartComplete = false;
  /** Lite holds the live auto-start while a ?run= link opens, so live data can't replace the run. */
  autoStartHeld = false;
  address = "";
  status: LiveDataSourceStatus = LiveDataSourceStatus.Stopped;
  /** Backend and per-field freshness while the live source is active. */
  liveStatus: LiveStatusProvider | null = null;
  /** The archive run open in this window (File > Download runs…), or null for anything else. */
  openRun: RunRef | null = null;
  /** The address of the last MUR live connection in this window, whichever way it was started. */
  archiveAddress: string | null = null;
  /** Lite draws frames while it loads assets and before it restores the saved layout, so it starts held. */
  canSave: boolean;
  private lastSaved = "";

  constructor(
    private hooks: {
      canSave: boolean;
      /** Fields that open logs are still loading. */
      loadingFields: () => Set<string>;
      /** Saves the layout soon. */
      requestSave: () => void;
    }
  ) {
    this.canSave = hooks.canSave;
  }

  /** Starts a connection attempt to `address` on the live source `sourceId`. */
  startAttempt(connection: LiveConnection, sourceId: string, address: string) {
    this.connection = connection;
    this.open = true;
    this.address = address;
    if (sourceId === ARCHIVE_SOURCE_ID) this.archiveAddress = address;
    this.status = LiveDataSourceStatus.Connecting;
    this.liveStatus = null;
  }

  /** Live data is streaming: the source is active and its status Active. */
  isStreaming(): boolean {
    return this.active && this.status === LiveDataSourceStatus.Active;
  }

  /** The state of the live link for the title bar and alerts, or null with no live session. */
  getLiveLink(): LiveLink {
    if (!this.open) return null;
    const backend = this.liveStatus?.getLiveStatus().backend;
    const connected =
      this.connection !== null &&
      this.status === LiveDataSourceStatus.Active &&
      (backend === undefined || backend === "connected");
    return liveLink(connected, this.connection !== null, performance.now() - (this.lostAt ?? performance.now()));
  }

  /** Live telemetry is arriving: an active source and, where the source reports it, fresh data. */
  receivingLive(): boolean {
    if (this.connection === null || !this.isStreaming()) return false;
    const status = this.liveStatus?.getLiveStatus();
    return status === undefined || (status.backend === "connected" && status.hasFreshData);
  }

  getLoadingFields(): Set<string> {
    return this.hooks.loadingFields();
  }

  /** Asks for a layout save soon, for changes that come from data rather than input (a re-pointed field). */
  requestSave() {
    this.hooks.requestSave();
  }

  /** True if this serialized layout should be sent: saving is allowed and it changed since the last save. */
  takeSave(serialized: string): boolean {
    if (!this.canSave || serialized === this.lastSaved) return false;
    this.lastSaved = serialized;
    return true;
  }
}
