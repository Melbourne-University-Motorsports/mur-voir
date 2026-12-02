// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.
import { extractMergePrefix, removeMergePrefix } from "../../shared/log/LogKeyUtils";
import { MetadataRendererCommand } from "../../shared/renderers/MetadataRenderer";
import { createUUID } from "../../shared/util";
import TabController from "./TabController";

/** The table written by the CAN importers and by WPILib's data log metadata. */
const METADATA_KEY = "/Metadata";

export default class MetadataController implements TabController {
  UUID = createUUID();

  private command: MetadataRendererCommand = {};

  constructor() {
    this.refresh();
  }

  getActiveFields(): string[] {
    return [METADATA_KEY];
  }

  refresh(): void {
    this.command = {};
    window.log.getFieldKeys().forEach((key) => {
      let unmergedKey = removeMergePrefix(key);
      let mergePrefix = extractMergePrefix(key);
      if (unmergedKey.startsWith(METADATA_KEY)) {
        let cleanKey = mergePrefix + unmergedKey.slice(METADATA_KEY.length);
        if (!(cleanKey in this.command)) this.command[cleanKey] = null;
        let logData = window.log.getString(key, Infinity, Infinity);
        if (logData) this.command[cleanKey] = logData.values[0];
      }
    });
  }

  showTimeline(): boolean {
    return false;
  }

  getCommand(): MetadataRendererCommand {
    return this.command;
  }

  saveState(): unknown {
    return null;
  }

  restoreState(state: unknown): void {}
}
