// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import LoggableType from "./LoggableType";
import { isChildLog } from "./LogKeyUtils";
import { logValuesEqual } from "./LogUtil";
import {
  LogValueSetAny,
  LogValueSetBoolean,
  LogValueSetBooleanArray,
  LogValueSetNumber,
  LogValueSetNumberArray,
  LogValueSetRaw,
  LogValueSetString,
  LogValueSetStringArray
} from "./LogValueSets";

export type RangeEndpoints = { excludeStart?: boolean; excludeEnd?: boolean };

/** A full log field that contains data. */
export default class LogField {
  private type: LoggableType;
  private data: LogValueSetAny = { timestamps: [], values: [] };
  private dataStart = 0;
  private retainedTimestamps: number[] | null = null;
  private discardTimestamp = -Infinity;
  private retainSamples = false;
  private numberArrivals?: { field: LogField; historyVersion: number };
  public structuredType: string | null = null;
  public wpilibType: string | null = null; // Original type from WPILOG & NT4
  public metadataString = "";
  public typeWarning = false; // Flag that there was an attempt to write a conflicting type

  // Toggles when first value is removed, useful for creating striping effects that persist as data is updated
  private stripingReference = false;

  private lazyStrings = new Map<() => string, string>();

  // Indexes are relative to the retained window, independent of physical compaction.
  private getRangeCache: { [id: string]: number } = {};

  constructor(type: LoggableType) {
    this.type = type;
  }

  /** Returns the constant field type. */
  getType(): LoggableType {
    return this.type;
  }

  /** Returns the value of the striping reference. */
  getStripingReference(): boolean {
    return this.stripingReference;
  }

  /** Returns the full set of ordered timestamps. */
  getTimestamps(): number[] {
    return this.dataStart === 0
      ? this.data.timestamps
      : (this.retainedTimestamps ??= this.data.timestamps.slice(this.dataStart));
  }

  /** Access retained timestamps without materializing the retained window in frame loops. */
  getTimestamp(index: number): number | undefined {
    return index < 0 ? undefined : this.data.timestamps[this.dataStart + index];
  }

  getTimestampCount(): number {
    return this.data.timestamps.length - this.dataStart;
  }

  private dataVersion = 0;
  private discardVersion = 0;

  /** Changes when a stored value or timestamp changes. Retention has a separate revision. */
  getDataVersion(): number {
    return this.dataVersion;
  }
  private firstSampleTimestamp: number | undefined;

  getDiscardVersion(): number {
    return this.discardVersion;
  }

  /** Original time of the held sample, before retention moved it forward. */
  getFirstSampleTimestamp(): number | undefined {
    return this.firstSampleTimestamp ?? this.getTimestamp(0);
  }

  /** Clears all data before the provided timestamp. */
  clearBeforeTime(clearTimestamp: number) {
    this.discardNumberArrivals(clearTimestamp);
    if (this.dataStart === this.data.timestamps.length || this.data.timestamps[this.dataStart] >= clearTimestamp)
      return;
    const timestamps = this.data.timestamps;
    const start = this.dataStart;
    while (this.dataStart + 1 < timestamps.length && timestamps[this.dataStart + 1] < clearTimestamp) {
      this.data.values[this.dataStart++] = undefined;
    }
    const removed = this.dataStart - start;
    if (removed > 0 || this.firstSampleTimestamp === undefined) {
      this.firstSampleTimestamp = timestamps[this.dataStart];
    }
    if (removed % 2) this.stripingReference = !this.stripingReference;
    timestamps[this.dataStart] = clearTimestamp;
    this.retainedTimestamps = null;
    if (removed > 0) {
      this.lazyStrings.clear();
      if (this.dataStart * 2 >= timestamps.length) this.compactDiscarded();
    }
    this.discardVersion++;
  }

  /**
   * Replaces the samples with timestamps in [start, end] by the samples of `source` in that range, in one pass
   * over the retained tail. A null source clears the range. Neighbouring values keep their sample-and-hold
   * meaning: the value before `start` is unchanged, and a first new sample equal to it is coalesced away.
   * Returns whether anything changed. Number arrivals are replaced over the same range.
   */
  replaceRange(source: LogField | null, start: number, end: number, endpoints: RangeEndpoints): boolean {
    if (source === this || (source !== null && source.type !== this.type)) return false;
    let changed = this.replaceOwnRange(source, start, end, endpoints);
    const sourceArrivals = source?.numberArrivals?.field ?? null;
    if (this.numberArrivals || sourceArrivals) {
      if (!this.numberArrivals && sourceArrivals) {
        const field = new LogField(LoggableType.Number);
        field.retainAllSamples();
        this.numberArrivals = { field, historyVersion: 0 };
      }
      if (this.numberArrivals!.field.replaceOwnRange(sourceArrivals, start, end, endpoints)) {
        this.numberArrivals!.historyVersion++;
        changed = true;
      }
    }
    return changed;
  }

  private replaceOwnRange(source: LogField | null, start: number, end: number, endpoints: RangeEndpoints): boolean {
    const { excludeStart, excludeEnd } = endpoints;
    if (!(end >= start) || (end === start && (excludeStart || excludeEnd))) return false;
    this.compactDiscarded();
    const timestamps = this.data.timestamps;
    const values = this.data.values;
    const absolute = (field: LogField, boundary: number, inclusive: boolean) => {
      const index = field.findTimestampIndex(boundary, inclusive);
      return index === -1 ? field.data.timestamps.length : index;
    };
    const lo = absolute(this, start, !excludeStart);
    const hi = absolute(this, end, !!excludeEnd);
    let newStart = 0;
    let newEnd = 0;
    if (source !== null) {
      newStart = absolute(source, start, !excludeStart);
      newEnd = absolute(source, end, !!excludeEnd);
      // Bounded histories refuse samples older than their discard time, like putData.
      while (newStart < newEnd && source.data.timestamps[newStart] < this.discardTimestamp) newStart++;
      const childLog = this.retainSamples || isChildLog(this.wpilibType, this.structuredType);
      if (
        !childLog &&
        newStart < newEnd &&
        lo > 0 &&
        logValuesEqual(this.type, source.data.values[newStart], values[lo - 1])
      ) {
        newStart++;
      }
    }
    const removed = hi - lo;
    let added = newEnd - newStart;
    if (removed === 0 && added === 0) return false;

    // A repeated reading may survive in the arrivals after its compressed value was replaced.
    const arrivals = this.numberArrivals?.field;
    const rightTime = arrivals?.data.timestamps[absolute(arrivals, end, !!excludeEnd)];
    const oldRightValue = rightTime === undefined ? undefined : this.getNumberAt(rightTime);
    const newRightValue = added > 0 ? source!.data.values[newEnd - 1] : values[lo - 1];
    const restoreRight =
      rightTime !== undefined &&
      (timestamps[hi] === undefined || rightTime < timestamps[hi]) &&
      oldRightValue !== undefined &&
      !logValuesEqual(this.type, oldRightValue, newRightValue);
    if (restoreRight) added++;

    if (removed === added) {
      for (let i = newStart; i < newEnd; i++) {
        timestamps[lo + i - newStart] = source!.data.timestamps[i];
        values[lo + i - newStart] = source!.data.values[i];
      }
      if (restoreRight) {
        timestamps[lo + added - 1] = rightTime;
        values[lo + added - 1] = oldRightValue;
      }
    } else {
      const tailTimestamps = timestamps.slice(hi);
      const tailValues = values.slice(hi);
      timestamps.length = lo;
      values.length = lo;
      for (let i = newStart; i < newEnd; i++) {
        timestamps.push(source!.data.timestamps[i]);
        values.push(source!.data.values[i]);
      }
      if (restoreRight) {
        timestamps.push(rightTime);
        values.push(oldRightValue);
      }
      for (let i = 0; i < tailTimestamps.length; i++) {
        timestamps.push(tailTimestamps[i]);
        values.push(tailValues[i]);
      }
    }
    this.retainedTimestamps = null;
    this.getRangeCache = {};
    this.lazyStrings.clear();
    this.dataVersion++;
    if (lo === 0) {
      this.firstSampleTimestamp = undefined;
      this.discardVersion++;
      if ((added - removed) % 2) this.stripingReference = !this.stripingReference;
    }
    return true;
  }

  /** Bounded message histories preserve receipt times, including identical payloads. */
  retainAllSamples() {
    this.retainSamples = true;
  }

  /** Removes expired samples without moving their timestamps or extending sample-and-hold. */
  discardBeforeTime(timestamp: number): boolean {
    this.discardNumberArrivals(timestamp);
    this.discardTimestamp = Math.max(this.discardTimestamp, timestamp);
    const start = this.dataStart;
    while (this.dataStart < this.data.timestamps.length && this.data.timestamps[this.dataStart] < timestamp) {
      this.data.values[this.dataStart++] = undefined;
    }
    const count = this.dataStart - start;
    if (count === 0) return false;
    this.discardVersion++;
    this.firstSampleTimestamp = undefined;
    this.retainedTimestamps = null;
    this.lazyStrings.clear();
    if (count % 2) this.stripingReference = !this.stripingReference;
    // Compact only when the removed prefix pays for copying the retained suffix.
    if (this.dataStart * 2 >= this.data.timestamps.length) this.compactDiscarded();
    return true;
  }

  private compactDiscarded() {
    if (this.dataStart === 0) return;
    this.data.timestamps.splice(0, this.dataStart);
    this.data.values.splice(0, this.dataStart);
    this.dataStart = 0;
    this.retainedTimestamps = null;
  }

  /** Finds the first timestamp above the boundary (or equal, for an inclusive search). */
  private findTimestampIndex(timestamp: number, inclusive: boolean, from = 0): number {
    let first = Math.trunc(from);
    if (first < 0) first = Math.max(this.data.timestamps.length + first, 0);
    let low = Math.max(first, this.dataStart);
    let high = this.data.timestamps.length;
    while (low < high) {
      let middle = low + Math.floor((high - low) / 2);
      let value = this.data.timestamps[middle];
      if (inclusive ? value >= timestamp : value > timestamp) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    // Return an index relative to the search start, like slice(from).findIndex().
    return low === this.data.timestamps.length ? -1 : low - first;
  }

  /** Returns the values in the specified timestamp range.
   *
   * If a UUID is provided, requests for single timestamps will cache
   * the timestamp index to make searches of chronological data faster.
   */
  getRange(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetAny {
    if (this.dataStart === this.data.timestamps.length) return { timestamps: [], values: [] };
    // Preserve legacy slice semantics for unusual offsets and NaN cache lookups.
    if (
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      (startOffset !== undefined && (!Number.isInteger(startOffset) || startOffset < 0))
    )
      this.compactDiscarded();
    let timestamps: number[];
    let values: any[];

    let cacheIndex: number | null = null;
    if (start === end && uuid !== undefined && uuid in this.getRangeCache) {
      cacheIndex = this.getRangeCache[uuid] + this.dataStart;
    }

    let startValueIndex = -1;
    if (
      cacheIndex !== null &&
      (this.dataStart === 0 || cacheIndex >= this.dataStart) &&
      cacheIndex < this.data.timestamps.length &&
      !(this.data.timestamps[cacheIndex] > start)
    ) {
      // Search from previous location
      let rawIndex = this.findTimestampIndex(start, false, cacheIndex);
      if (rawIndex !== -1) startValueIndex = rawIndex + cacheIndex;
    }
    if (startValueIndex === -1) {
      // Search from start
      startValueIndex = this.findTimestampIndex(start, false);
    }
    if (startValueIndex === -1) {
      startValueIndex = this.data.timestamps.length - 1;
    } else if (this.dataStart === 0 ? startValueIndex !== 0 : startValueIndex > this.dataStart) {
      startValueIndex -= 1;
    }
    if (startOffset !== undefined && startOffset >= this.dataStart - startValueIndex) {
      startValueIndex += startOffset;
    }

    let endValueIndex = -1;
    if (
      cacheIndex !== null &&
      (this.dataStart === 0 || cacheIndex >= this.dataStart) &&
      cacheIndex < this.data.timestamps.length &&
      !(this.data.timestamps[cacheIndex] >= end)
    ) {
      // Search from previous location
      let rawIndex = this.findTimestampIndex(end, true, cacheIndex);
      if (rawIndex !== -1) endValueIndex = rawIndex + cacheIndex;
    }
    if (endValueIndex === -1) {
      // Search from start
      endValueIndex = this.findTimestampIndex(end, true);
    }
    if (endValueIndex === -1 || endValueIndex === this.data.timestamps.length - 1) {
      // Extend to end of timestamps
      timestamps = this.data.timestamps.slice(startValueIndex);
      values = this.data.values.slice(startValueIndex);
    } else {
      timestamps = this.data.timestamps.slice(startValueIndex, endValueIndex + 1);
      values = this.data.values.slice(startValueIndex, endValueIndex + 1);
    }

    if (start === end && uuid !== undefined) {
      this.getRangeCache[uuid] = startValueIndex - this.dataStart;
    }

    if (this.type === LoggableType.String) {
      values.forEach((value, index) => {
        if (typeof value !== "function") return;
        // Resolve only consumed entries, once per returned range even if the field cache evicts them.
        Object.defineProperty(values, index, {
          configurable: true,
          enumerable: true,
          get: () => {
            const resolved = this.resolveValue(value);
            Object.defineProperty(values, index, { value: resolved, enumerable: true, configurable: true });
            return resolved;
          }
        });
      });
    }
    return { timestamps, values };
  }

  private resolveValue(value: any): any {
    if (typeof value !== "function") return value;
    let string = this.lazyStrings.get(value);
    if (string === undefined) {
      string = value();
      this.lazyStrings.set(value, string!);
      if (this.lazyStrings.size > 2) this.lazyStrings.delete(this.lazyStrings.keys().next().value!);
    }
    return string;
  }

  /** A string derived on demand from an already retained payload. */
  putLazyString(timestamp: number, value: () => string) {
    if (this.type === LoggableType.String) this.putData(timestamp, value);
    else this.typeWarning = true;
  }

  /** Reads a set of Raw values from the field. */
  getRaw(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetRaw | undefined {
    if (this.type === LoggableType.Raw) return this.getRange(start, end, uuid, startOffset);
  }

  /** Reads a set of Boolean values from the field. */
  getBoolean(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetBoolean | undefined {
    if (this.type === LoggableType.Boolean) return this.getRange(start, end, uuid, startOffset);
  }

  /** Reads the held number without copying the neighbouring samples. */
  getNumberAt(timestamp: number): number | undefined {
    const { timestamps, values } = this.data;
    if (this.type !== LoggableType.Number || !(timestamp >= timestamps[this.dataStart])) return undefined;
    const last = timestamps.length - 1;
    if (timestamp >= timestamps[last]) return values[last];
    return values[this.findTimestampIndex(timestamp, false) - 1];
  }

  /** Reads a set of Number values from the field. */
  getNumber(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetNumber | undefined {
    if (this.type === LoggableType.Number) return this.getRange(start, end, uuid, startOffset);
  }

  /** Reads a set of String values from the field. */
  getString(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetString | undefined {
    if (this.type === LoggableType.String) return this.getRange(start, end, uuid, startOffset);
  }

  /** Reads a set of BooleanArray values from the field. */
  getBooleanArray(
    start: number,
    end: number,
    uuid?: string,
    startOffset?: number
  ): LogValueSetBooleanArray | undefined {
    if (this.type === LoggableType.BooleanArray) return this.getRange(start, end, uuid, startOffset);
  }

  /** Reads a set of NumberArray values from the field. */
  getNumberArray(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetNumberArray | undefined {
    if (this.type === LoggableType.NumberArray) return this.getRange(start, end, uuid, startOffset);
  }

  /** Reads a set of StringArray values from the field. */
  getStringArray(start: number, end: number, uuid?: string, startOffset?: number): LogValueSetStringArray | undefined {
    if (this.type === LoggableType.StringArray) return this.getRange(start, end, uuid, startOffset);
  }

  /** Inserts a new value at the correct index. */
  private putData(timestamp: number, value: any) {
    if (value === null || timestamp < this.discardTimestamp) return;
    if (timestamp <= this.data.timestamps[this.dataStart]) this.firstSampleTimestamp = undefined;
    this.retainedTimestamps = null;

    if (timestamp <= this.data.timestamps[this.data.timestamps.length - 1]) this.compactDiscarded();
    // Find position to insert based on timestamp
    let insertIndex: number;
    if (this.data.timestamps.length > 0 && timestamp > this.data.timestamps[this.data.timestamps.length - 1]) {
      // There's a good chance this data is at the end of the log, so check that first
      insertIndex = this.data.timestamps.length;
    } else {
      // Adding in the middle. A linear scan here made rewriting a recent live range cost the whole history.
      insertIndex = this.findTimestampIndex(timestamp, true);
      if (insertIndex === -1) insertIndex = this.data.timestamps.length;
      if (this.data.timestamps[insertIndex] === timestamp) {
        if (!Object.is(this.data.values[insertIndex], value)) this.dataVersion++;
        this.data.values[insertIndex] = value;
        return;
      }
    }

    // Compare to adjacent values
    let childLog = this.retainSamples || isChildLog(this.wpilibType, this.structuredType);
    if (
      !childLog &&
      insertIndex > this.dataStart &&
      logValuesEqual(this.type, value, this.data.values[insertIndex - 1])
    ) {
      // Same as the previous value
    } else if (
      !childLog &&
      insertIndex < this.data.values.length &&
      logValuesEqual(this.type, value, this.data.values[insertIndex])
    ) {
      // Same as the next value
      this.data.timestamps[insertIndex] = timestamp;
      this.dataVersion++;
    } else {
      // New value
      this.data.timestamps.splice(insertIndex, 0, timestamp);
      this.data.values.splice(insertIndex, 0, value);
      this.dataVersion++;
    }
  }

  /** Writes a new Raw value to the field. */
  putRaw(timestamp: number, value: Uint8Array) {
    if (this.type === LoggableType.Raw) {
      this.putData(timestamp, value);
    } else this.typeWarning = true;
  }

  /** Writes a new Boolean value to the field. */
  putBoolean(timestamp: number, value: boolean) {
    if (this.type === LoggableType.Boolean) {
      this.putData(timestamp, value);
    } else this.typeWarning = true;
  }

  private discardNumberArrivals(timestamp: number) {
    const field = this.numberArrivals?.field;
    const last = field?.getTimestamp(field.getTimestampCount() - 1);
    // Keep the last arrival to age out a stopped signal even after its history expires.
    if (last !== undefined) field!.discardBeforeTime(Math.min(timestamp, last));
  }

  /** Numeric arrivals retain cadence even when the value series coalesces equal readings. */
  getNumberArrivals() {
    return this.numberArrivals;
  }

  /** Writes a new Number value to the field. */
  putNumber(timestamp: number, value: number, recordArrival = false) {
    if (this.type !== LoggableType.Number) {
      this.typeWarning = true;
      return;
    }
    this.putData(timestamp, value);
    if (!recordArrival) return;
    if (!this.numberArrivals) {
      const field = new LogField(LoggableType.Number);
      field.retainAllSamples();
      this.numberArrivals = { field, historyVersion: 0 };
    }
    const arrivals = this.numberArrivals;
    const field = arrivals.field;
    const historic = timestamp <= (field.getTimestamp(field.getTimestampCount() - 1) ?? -Infinity);
    const previousVersion = field.dataVersion;
    field.putData(timestamp, value);
    if (historic && field.dataVersion !== previousVersion) arrivals.historyVersion++;
  }

  /** Writes a new String value to the field. */
  putString(timestamp: number, value: string) {
    if (this.type === LoggableType.String) {
      this.putData(timestamp, value);
    } else this.typeWarning = true;
  }

  /** Writes a new BooleanArray value to the field. */
  putBooleanArray(timestamp: number, value: boolean[]) {
    if (this.type === LoggableType.BooleanArray) {
      this.putData(timestamp, value);
    } else this.typeWarning = true;
  }

  /** Writes a new NumberArray value to the field. */
  putNumberArray(timestamp: number, value: number[]) {
    if (this.type === LoggableType.NumberArray) {
      this.putData(timestamp, value);
    } else this.typeWarning = true;
  }

  /** Writes a new StringArray value to the field. */
  putStringArray(timestamp: number, value: string[]) {
    if (this.type === LoggableType.StringArray) {
      this.putData(timestamp, value);
    } else this.typeWarning = true;
  }

  /** Returns a serialized version of the data from this field. */
  toSerialized(): any {
    return {
      type: this.type,
      timestamps: this.data.timestamps.slice(this.dataStart),
      values: this.data.values.slice(this.dataStart).map((value) => this.resolveValue(value)),
      structuredType: this.structuredType,
      wpilibType: this.wpilibType,
      metadataString: this.metadataString,
      stripingReference: this.stripingReference,
      typeWarning: this.typeWarning
    };
  }

  /** Creates a new field based on the data from `toSerialized()` */
  static fromSerialized(serializedData: any) {
    let field = new LogField(serializedData.type);
    field.data = {
      timestamps: serializedData.timestamps,
      values: serializedData.values
    };
    field.structuredType = serializedData.structuredType;
    field.wpilibType = serializedData.wpilibType;
    field.metadataString = serializedData.metadataString;
    field.stripingReference = serializedData.stripingReference;
    field.typeWarning = serializedData.typeWarning;
    return field;
  }
}
