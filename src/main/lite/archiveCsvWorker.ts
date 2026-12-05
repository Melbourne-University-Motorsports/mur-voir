// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { forEachCsvListSample, heldCsvSample } from "../../hub/csvListSamples";
import { createMDFImporter } from "../../hub/dataSources/mf4/MDFImporter";
import LoggableType from "../../shared/log/LoggableType";
import {
  CsvSignal,
  CsvTableOptions,
  CsvTableSetup,
  csvTableRowCount,
  csvTableRowLimit
} from "../../shared/mur/archiveCsv";

function csvText(value: string): string {
  // Keep spreadsheet apps from evaluating text supplied by the log as a formula.
  if (/^\s*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value)) value = "'" + value;
  return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

function csvValue(value: unknown): string {
  if (typeof value === "string") return csvText(value);
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

function csvBlob(header: string, rows: Iterable<string>, signalCount: number): Blob {
  const parts: Blob[] = [];
  const batchSize = Math.max(1, Math.floor(8192 / (signalCount + 1)));
  let lines = ["\uFEFF" + header + "\r\n"];
  let hasSamples = false;
  for (const row of rows) {
    lines.push(row + "\r\n");
    hasSamples = true;
    if (lines.length >= batchSize) {
      parts.push(new Blob(lines));
      lines = [];
    }
  }
  if (!hasSamples) throw new Error("This run has no decoded telemetry to export");
  return new Blob([...parts, ...lines], { type: "text/csv;charset=utf-8" });
}

async function convert(mf4: Blob, table: boolean): Promise<Blob> {
  const importer = createMDFImporter();
  const log = importer.start([new Uint8Array(await mf4.arrayBuffer())]);
  const range = log.getTimestampRange();
  const [start, end] = range;
  if (!Number.isFinite(start)) throw new Error("This run has no valid start timestamp");
  const signals: CsvSignal[] = log
    .getFieldKeys()
    .filter((key) => {
      const type = log.getType(key);
      return (
        (type === LoggableType.Number || type === LoggableType.String) &&
        key !== "Metadata/Import" &&
        !log.isGenerated(key)
      );
    })
    .sort()
    .map((key) => ({ key, unit: JSON.parse(log.getMetadataString(key) || "{}").unit ?? "" }));
  const timeHeader = "Elapsed seconds from run start";
  if (table) {
    if (signals.length === 0) throw new Error("This run has no decoded signals to select");
    const duration = end - start;
    if (!Number.isFinite(duration) || duration < 0) throw new Error("This run has an invalid duration");
    const options = await new Promise<CsvTableOptions>((resolve) => {
      self.onmessage = ({ data }: MessageEvent<CsvTableOptions>) => resolve(data);
      self.postMessage({ signals, range } satisfies CsvTableSetup);
    });
    const selected = new Set(options.keys);
    const columns = signals.filter(({ key }) => selected.has(key));
    if (columns.length === 0) throw new Error("Select at least one signal");
    const { intervalMs } = options;
    const rows = intervalMs === null ? 0 : csvTableRowCount(range, intervalMs, columns.length);
    const rowLimit = csvTableRowLimit(columns.length);
    const changeTimes = intervalMs === null ? new Set<number>() : null;
    const readers = columns.map(({ key }) => {
      importer.decode([key]);
      const data = log.getRange(key, -Infinity, Infinity)!;
      log.deleteField(key);
      if (changeTimes !== null) {
        for (const timestamp of data.timestamps) {
          if (!Number.isFinite(timestamp)) continue;
          changeTimes.add(timestamp);
          if (changeTimes.size > rowLimit) {
            throw new Error("Select fewer signals or enable fixed interval sampling to reduce the table size");
          }
        }
      }
      return heldCsvSample(data);
    });
    const header = columns.map(({ key, unit }) => csvText(unit ? `${key} (${unit})` : key));
    function* tableRows() {
      if (intervalMs === null) {
        for (const timestamp of [...changeTimes!].sort((a, b) => a - b)) {
          yield [timestamp - start, ...readers.map((read) => csvValue(read(timestamp)))].join(",");
        }
      } else {
        for (let index = 0; index < rows; index++) {
          const time = (index * intervalMs) / 1000;
          yield [time, ...readers.map((read) => csvValue(read(start + time)))].join(",");
        }
      }
    }
    return csvBlob([timeHeader, ...header].join(","), tableRows(), columns.length);
  }

  const parts: Blob[] = [];
  let lines = ["\uFEFFElapsed seconds from run start,Signal,Value,Unit\r\n"];
  let hasSamples = false;
  for (const { key, unit: rawUnit } of signals) {
    importer.decode([key]);
    const data = log.getRange(key, -Infinity, Infinity);
    const signal = csvText(key);
    const unit = csvText(rawUnit);
    if (data !== undefined) {
      forEachCsvListSample(data, (timestamp, value) => {
        if (!Number.isFinite(timestamp)) return;
        const cell = csvValue(value);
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

self.onmessage = async ({ data }: MessageEvent<{ mf4: Blob; table: boolean }>) => {
  try {
    self.postMessage(await convert(data.mf4, data.table));
  } catch (error) {
    self.postMessage(error instanceof Error ? error.message : String(error));
  }
};
