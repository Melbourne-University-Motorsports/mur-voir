// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { forEachCsvListSample } from "../../hub/csvListSamples";
import { createMDFImporter } from "../../hub/dataSources/mf4/MDFImporter";
import LoggableType from "../../shared/log/LoggableType";

function csvText(value: string): string {
  // Keep spreadsheet apps from evaluating text supplied by the log as a formula.
  if (/^\s*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value)) value = "'" + value;
  return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

/** Exports each decoded signal in full before decoding the next one. */
async function convert(mf4: Blob): Promise<Blob> {
  const importer = createMDFImporter();
  const log = importer.start([new Uint8Array(await mf4.arrayBuffer())]);
  const [start] = log.getTimestampRange();
  if (!Number.isFinite(start)) throw new Error("This run has no valid start timestamp");
  const keys = log
    .getFieldKeys()
    .filter((key) => {
      const type = log.getType(key);
      return (
        (type === LoggableType.Number || type === LoggableType.String) &&
        key !== "Metadata/Import" &&
        !log.isGenerated(key)
      );
    })
    .sort();

  const parts: Blob[] = [];
  let lines = ["\uFEFFElapsed seconds from run start,Signal,Value,Unit\r\n"];
  let hasSamples = false;
  for (const key of keys) {
    importer.decode([key]);
    const data = log.getRange(key, -Infinity, Infinity);
    const signal = csvText(key);
    const unit = csvText(JSON.parse(log.getMetadataString(key) || "{}").unit ?? "");
    if (data !== undefined) {
      forEachCsvListSample(data, (timestamp, value) => {
        if (!Number.isFinite(timestamp)) return;
        const cell = typeof value === "string" ? csvText(value) : Number.isFinite(value) ? String(value) : "";
        lines.push(`${timestamp - start},${signal},${cell},${unit}\r\n`);
        hasSamples = true;
        if (lines.length >= 8192) {
          parts.push(new Blob(lines));
          lines = [];
        }
      });
    }
    log.deleteField(key);
  }
  if (!hasSamples) throw new Error("This run has no decoded telemetry to export");
  return new Blob([...parts, ...lines], { type: "text/csv;charset=utf-8" });
}

self.onmessage = async (event: MessageEvent<Blob>) => {
  try {
    self.postMessage(await convert(event.data));
  } catch (error) {
    self.postMessage(error instanceof Error ? error.message : String(error));
  }
};
