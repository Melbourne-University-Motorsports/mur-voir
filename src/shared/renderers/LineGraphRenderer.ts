// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { wakeFrames } from "../../hub/FrameScheduler";
import ScrollSensor from "../../hub/ScrollSensor";
import TouchMomentum from "../../hub/TouchMomentum";
import { themeColor } from "../ColorScheme";
import { ensureThemeContrast } from "../Colors";
import LineGraphFilter from "../LineGraphFilter";
import { inlineStatus } from "../RenderGuard";
import { SelectionMode } from "../Selection";
import { isDarkMode } from "../ThemeMode";
import { Units } from "../units";
import { calcAxisStepSize, clampValue, cleanFloat, scaleValue, shiftColor, ValueScaler } from "../util";
import { DESKTOP_RENDER_CONTEXT, RenderContext } from "./RenderContext";
import TabRenderer from "./TabRenderer";

import { prepareTrace, TraceGap } from "../TraceGaps";
import { clientSize, prepareCanvas, setHidden, setStyle, setText } from "../domWrite";
import { niceTicks } from "../laps/LapAnalysis";
import { interpolate } from "../laps/LapEngine";
import { LapViewport } from "../laps/LapViewport";
import { SteppedChunk, SteppedSeries, SteppedWindow, steppedWindows } from "../log/SteppedSeries";

type DataPath = {
  times: number[];
  values: number[];
  path: Path2D;
};

/** Caches one-second spans in data coordinates so a scrolling plot reuses its settled history. */
class SteppedPaths {
  private chunks = new Map<number, DataPath>();

  project(
    timestamps: number[],
    values: number[],
    xScaler: ValueScaler,
    yScaler: ValueScaler,
    xScale: number,
    yScale: number
  ): Path2D {
    const path = new Path2D();
    const transform = new DOMMatrix([xScale, 0, 0, yScale, 0, 0]);
    const next = new Map<number, DataPath>();
    for (let start = 1; start < timestamps.length; ) {
      const bucket = Math.floor(timestamps[start]);
      let end = start + 1;
      while (end < timestamps.length && timestamps[end] < bucket + 1) end++;
      let chunk = this.chunks.get(bucket);
      const first = start - 1;
      if (chunk?.times.length === end - first) {
        for (let i = first; i < end; i++) {
          if (timestamps[i] !== chunk.times[i - first] || values[i] !== chunk.values[i - first]) {
            chunk = undefined;
            break;
          }
        }
      } else {
        chunk = undefined;
      }
      if (chunk === undefined) {
        const baseTime = timestamps[first];
        const baseValue = values[first];
        const segment = new Path2D();
        segment.moveTo(0, 0);
        for (let i = start; i < end; i++) {
          const x = timestamps[i] - baseTime;
          segment.lineTo(x, values[i - 1] - baseValue);
          segment.lineTo(x, values[i] - baseValue);
        }
        chunk = {
          times: timestamps.slice(first, end),
          values: values.slice(first, end),
          path: segment
        };
      }
      next.set(bucket, chunk);
      transform.e = xScaler.calculate(chunk.times[0]);
      transform.f = yScaler.calculate(chunk.values[0]);
      path.addPath(chunk.path, transform);
      start = end;
    }
    this.chunks = next;
    return path;
  }
}

export default class LineGraphRenderer implements TabRenderer {
  private events = new AbortController();
  private touchMomentum = new TouchMomentum();
  dispose() {
    this.touchMomentum.stop();
    this.events.abort();
  }

  private Y_STEP_TARGET_PX = 50;
  private X_STEP_TARGET_PX = 100;
  private MAX_DECIMAL_VALUE = 1e9; // After this, stop trying to display fractional values

  private ROOT: HTMLElement;
  private CANVAS: HTMLCanvasElement;
  private SCROLL_OVERLAY: HTMLElement;
  private HELP_OVERLAY: HTMLElement;

  private hasController: boolean;
  private isFadingOut = false;
  private zoomInAccumulator = 0;
  private scrollSensor: ScrollSensor;
  private lastRenderState = "";
  private axisTextWidths = new Map<string, number>();
  private leftSteppedPaths: SteppedPaths[][] = [];
  private rightSteppedPaths: SteppedPaths[][] = [];
  private steppedInteriors = new WeakMap<
    SteppedSeries,
    { chunks: SteppedChunk[]; raw: Path2D; projected?: { x: number; y: number; path: Path2D } }
  >();
  private lapViewport = new LapViewport();
  private mouseDownX = 0;
  private grabZoomActive = false;
  private grabZoomStartTime = 0;
  private lastCursorX: number | null = null;
  private lastHoveredTime: number | null = null;
  private lastCursorInRect = false;
  private didClearHoveredTime = false;
  private lastCommandTimeRange: [number, number] | null = null;
  /** The context of the last frame, for input handlers between frames. */
  private renderContext: RenderContext = DESKTOP_RENDER_CONTEXT;
  private mobileMeasurement: {
    button: HTMLButtonElement;
    readout: HTMLOutputElement;
    points: number[] | null;
    log: typeof window.log;
    axis: LineGraphRendererCommand["lapMode"];
  } | null = null;
  private sectorBarHits?: {
    top: number;
    bottom: number;
    lap: number;
    blocks: { x0: number; x1: number; start: number; end: number; label: string }[];
  };

  constructor(root: HTMLElement, hasController: boolean) {
    this.hasController = hasController;
    this.ROOT = root;
    this.CANVAS = root.getElementsByClassName("line-graph-canvas")[0] as HTMLCanvasElement;
    this.SCROLL_OVERLAY = root.getElementsByClassName("line-graph-scroll")[0] as HTMLCanvasElement;

    // Hover handling
    window.addEventListener(
      "mousemove",
      (event) => {
        if (this.ROOT.hidden || !this.grabZoomActive) return;
        this.lastCursorX = event.clientX - this.ROOT.getBoundingClientRect().x;
      },
      { signal: this.events.signal }
    );
    this.SCROLL_OVERLAY.addEventListener("mousemove", (event) => {
      if (this.mobileMeasurement?.points) return;
      this.lastCursorX = event.clientX - this.ROOT.getBoundingClientRect().x;
      this.lastCursorInRect = true;
    });
    this.SCROLL_OVERLAY.addEventListener("mouseleave", () => {
      this.lastCursorX = null;
      this.lastCursorInRect = false;
      window.selection.setHoveredTime(null);
    });

    // Selection handling
    this.SCROLL_OVERLAY.addEventListener("mousedown", (event) => {
      this.mouseDownX = event.clientX - this.SCROLL_OVERLAY.getBoundingClientRect().x;
      if (!this.lapViewport.active && event.shiftKey && this.lastHoveredTime !== null) {
        this.grabZoomActive = true;
        this.grabZoomStartTime = this.lastHoveredTime;
      }
    });
    window.addEventListener(
      "mousemove",
      () => {
        if (this.ROOT.hidden) return;
        if (this.grabZoomActive && this.lastHoveredTime !== null) {
          window.selection.setGrabZoomRange([this.grabZoomStartTime, this.lastHoveredTime]);
        }
      },
      { signal: this.events.signal }
    );
    window.addEventListener(
      "mouseup",
      () => {
        if (this.ROOT.hidden) return;
        if (this.grabZoomActive) {
          window.selection.finishGrabZoom();
          this.grabZoomActive = false;
          if (!this.lastCursorInRect) {
            this.lastCursorX = null;
            window.selection.setHoveredTime(null);
          }
        }
      },
      { signal: this.events.signal }
    );
    this.SCROLL_OVERLAY.addEventListener("click", (event) => {
      if (this.mobileMeasurement?.points || (event instanceof PointerEvent && event.pointerType === "touch")) return;
      if (Math.abs(event.clientX - this.SCROLL_OVERLAY.getBoundingClientRect().x - this.mouseDownX) <= 5) {
        let hoveredTime = this.lastHoveredTime;
        if (hoveredTime !== null) {
          window.selection.setSelectedTime(hoveredTime);
        }
      }
    });
    this.SCROLL_OVERLAY.addEventListener("contextmenu", () => {
      window.selection.goIdle();
    });

    // Double-clicking a block of the split bar zooms this graph to the sector and sends its range to the Track Map
    this.CANVAS.addEventListener("mousemove", (event) => {
      const block = this.sectorBarBlockAt(event);
      this.CANVAS.style.cursor = block ? "pointer" : "";
      this.CANVAS.title = block ? `Double-click to zoom to ${block.label}` : "";
    });
    this.CANVAS.addEventListener("dblclick", (event) => {
      const block = this.sectorBarBlockAt(event);
      if (!block || !this.sectorBarHits) return;
      this.lapViewport.zoomTo([block.start, block.end]);
      this.ROOT.dispatchEvent(
        new CustomEvent("sector-zoom", {
          bubbles: true,
          detail: { lap: this.sectorBarHits.lap, range: [block.start, block.end] }
        })
      );
    });

    this.HELP_OVERLAY = root.getElementsByClassName("line-graph-help")[0] as HTMLElement;

    // Scroll handling
    this.scrollSensor = new ScrollSensor(
      this.SCROLL_OVERLAY,
      (dx: number, dy: number, isPan: boolean, _cursorX: number, _cursorY: number) => {
        if (root.hidden) return;
        const width = this.SCROLL_OVERLAY.clientWidth;
        if (this.lapViewport.active) {
          this.lapViewport.scroll(dx, isPan ? 0 : dy, width, _cursorX / width);
        } else {
          window.selection.applyTimelineScroll(dx, isPan ? 0 : dy, width);
        }

        if (window.preferences && !window.preferences.hasScrolledLineGraph && !this.isFadingOut) {
          if (dy < 0) {
            this.zoomInAccumulator += dy;
            if (this.zoomInAccumulator <= -200) {
              this.isFadingOut = true;
              this.HELP_OVERLAY.classList.add("fading-out");
              setTimeout(() => {
                window.sendMainMessage("update-preferences", { hasScrolledLineGraph: true });
              }, 1000);
            }
          }
        }
      }
    );
  }

  /** Adds touch navigation and measurement to the hub's phone Line Graph tab. */
  attachMeasurement(button: HTMLButtonElement, readout: HTMLOutputElement) {
    const measurement = (this.mobileMeasurement = {
      button,
      readout,
      points: null as number[] | null,
      log: window.log,
      axis: undefined as LineGraphRendererCommand["lapMode"]
    });
    button.addEventListener("click", () => {
      this.touchMomentum.stop();
      measurement.points = measurement.points ? null : [];
      if (measurement.points) {
        window.selection.pause();
        window.selection.setHoveredTime(null);
        this.lastCursorX = null;
      }
      this.updateMeasurement();
      wakeFrames();
    });

    const pointers = new Map<number, number>();
    let marker = -1;
    let startX = 0;
    let panning = false;
    let pinching = false;
    let pinchAnchor = 0.5;
    const scroll = (dx: number, dy: number, anchor?: number) => {
      const width = Math.max(1, this.SCROLL_OVERLAY.clientWidth);
      if (this.lapViewport.active) this.lapViewport.scroll(dx, dy, width, anchor ?? 0.5);
      else window.selection.applyTimelineScroll(dx, dy, width, anchor);
    };
    const timeAt = (clientX: number) => {
      const rect = this.SCROLL_OVERLAY.getBoundingClientRect();
      const fraction = clampValue((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return scaleValue(fraction, [0, 1], this.lastCommandTimeRange!);
    };
    const finish = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      if (event.type !== "pointerup") {
        this.touchMomentum.stop();
        return;
      }
      const pinchEnded = pinching && pointers.size === 1;
      const panEnded = !pinching && panning && pointers.size === 0;
      if (event.pointerType === "touch" && (pinchEnded || panEnded)) {
        const log = window.log;
        const mode = window.selection.getMode();
        const lapAxis = this.lapViewport.active;
        const anchor = pinchEnded ? pinchAnchor : undefined;
        this.touchMomentum.release((dx, dy) => {
          if (
            this.ROOT.hidden ||
            !this.renderContext.touchGestures ||
            window.log !== log ||
            window.selection.getMode() !== mode ||
            this.lapViewport.active !== lapAxis
          )
            return false;
          scroll(dx, dy, anchor);
          wakeFrames();
          return true;
        });
      }
      if (pointers.size !== 0 || panning || pinching) return;
      if (measurement.points && marker >= 0) {
        measurement.points[marker] = timeAt(event.clientX);
        this.updateMeasurement();
      } else if (!this.lapViewport.active) {
        window.selection.pause();
        window.selection.setSelectedTime(timeAt(event.clientX));
      }
      wakeFrames();
    };

    this.SCROLL_OVERLAY.addEventListener("pointerdown", (event) => {
      if (
        !this.renderContext.touchGestures ||
        !this.lastCommandTimeRange ||
        event.button !== 0 ||
        (event.pointerType !== "touch" && !measurement.points)
      )
        return;
      this.touchMomentum.stop();
      this.SCROLL_OVERLAY.setPointerCapture(event.pointerId);
      if (pointers.size === 0) {
        startX = event.clientX;
        panning = false;
        pinching = false;
        marker = -1;
        if (measurement.points) {
          if (measurement.points.length < 2) {
            marker = measurement.points.length;
          } else {
            const time = timeAt(event.clientX);
            marker = Math.abs(measurement.points[0] - time) <= Math.abs(measurement.points[1] - time) ? 0 : 1;
          }
        }
      }
      pointers.set(event.pointerId, event.clientX);
      pinching ||= pointers.size === 2;
    });

    this.SCROLL_OVERLAY.addEventListener("pointermove", (event) => {
      const previous = pointers.get(event.pointerId);
      if (previous === undefined) return;
      pointers.set(event.pointerId, event.clientX);
      if (pointers.size === 2) {
        const [[id, x0], [, x1]] = pointers;
        const other = id === event.pointerId ? x1 : x0;
        const dx = (previous - event.clientX) / 2;
        const dy = (Math.abs(previous - other) - Math.abs(event.clientX - other)) * 4;
        const rect = this.SCROLL_OVERLAY.getBoundingClientRect();
        pinchAnchor = clampValue(((x0 + x1) / 2 - rect.left) / Math.max(1, rect.width), 0, 1);
        scroll(dx, dy, pinchAnchor);
        this.touchMomentum.move(dx, dy);
      } else if (pointers.size === 1 && !pinching) {
        if (measurement.points && marker >= 0) {
          // The initial point is committed on release so a pinch never places a marker.
          if (marker < measurement.points.length) {
            measurement.points[marker] = timeAt(event.clientX);
            this.updateMeasurement();
          }
        } else if (panning || Math.abs(event.clientX - startX) >= 5) {
          const dx = (panning ? previous : startX) - event.clientX;
          panning = true;
          scroll(dx, 0);
          this.touchMomentum.move(dx, 0);
        }
      }
      wakeFrames();
    });
    this.SCROLL_OVERLAY.addEventListener("pointerup", finish);
    this.SCROLL_OVERLAY.addEventListener("pointercancel", finish);
    this.SCROLL_OVERLAY.addEventListener("lostpointercapture", finish);
  }

  private updateMeasurement() {
    const measurement = this.mobileMeasurement!;
    const { button, readout, points } = measurement;
    button.setAttribute("aria-pressed", String(points !== null));
    setText(button, points ? "Done" : "Measure Δt");
    const value = points && points.length === 2 ? Math.abs(points[1] - points[0]) : null;
    setText(
      readout,
      value === null
        ? points
          ? points.length === 0
            ? "Tap A"
            : "Tap B"
          : ""
        : "Δt " + Number(value.toFixed(4)) + " s"
    );
  }

  getAspectRatio(): number | null {
    return null;
  }

  private sectorBarBlockAt(event: MouseEvent) {
    const hits = this.sectorBarHits,
      rect = this.CANVAS.getBoundingClientRect(),
      x = event.clientX - rect.x,
      y = event.clientY - rect.y;
    if (!hits || y < hits.top || y > hits.bottom) return;
    return hits.blocks.find((block) => x >= block.x0 && x <= block.x1);
  }

  private getAxisValueText(value: number, units: Units.UnitConfig | null, filter: LineGraphFilter): string {
    let valueClean = Math.abs(value) < this.MAX_DECIMAL_VALUE ? cleanFloat(value) : Math.round(value);
    let output = valueClean.toString();
    return output;
  }

  private strokeSteppedWindow(
    context: CanvasRenderingContext2D,
    samples: SteppedWindow,
    xScaler: ValueScaler,
    yScaler: ValueScaler,
    xScale: number,
    yScale: number,
    right: number,
    ratio: number
  ) {
    const { chunks, series } = samples;
    const leading = samples.clippedStart ? 1 : 0;
    const tail = chunks.length - 1;
    context.lineJoin = "round";
    context.beginPath();

    let boundaryStart = 0;
    if (leading < tail) {
      const first = chunks[leading];
      const last = chunks[tail - 1];
      const firstTime = first.timestamps[0];
      const firstValue = first.values[0];
      let interior = this.steppedInteriors.get(series);
      if (
        interior === undefined ||
        interior.chunks.length > tail - leading ||
        interior.chunks.some((chunk, i) => chunk !== chunks[leading + i])
      ) {
        const raw = new Path2D();
        raw.moveTo(0, 0);
        interior = { chunks: [], raw };
        this.steppedInteriors.set(series, interior);
      }
      if (interior.chunks.length < tail - leading) {
        // Only a newly settled chunk needs to add segments to the path.
        const previous = interior.chunks.at(-1);
        let held = previous?.values.at(-1) ?? firstValue;
        for (let i = leading + interior.chunks.length; i < tail; i++) {
          const chunk = chunks[i];
          for (let j = i === leading ? 1 : 0; j < chunk.timestamps.length; j++) {
            const x = chunk.timestamps[j] - firstTime;
            interior.raw.lineTo(x, held - firstValue);
            interior.raw.lineTo(x, chunk.values[j] - firstValue);
            held = chunk.values[j];
          }
          interior.chunks.push(chunk);
        }
        interior.projected = undefined;
      }
      if (interior.projected?.x !== xScale || interior.projected.y !== yScale) {
        const path = new Path2D();
        path.addPath(interior.raw, new DOMMatrix([xScale, 0, 0, yScale, 0, 0]));
        interior.projected = { x: xScale, y: yScale, path };
      }
      context.setTransform(
        ratio,
        0,
        0,
        ratio,
        xScaler.calculate(firstTime) * ratio,
        yScaler.calculate(firstValue) * ratio
      );
      context.stroke(interior.projected.path);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);

      if (leading > 0) {
        const left = chunks[0];
        context.moveTo(xScaler.calculate(left.timestamps[0]), yScaler.calculate(left.values[0]));
        const y = this.appendSteppedChunk(context, left, 1, xScaler, yScaler, yScaler.calculate(left.values[0]));
        const x = xScaler.calculate(firstTime);
        context.lineTo(x, y);
        context.lineTo(x, yScaler.calculate(firstValue));
      }
      boundaryStart = tail;
      context.moveTo(xScaler.calculate(last.timestamps.at(-1)!), yScaler.calculate(last.values.at(-1)!));
    } else {
      context.moveTo(xScaler.calculate(chunks[0].timestamps[0]), yScaler.calculate(chunks[0].values[0]));
    }

    let y = yScaler.calculate(boundaryStart === 0 ? chunks[0].values[0] : chunks[boundaryStart - 1].values.at(-1)!);
    for (let i = boundaryStart; i <= tail; i++) {
      y = this.appendSteppedChunk(context, chunks[i], i === 0 ? 1 : 0, xScaler, yScaler, y);
    }
    context.lineTo(right, y);
    context.stroke();
  }

  private strokeDenseSteppedWindow(
    context: CanvasRenderingContext2D,
    samples: SteppedWindow,
    xScaler: ValueScaler,
    yScaler: ValueScaler,
    right: number,
    ratio: number
  ) {
    const first = samples.chunks[0];
    let held = first.values[0];
    let y = yScaler.calculate(held);
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(xScaler.calculate(first.timestamps[0]), y);
    let column = NaN;
    let columnX = 0;
    let min = 0;
    let max = 0;
    let last = 0;
    const flush = () => {
      if (Number.isNaN(column)) return;
      const nextY = yScaler.calculate(last);
      context.lineTo(columnX, y);
      if (min !== last && min !== held) context.lineTo(columnX, yScaler.calculate(min));
      if (max !== last && max !== held) context.lineTo(columnX, yScaler.calculate(max));
      context.lineTo(columnX, nextY);
      y = nextY;
      held = last;
    };
    for (const chunk of samples.chunks) {
      for (let i = chunk === first ? 1 : 0; i < chunk.timestamps.length; i++) {
        const x = xScaler.calculate(chunk.timestamps[i]);
        const nextColumn = Math.floor(x * ratio);
        const value = chunk.values[i];
        if (column === nextColumn) {
          min = Math.min(min, value);
          max = Math.max(max, value);
          last = value;
        } else {
          flush();
          column = nextColumn;
          columnX = x;
          min = max = last = value;
        }
      }
    }
    flush();
    context.lineTo(right, y);
    context.stroke();
  }

  private appendSteppedChunk(
    context: CanvasRenderingContext2D,
    chunk: SteppedChunk,
    start: number,
    xScaler: ValueScaler,
    yScaler: ValueScaler,
    y: number
  ): number {
    const { timestamps, values } = chunk;
    for (let i = start; i < timestamps.length; i++) {
      const x = xScaler.calculate(timestamps[i]);
      context.lineTo(x, y);
      y = yScaler.calculate(values[i]);
      context.lineTo(x, y);
    }
    return y;
  }

  render(command: LineGraphRendererCommand, renderContext: RenderContext = DESKTOP_RENDER_CONTEXT): void {
    this.renderContext = renderContext;
    inlineStatus(this.ROOT, command.message ?? "");
    // Commands carry the full lap extent; navigation belongs to this graph, including satellites.
    command = { ...command, timeRange: this.lapViewport.update(command.lapMode ?? "time", command.timeRange) };
    this.scrollSensor.periodic();

    // Update help overlay
    const isMobile = renderContext.layout === "phone";
    if (this.HELP_OVERLAY) {
      const hasScrolled =
        isMobile ||
        (window.preferences?.hasScrolledLineGraph ?? false) ||
        (this.hasController && this.scrollSensor.shouldHideHint());
      setStyle(this.HELP_OVERLAY, "display", hasScrolled || command.message ? "none" : "flex");
      if (hasScrolled) {
        this.isFadingOut = false;
        this.zoomInAccumulator = 0;
        if (this.HELP_OVERLAY.classList.contains("fading-out")) this.HELP_OVERLAY.classList.remove("fading-out");
      }
    }

    const measurement = this.mobileMeasurement;
    if (measurement) {
      const unavailable =
        !isMobile || command.lapMode === "distance" || Boolean(command.message) || !window.log.getFieldKeys().length;
      setHidden(measurement.button, unavailable);
      if (
        measurement.points &&
        (unavailable ||
          measurement.log !== window.log ||
          measurement.axis !== command.lapMode ||
          command.selectionMode === SelectionMode.Locked)
      ) {
        measurement.points = null;
        this.updateMeasurement();
      }
      measurement.log = window.log;
      measurement.axis = command.lapMode;
    }
    const measurementPoints = isMobile ? measurement?.points : null;

    // Initial setup and scaling
    const timeRange = command.timeRange;
    const devicePixelRatio = window.devicePixelRatio;
    let [width, height] = clientSize(this.CANVAS);
    const light = !isDarkMode();
    const outdoor = renderContext.colorScheme === "outdoor";
    const axisInk = themeColor("--canvas-ink", light ? "#222" : "#eee");
    const axisEdge = themeColor("--canvas-edge", axisInk);
    const cursorInk = themeColor("--canvas-cursor", axisInk);

    // Exit if render state unchanged
    let renderState: any[] = [
      width,
      height,
      light,
      renderContext.colorScheme,
      isMobile,
      devicePixelRatio,
      command.timeRange,
      command.selectionMode,
      command.selectedTime,
      command.hoveredTime,
      command.grabZoomRange,
      measurementPoints,
      command.leftRange,
      command.rightRange,
      command.showLeftAxis,
      command.showRightAxis,
      command.leftTitle,
      command.rightTitle,
      command.leftUnits,
      command.rightUnits,
      command.priorityAxis,
      this.lastCursorX,
      window.preferences?.timestamps,
      command.displayOffset,
      command.xUnit,
      command.lapLabels,
      command.lapValues,
      command.deltaStrip?.readout,
      command.sectorMarks,
      command.sectorBar,
      command.deltaStrip?.range,
      command.deltaStrip?.fields.map((f) => [f.values.length, f.color, f.size]),
      command.dataRevision,
      command.dataRevision === undefined &&
        command.leftFields.map((field) => [field.values.length, field.color, field.type, field.size, field.gaps]),
      command.dataRevision === undefined &&
        command.discreteFields.map((field) => [
          field.values.length,
          field.color,
          field.type,
          field.toggleReference,
          field.colorMap ? field.values : null // Specific values affect color-mapped fields so serialize full state
        ]),
      command.dataRevision === undefined &&
        command.rightFields.map((field) => [field.values.length, field.color, field.type, field.size, field.gaps]),
      command.alerts.map((row) => row.map((alert) => [alert.type, alert.text, alert.range]))
    ];
    let renderStateString = JSON.stringify(renderState);
    if (renderStateString === this.lastRenderState) {
      return;
    }
    this.lastRenderState = renderStateString;

    // Apply setup and scaling
    let context = this.CANVAS.getContext("2d") as CanvasRenderingContext2D;
    prepareCanvas(this.CANVAS, context, width, height, devicePixelRatio);
    const size = outdoor ? 13 : 12;
    context.font = `${outdoor ? "500 " : ""}${size}px ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont`;

    // Calculate vertical layout (based on discrete fields)
    // Lap legend: one opaque row per lap above the plot, so it can never sit on traces
    // Phone graphs only: a narrow graph on the desktop keeps the stock layout
    const compactWidth = isMobile && width < 500;
    const hasHeaderTitle = !!(command.leftTitle || command.rightTitle);
    const LEGEND_ROW = 15;
    const legendRows = command.lapLabels?.length ?? 0;
    // Split bar: one block per sector between the legend and the plot
    const SECTOR_BAR = 16;
    const sectorBlocks = command.sectorBar?.blocks ?? [];
    const baseTop = compactWidth ? (hasHeaderTitle ? 24 : 8) : 32;
    const barTop = baseTop + (legendRows ? legendRows * LEGEND_ROW + 4 : 0);
    let graphTop = barTop + (sectorBlocks.length ? SECTOR_BAR + 2 : 0);
    setStyle(this.SCROLL_OVERLAY, "top", graphTop.toString() + "px");
    let graphHeight = height - graphTop - 35;
    if (graphHeight < 1) graphHeight = 1;
    let discreteRowCount = command.discreteFields.length + command.alerts.length;
    // On a phone, a graph of only discrete fields gives their rows the plot's height instead of leaving it blank
    const discreteOnly =
      isMobile &&
      discreteRowCount > 0 &&
      !command.leftFields.length &&
      !command.rightFields.length &&
      !command.deltaStrip;
    const rowPitch = discreteOnly ? clampValue(Math.floor((graphHeight - 5) / discreteRowCount), 20, 120) : 20;
    const rowBar = rowPitch === 20 ? 15 : Math.round(rowPitch * 0.75);
    let graphHeightOpen = graphHeight - discreteRowCount * rowPitch - (discreteRowCount > 0 ? 5 : 0);
    // Lap mode: a short strip for ΔT under the overlay, sharing the distance axis
    const stripHeight = command.deltaStrip ? Math.max(44, Math.round(graphHeight * 0.22)) : 0;
    const stripGap = stripHeight ? 14 : 0;
    graphHeightOpen -= stripHeight + stripGap;
    if (graphHeightOpen < 1) graphHeightOpen = 1;

    // Calculate Y step sizes
    let leftStepSize = calcAxisStepSize(command.leftRange, graphHeightOpen, this.Y_STEP_TARGET_PX);
    let rightStepSize = calcAxisStepSize(command.rightRange, graphHeightOpen, this.Y_STEP_TARGET_PX);

    // Calculate horizontal layout
    let getTextWidth = (
      range: [number, number],
      stepSize: number,
      units: Units.UnitConfig | null,
      filter: LineGraphFilter
    ): number => {
      let length = 0;
      let value = Math.floor(range[1] / stepSize) * stepSize;
      for (let ticks = 0; value > range[0] && ticks < 100; ticks++) {
        const label = this.getAxisValueText(value, units, filter);
        const key = context.font + label;
        let width = this.axisTextWidths.get(key);
        if (width === undefined) {
          if (this.axisTextWidths.size >= 256) this.axisTextWidths.clear();
          width = context.measureText(label).width;
          this.axisTextWidths.set(key, width);
        }
        length = Math.max(length, width);
        value -= stepSize;
      }
      return Math.ceil(length / 10) * 10;
    };
    const hidePlaceholderLeftAxis =
      isMobile &&
      !command.leftFields.length &&
      !command.rightFields.length &&
      command.discreteFields.length > 0 &&
      !command.leftTitle;
    const showLeftAxis = command.showLeftAxis && !hidePlaceholderLeftAxis;
    const sidePadding = compactWidth ? 12 : 25;
    const axisLabelOffset = compactWidth ? 9 : 15;
    let graphLeft =
      sidePadding +
      (showLeftAxis && !isMobile
        ? getTextWidth(command.leftRange, leftStepSize, command.leftUnits, command.leftFilter)
        : 0);
    let graphRight =
      sidePadding +
      (command.showRightAxis
        ? getTextWidth(command.rightRange, rightStepSize, command.rightUnits, command.rightFilter)
        : 0);
    let graphWidth = width - graphLeft - graphRight;
    if (graphWidth < 1) graphWidth = 1;
    this.lastCommandTimeRange = command.timeRange;

    // Calculate X step size
    let displayOffset = command.displayOffset;
    let displayTimeRange: [number, number] = [
      command.timeRange[0] + displayOffset,
      command.timeRange[1] + displayOffset
    ];
    let maxTime = Math.max(Math.abs(displayTimeRange[0]), Math.abs(displayTimeRange[1]));
    let intDigits = maxTime > 0 ? Math.log10(maxTime) + 1 : 1;
    let timeSpan = displayTimeRange[1] - displayTimeRange[0];
    let decDigits = timeSpan < 1 && timeSpan > 0 ? -Math.log10(timeSpan) : 0;
    let extraDigits = Math.max(0, intDigits + decDigits - 3);
    const xStepTarget = compactWidth ? 75 : this.X_STEP_TARGET_PX;
    let timeStepSize = calcAxisStepSize(displayTimeRange, graphWidth, xStepTarget + extraDigits * 12);

    // Update scroll layout
    setStyle(this.SCROLL_OVERLAY, "left", graphLeft.toString() + "px");
    setStyle(this.SCROLL_OVERLAY, "right", graphRight.toString() + "px");

    // Keep any message over the plot, clear of the axes (the scroll overlay itself scrolls)
    const status = this.ROOT.querySelector<HTMLElement>(":scope > .telemetry-status");
    if (status) {
      status.style.left = graphLeft.toString() + "px";
      status.style.right = graphRight.toString() + "px";
    }

    // Every other sector is shaded down the plot and the ΔT strip, under the traces
    const sectorX = (x: number) =>
      clampValue(scaleValue(x, timeRange, [graphLeft, graphLeft + graphWidth]), graphLeft, graphLeft + graphWidth);
    if (sectorBlocks.length) {
      context.fillStyle = light ? "#000000" : "#ffffff";
      context.globalAlpha = 0.05;
      sectorBlocks.forEach((block, i) => {
        if (i % 2)
          context.fillRect(sectorX(block.start), graphTop, sectorX(block.end) - sectorX(block.start), graphHeight);
      });
      context.globalAlpha = 1;
    }

    // Render discrete data
    let discreteBorders: number[] = [];
    context.globalAlpha = 1;
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.lineWidth = 1;
    context.lineCap = "round";
    command.discreteFields.forEach((field, renderIndex) => {
      context.beginPath();
      let toggle = field.toggleReference;
      let skippedSamples = 0;
      discreteBorders = discreteBorders.concat(field.timestamps);
      for (let i = 0; i < field.timestamps.length; i++) {
        i += skippedSamples;
        if (i >= field.timestamps.length) break;

        let startX = scaleValue(field.timestamps[i], timeRange, [graphLeft, graphLeft + graphWidth]);
        let endX: number;
        skippedSamples = 0;
        while (
          (endX = scaleValue(field.timestamps[i + skippedSamples + 1], timeRange, [
            graphLeft,
            graphLeft + graphWidth
          ])) -
            startX <
            1 / devicePixelRatio &&
          i + skippedSamples + 1 < field.timestamps.length
        ) {
          skippedSamples++;
          toggle = !toggle;
        }
        if (i + skippedSamples === field.timestamps.length - 1) {
          endX = graphLeft + graphWidth;
        }
        if (endX > graphLeft + graphWidth) endX = graphLeft + graphWidth;
        let topY = graphTop + graphHeight - rowPitch - renderIndex * rowPitch;

        // Draw shape
        toggle = !toggle;
        if (field.type === "stripes") {
          let baseColor =
            field.colorMap && field.colorMap[field.values[i + skippedSamples]]
              ? field.colorMap[field.values[i + skippedSamples]]
              : field.color;
          context.fillStyle = field.colorMap
            ? baseColor
            : toggle
            ? shiftColor(baseColor, -30)
            : shiftColor(baseColor, 30);
          context.fillRect(startX, topY, endX - startX, rowBar);
        } else {
          let startY = toggle ? topY + rowBar : topY;
          let endY = toggle ? topY : topY + rowBar;
          context.moveTo(startX, startY);
          context.lineTo(startX, endY);
          context.lineTo(endX, endY);
        }

        // Draw text
        let adjustedStartX = startX < graphLeft ? graphLeft : startX;
        if (endX - adjustedStartX > 10) {
          let baseColor =
            field.colorMap && field.colorMap[field.values[i + skippedSamples]]
              ? field.colorMap[field.values[i + skippedSamples]]
              : field.color;
          if (field.type === "stripes") {
            context.fillStyle = field.colorMap
              ? shiftColor(baseColor, light ? -130 : 130)
              : toggle
              ? shiftColor(baseColor, 130)
              : shiftColor(baseColor, -130);
          } else {
            context.fillStyle = baseColor;
          }
          context.fillText(
            field.values[i + skippedSamples],
            adjustedStartX + 5,
            topY + rowBar / 2,
            endX - adjustedStartX - 10
          );
        }
      }
      if (field.type === "graph") {
        context.strokeStyle = field.color;
        context.stroke();
      }
    });

    // Render alerts
    command.alerts.forEach((alertsRow, rowIndex) => {
      let topY = graphTop + graphHeight - rowPitch - (command.discreteFields.length + rowIndex) * rowPitch;
      alertsRow.forEach((alert) => {
        let startX = scaleValue(alert.range[0], timeRange, [graphLeft, graphLeft + graphWidth]);
        let endX = scaleValue(alert.range[1], timeRange, [graphLeft, graphLeft + graphWidth]);

        // Draw shape
        let baseColor = "#ffffff";
        let textColor = "#000000";
        switch (alert.type) {
          case "error":
            baseColor = ensureThemeContrast("#ff0000");
            textColor = "#ffeeee";
            break;
          case "warning":
            baseColor = ensureThemeContrast("#ffaa00");
            textColor = "#331100";
            break;
          case "info":
            baseColor = ensureThemeContrast("#0000ff");
            textColor = "#eeeeff";
            break;
        }
        context.fillStyle = baseColor;
        context.fillRect(startX, topY, endX - startX, rowBar);

        // Draw text
        let adjustedStartX = startX < graphLeft ? graphLeft : startX;
        if (endX - adjustedStartX > 10) {
          context.fillStyle = textColor;
          context.fillText(alert.text, adjustedStartX + 5, topY + rowBar / 2, endX - adjustedStartX - 10);
        }
      });
    });

    // Render continuous data
    const xScaler = new ValueScaler(timeRange, [graphLeft, graphLeft + graphWidth]);
    let drawNumericFields = (
      fields: LineGraphRendererCommand_NumericField[],
      yRange: [number, number],
      paths: SteppedPaths[][]
    ) => {
      const yScaler = new ValueScaler(yRange, [graphTop + graphHeightOpen, graphTop]);
      const xScale = graphWidth / (timeRange[1] - timeRange[0]);
      const yScale = -graphHeightOpen / (yRange[1] - yRange[0]);
      paths.length = fields.length;
      fields.forEach((original, fieldIndex) => {
        context.strokeStyle = original.color;
        context.fillStyle = original.color;
        context.lineCap = "round";
        context.lineWidth = original.size === "verybold" ? 6 : original.size === "bold" ? 3 : 1;

        const samples = steppedWindows.get(original);
        if (samples?.count === 0) return;
        if (
          samples?.finite &&
          typeof Path2D === "function" &&
          samples.count >= 50 &&
          xScale <= graphWidth &&
          Math.max(Math.abs(samples.min - yRange[0]), Math.abs(samples.max - yRange[0])) * -yScale < 50_000
        ) {
          if (samples.count <= graphWidth * devicePixelRatio) {
            this.strokeSteppedWindow(
              context,
              samples,
              xScaler,
              yScaler,
              xScale,
              yScale,
              graphLeft + graphWidth,
              devicePixelRatio
            );
          } else {
            this.strokeDenseSteppedWindow(context, samples, xScaler, yScaler, graphLeft + graphWidth, devicePixelRatio);
          }
          return;
        }

        const runs: { timestamps: number[]; values: number[]; hold: boolean }[] = [];
        if (
          // Points retain stock samples (including missing-value breaks).
          original.type === "points" ||
          original.gaps === undefined ||
          // Without gaps or missing values the trace is one held run, drawn without copying it
          (original.gaps.length === 0 && !original.values.some(Number.isNaN))
        ) {
          runs.push({ timestamps: original.timestamps, values: original.values, hold: true });
        } else {
          const prepared = prepareTrace(original.timestamps, original.values, original.gaps);
          let start = 0;
          for (let i = 0; i < prepared.timestamps.length; i++) {
            if (prepared.gapAfter[i] || i === prepared.timestamps.length - 1) {
              runs.push({
                timestamps: prepared.timestamps.slice(start, i + 1),
                values: prepared.values.slice(start, i + 1),
                hold: i === prepared.timestamps.length - 1 && !original.gaps.some((g) => g.t1 > prepared.timestamps[i])
              });
              start = i + 1;
            }
          }
        }
        const fieldPaths = (paths[fieldIndex] ??= []);
        fieldPaths.length = runs.length;
        runs.forEach((run, runIndex) => {
          const field = { ...original, ...run };
          if (!field.timestamps.length) return;
          switch (field.type) {
            case "stepped": {
              context.lineJoin = "round";
              const { timestamps, values } = field;
              // Use the cached path for finite traces at typical live viewport sizes. Dense,
              // fragmented and deeply zoomed views still group samples by device pixel.
              if (
                typeof Path2D === "function" &&
                timestamps.length >= 50 &&
                timestamps.length <= graphWidth * devicePixelRatio &&
                xScale <= graphWidth &&
                values.every((value) => Number.isFinite(value) && Math.abs((value - yRange[0]) * yScale) < 50_000)
              ) {
                const cache = (fieldPaths[runIndex] ??= new SteppedPaths());
                const path = cache.project(timestamps, values, xScaler, yScaler, xScale, yScale);
                if (field.hold) {
                  const y = yScaler.calculate(values[values.length - 1]);
                  path.moveTo(xScaler.calculate(timestamps[timestamps.length - 1]), y);
                  path.lineTo(graphLeft + graphWidth, y);
                }
                context.stroke(path);
                break;
              }
              context.beginPath();
              let x = xScaler.calculate(timestamps[0]);
              let y = yScaler.calculate(values[0]);
              context.moveTo(x, y);
              for (let i = 1; i < timestamps.length; ) {
                x = xScaler.calculate(timestamps[i]);
                const column = Math.floor(x * devicePixelRatio);
                let min = values[i];
                let max = min;
                let last = min;
                i++;
                while (
                  i < timestamps.length &&
                  Math.floor(xScaler.calculate(timestamps[i]) * devicePixelRatio) === column
                ) {
                  last = values[i++];
                  if (last < min) min = last;
                  if (last > max) max = last;
                }
                context.lineTo(x, y);
                const minY = yScaler.calculate(min);
                const maxY = yScaler.calculate(max);
                const nextY = yScaler.calculate(last);
                if (minY !== nextY && minY !== y) context.lineTo(x, minY);
                if (maxY !== nextY && maxY !== y) context.lineTo(x, maxY);
                context.lineTo(x, nextY);
                y = nextY;
              }
              // Keep the last sample through the viewport edge unless the trace ends in a gap.
              const endX = field.hold ? graphLeft + graphWidth : xScaler.calculate(timestamps[timestamps.length - 1]);
              if (endX > x) context.lineTo(endX, y);
              context.stroke();
              break;
            }

            case "smooth": {
              // Samples that land in the same device pixel column draw as one vertical span (lowest,
              // highest, then last value), so a dense live trace costs one segment per column.
              context.beginPath();
              let column = NaN;
              let columnX = 0;
              let minY = 0;
              let maxY = 0;
              let lastY = 0;
              let pending = false;
              const flush = () => {
                if (!pending) return;
                pending = false;
                context.lineTo(columnX, minY);
                context.lineTo(columnX, maxY);
                context.lineTo(columnX, lastY);
              };
              for (let i = 0; i < field.timestamps.length; i++) {
                let x = xScaler.calculate(field.timestamps[i]);
                let y = yScaler.calculate(field.values[i]);
                let pixel = Math.floor(x * devicePixelRatio);
                if (i === 0 || isNaN(field.values[i - 1])) {
                  // NaN marks "no data" (e.g. CAN sentinels): leave a gap instead of bridging it
                  flush();
                  context.moveTo(x, y);
                } else if (pixel === column && !isNaN(y)) {
                  minY = Math.min(minY, y);
                  maxY = Math.max(maxY, y);
                  lastY = y;
                  pending = true;
                  continue;
                } else {
                  flush();
                  context.lineTo(x, y);
                }
                column = isNaN(y) ? NaN : pixel;
                columnX = x;
                minY = maxY = lastY = y;
              }
              flush();
              context.stroke();
              break;
            }

            case "points":
              let deltaX = graphWidth / Math.max(1, field.timestamps.length - 1);
              let radius = clampValue(Math.log(deltaX * 3.0), 1.0, 5.0);
              context.beginPath();
              for (let i = 0; i < field.timestamps.length; i++) {
                let x = xScaler.calculate(field.timestamps[i]);
                let y = yScaler.calculate(field.values[i]);
                context.moveTo(x + radius, y);
                context.arc(x, y, radius, 0, Math.PI * 2);
              }
              context.fill();
              break;
          }
        });
        if (original.type !== "points" && original.gaps?.length) {
          context.save();
          context.strokeStyle = original.color;
          context.lineWidth = 1;
          context.globalAlpha = 0.45;
          context.setLineDash([2, 3]);
          context.beginPath();
          original.gaps.forEach((gap) => {
            if (!Number.isFinite(gap.t1)) return;
            context.moveTo(xScaler.calculate(gap.t0), yScaler.calculate(gap.v0));
            context.lineTo(xScaler.calculate(gap.t1), yScaler.calculate(gap.v1));
          });
          context.stroke();
          context.restore();
        }
      });
    };
    context.save();
    context.beginPath();
    context.rect(graphLeft, graphTop, graphWidth, graphHeightOpen);
    context.clip();
    if (command.priorityAxis === "left") {
      drawNumericFields(command.rightFields, command.rightRange, this.rightSteppedPaths);
      drawNumericFields(command.leftFields, command.leftRange, this.leftSteppedPaths);
    } else {
      drawNumericFields(command.leftFields, command.leftRange, this.leftSteppedPaths);
      drawNumericFields(command.rightFields, command.rightRange, this.rightSteppedPaths);
    }

    context.restore();
    context.setLineDash([]);
    context.globalAlpha = 1;

    // Sector gates on the distance axis (dotted verticals through plot and strip)
    if (!sectorBlocks.length && command.sectorMarks?.length) {
      context.lineWidth = 1;
      context.textAlign = "center";
      context.setLineDash([2, 3]);
      for (const mark of command.sectorMarks) {
        const x = xScaler.calculate(mark.x);
        if (x < graphLeft || x > graphLeft + graphWidth) continue;
        context.globalAlpha = 0.7;
        context.strokeStyle = themeColor("--canvas-muted", light ? "#555" : "#bbb");
        context.beginPath();
        context.moveTo(x, graphTop);
        context.lineTo(x, graphTop + graphHeight);
        context.stroke();
        context.globalAlpha = 1;
        context.fillStyle = axisInk;
        context.fillText(mark.label, x, graphTop + graphHeight + 28);
      }
      context.setLineDash([]);
    }
    if (command.deltaStrip) {
      const top = graphTop + graphHeightOpen + stripGap;
      const bottom = top + stripHeight;
      const strip = command.deltaStrip;
      const yScaler = new ValueScaler(strip.range, [bottom, top]);
      context.globalAlpha = 1;
      context.lineWidth = 1;
      context.strokeStyle = light ? "#8886" : "#8888";
      context.strokeRect(graphLeft + 0.5, top + 0.5, graphWidth - 1, bottom - top - 1);
      const zero = yScaler.calculate(0);
      if (zero > top && zero < bottom) {
        context.setLineDash([4, 3]);
        context.beginPath();
        context.moveTo(graphLeft, zero);
        context.lineTo(graphLeft + graphWidth, zero);
        context.stroke();
        context.setLineDash([]);
      }
      context.save();
      context.beginPath();
      context.rect(graphLeft, top, graphWidth, bottom - top);
      context.clip();
      strip.fields.forEach((field) => {
        context.strokeStyle = field.color;
        context.lineWidth = 1;
        context.beginPath();
        for (let i = 0; i < field.timestamps.length; i++) {
          const x = xScaler.calculate(field.timestamps[i]),
            y = yScaler.calculate(field.values[i]);
          if (i === 0 || isNaN(field.values[i - 1])) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.stroke();
      });
      context.restore();
      context.fillStyle = axisInk;
      context.textAlign = "left";
      context.fillText(strip.title, graphLeft + 6, top - 6);
      if (strip.readout?.length) {
        // Per-lap ΔT at the cursor, right-aligned on the title row above the strip
        context.textAlign = "right";
        let rx = graphLeft + graphWidth - 2;
        for (let i = strip.readout.length - 1; i >= 0; i--) {
          context.fillStyle = strip.readout[i].color;
          context.fillText(strip.readout[i].text, rx, top - 6);
          rx -= context.measureText(strip.readout[i].text).width + 12;
        }
      }
    }

    // Update hovered time based on graph layout
    if (this.lastCursorX === null || this.lastCursorX < graphLeft || this.lastCursorX > graphLeft + graphWidth) {
      if (!this.didClearHoveredTime) {
        window.selection.setHoveredTime(null);
        this.didClearHoveredTime = true;
      }
    } else {
      let hoveredTime = scaleValue(this.lastCursorX, [graphLeft, graphLeft + graphWidth], command.timeRange);
      let nearestDiscreteBorder = discreteBorders.reduce((prev, border) => {
        if (Math.abs(hoveredTime - border) < Math.abs(hoveredTime - prev)) {
          return border;
        } else {
          return prev;
        }
      }, Infinity);
      if (isFinite(nearestDiscreteBorder)) {
        let nearestDiscreteBorderX = scaleValue(nearestDiscreteBorder, command.timeRange, [
          graphLeft,
          graphLeft + graphWidth
        ]);
        if (Math.abs(nearestDiscreteBorderX - this.lastCursorX) < 5) {
          hoveredTime = nearestDiscreteBorder;
        }
      }
      window.selection.setHoveredTime(
        command.lapTimeline ? interpolate(command.lapTimeline.x, command.lapTimeline.time, hoveredTime) : hoveredTime
      );
      this.didClearHoveredTime = false;
      command.hoveredTime = hoveredTime;
    }

    // Draw grab zoom range
    if (command.grabZoomRange !== null) {
      let startX = scaleValue(command.grabZoomRange[0], command.timeRange, [graphLeft, graphLeft + graphWidth]);
      let endX = scaleValue(command.grabZoomRange[1], command.timeRange, [graphLeft, graphLeft + graphWidth]);

      context.globalAlpha = 0.25;
      context.fillStyle = "yellow";
      context.fillRect(startX, graphTop, endX - startX, graphHeight);
      context.globalAlpha = 1;
    }

    // Use similar logic as main axes but with an extra decimal point of precision to format the popup timestamps
    let formatMarkedTimestampText = (time: number, isDelta: boolean = false): string => {
      let displayTime = isDelta ? time : time + displayOffset;
      let fractionDigits = Math.max(0, -Math.floor(Math.log10(timeStepSize / 10)));
      let text = displayTime.toFixed(fractionDigits) + (command.xUnit ?? "s");
      return text;
    };

    // Write formatted timestamp popups to graph view
    let writeCenteredTime = (text: string, x: number, alpha: number, drawRect: boolean) => {
      context.globalAlpha = alpha;
      context.strokeStyle = cursorInk;
      context.fillStyle = axisInk;
      let textSize = context.measureText(text);
      context.clearRect(
        x - textSize.actualBoundingBoxLeft - 5,
        graphTop,
        textSize.width + 10,
        textSize.actualBoundingBoxDescent + 10
      );
      if (drawRect) {
        context.strokeRect(
          x - textSize.actualBoundingBoxLeft - 5,
          graphTop,
          textSize.width + 10,
          textSize.actualBoundingBoxDescent + 10
        );
      }

      context.fillText(text, x, graphTop + 5);
      context.globalAlpha = 1;
    };

    // Draw a vertical dotted line at the time
    let markTime = (time: number, alpha: number) => {
      if (time >= timeRange[0] && time <= timeRange[1]) {
        context.globalAlpha = alpha;
        context.lineWidth = (isMobile || outdoor) && alpha === 1 ? 2 : 1;
        context.setLineDash([5, 5]);
        context.strokeStyle = cursorInk;
        context.fillStyle = axisInk;

        let x = scaleValue(time, timeRange, [graphLeft, graphLeft + graphWidth]);
        context.beginPath();
        context.moveTo(x, graphTop);
        context.lineTo(x, graphTop + graphHeight);
        context.stroke();
        context.setLineDash([]);
        context.globalAlpha = 1;
      }
    };

    // Render selected times
    context.textBaseline = "top";
    context.textAlign = "center";
    let selectedX =
      command.selectedTime === null
        ? null
        : scaleValue(command.selectedTime, timeRange, [graphLeft, graphLeft + graphWidth]);
    let hoveredX =
      command.hoveredTime === null
        ? null
        : scaleValue(command.hoveredTime, timeRange, [graphLeft, graphLeft + graphWidth]);
    let selectedText = command.selectedTime === null ? null : formatMarkedTimestampText(command.selectedTime);
    let hoveredText = command.hoveredTime === null ? null : formatMarkedTimestampText(command.hoveredTime);
    if (measurementPoints) {
      measurementPoints.forEach((time, index) => {
        if (time < timeRange[0] || time > timeRange[1]) return;
        markTime(time, 1);
        const x = scaleValue(time, timeRange, [graphLeft, graphLeft + graphWidth]);
        writeCenteredTime(index === 0 ? "A" : "B", clampValue(x, graphLeft + 10, graphLeft + graphWidth - 10), 1, true);
      });
    }
    if (!measurementPoints && command.hoveredTime !== null) markTime(command.hoveredTime, 0.35);
    if (
      !measurementPoints &&
      (command.selectionMode === SelectionMode.Static || command.selectionMode === SelectionMode.Playback)
    ) {
      // There is a valid selected time
      command.selectedTime = command.selectedTime as number;
      selectedX = selectedX as number;
      selectedText = selectedText as string;
      markTime(command.selectedTime!, 1);
      if (command.hoveredTime !== null && command.hoveredTime !== command.selectedTime) {
        // Write both selected and hovered time, figure out layout
        command.hoveredTime = command.hoveredTime as number;
        hoveredX = hoveredX as number;
        hoveredText = hoveredText as string;

        let deltaText = "\u0394" + formatMarkedTimestampText(command.hoveredTime - command.selectedTime, true);
        let xSpace = clampValue(selectedX, graphLeft, graphLeft + graphWidth) - hoveredX;
        let textHalfWidths =
          (context.measureText(selectedText).width + 10) / 2 + (context.measureText(hoveredText).width + 10) / 2 + 4;
        let deltaTextMetrics = context.measureText(deltaText);
        let deltaWidth = deltaTextMetrics.width + 10 + 4;
        let offsetAmount = textHalfWidths - Math.abs(xSpace);
        let doesDeltaFit = deltaWidth <= Math.abs(xSpace);
        if (doesDeltaFit) {
          // Enough space for delta text
          offsetAmount = textHalfWidths + deltaWidth - Math.abs(xSpace);

          // Draw connecting line between two cursors, overlapping parts will be automatically cleared
          let centerY = (deltaTextMetrics.actualBoundingBoxDescent + 10) / 2 + graphTop;
          context.globalAlpha = 0.35;
          context.lineWidth = 1;
          context.setLineDash([]);
          context.strokeStyle = cursorInk;
          context.beginPath();
          context.moveTo(selectedX, centerY);
          context.lineTo(hoveredX, centerY);
          context.stroke();
          context.globalAlpha = 1;

          // Draw delta text
          let deltaX = (selectedX + hoveredX) / 2;
          if (command.selectedTime < timeRange[0]) {
            deltaX = Math.max(deltaX, graphLeft + deltaWidth / 2 - 2);
          } else if (command.selectedTime > timeRange[1]) {
            deltaX = Math.min(deltaX, graphLeft + graphWidth - deltaWidth / 2 + 2);
          }
          writeCenteredTime(deltaText, deltaX, 0.35, false);
        }
        if (offsetAmount > 0) {
          selectedX = selectedX + (offsetAmount / 2) * (selectedX < hoveredX ? -1 : 1);
          hoveredX = hoveredX - (offsetAmount / 2) * (selectedX < hoveredX ? -1 : 1);
        }
        writeCenteredTime(selectedText, selectedX, 1, true);
        writeCenteredTime(hoveredText, hoveredX, 0.35, true);
      } else {
        // No valid hovered time, only write selected time
        writeCenteredTime(selectedText, selectedX, 1, true);
      }
    } else if (!measurementPoints && command.hoveredTime !== null) {
      // No valid selected time, only write hovered time
      writeCenteredTime(hoveredText!, hoveredX!, 0.35, true);
    }
    this.lastHoveredTime =
      command.hoveredTime === null
        ? null
        : command.lapTimeline
        ? interpolate(command.lapTimeline.x, command.lapTimeline.time, command.hoveredTime)
        : command.hoveredTime;

    // Clear overflow & draw graph outline
    context.lineWidth = 1;
    context.strokeStyle = axisEdge;
    context.clearRect(0, 0, width, graphTop);
    context.clearRect(0, graphTop + graphHeight, width, height - graphTop - graphHeight);
    context.clearRect(0, graphTop, graphLeft, graphHeight);
    context.clearRect(graphLeft + graphWidth, graphTop, width - graphLeft - graphWidth, graphHeight);
    context.strokeRect(graphLeft, graphTop, graphWidth, graphHeight);

    // Labels outside the plot must be painted after clearing overflow.
    this.sectorBarHits = undefined;
    if (command.sectorBar && sectorBlocks.length) {
      this.sectorBarHits = { top: barTop, bottom: barTop + SECTOR_BAR, lap: command.sectorBar.lap, blocks: [] };
      context.textAlign = "center";
      context.textBaseline = "middle";
      sectorBlocks.forEach((block, i) => {
        const x0 = sectorX(block.start),
          x1 = sectorX(block.end);
        if (x1 - x0 < 1) return;
        this.sectorBarHits!.blocks.push({ ...block, x0, x1 });
        context.fillStyle = light ? (i % 2 ? "#cfcfcf" : "#e6e6e6") : i % 2 ? "#5a5a5a" : "#404040";
        context.fillRect(x0, barTop, x1 - x0, SECTOR_BAR);
        if (x1 - x0 > 16) {
          context.fillStyle = axisInk;
          context.fillText(block.label, (x0 + x1) / 2, barTop + SECTOR_BAR / 2, x1 - x0 - 4);
        }
      });
    }
    if (command.deltaStrip) {
      const top = graphTop + graphHeightOpen + stripGap;
      const strip = command.deltaStrip;
      context.globalAlpha = 1;
      context.fillStyle = axisInk;
      context.strokeStyle = axisEdge;
      context.textAlign = "right";
      context.textBaseline = "middle";
      let lastY = -Infinity;
      const ticks = niceTicks(strip.range[0], strip.range[1], Math.max(2, Math.floor(stripHeight / 16)));
      for (const tick of ticks) {
        const y = scaleValue(tick, strip.range, [top + stripHeight, top]);
        if (y < top + 5 || y > top + stripHeight - 5 || Math.abs(y - lastY) < 12) continue;
        lastY = y;
        context.fillText(cleanFloat(tick).toString(), graphLeft - 10, y);
        context.beginPath();
        context.moveTo(graphLeft, y);
        context.lineTo(graphLeft - 5, y);
        context.stroke();
        if (tick !== 0) {
          context.globalAlpha = 0.1;
          context.beginPath();
          context.moveTo(graphLeft, y);
          context.lineTo(graphLeft + graphWidth, y);
          context.stroke();
          context.globalAlpha = 1;
        }
      }
      // Zero line label inside the strip, at the right end
      const zeroY = scaleValue(0, strip.range, [top + stripHeight, top]);
      if (strip.referenceLabel && zeroY > top && zeroY < top + stripHeight) {
        context.textAlign = "right";
        context.textBaseline = "bottom";
        context.globalAlpha = 0.8;
        context.fillText("0 = " + strip.referenceLabel, graphLeft + graphWidth - 4, zeroY - 2);
        context.globalAlpha = 1;
        context.textBaseline = "middle";
      }
    }

    // Render Y axes
    context.lineWidth = 1;
    context.strokeStyle = axisEdge;
    context.fillStyle = axisInk;
    context.textBaseline = "middle";

    const horizontalGuides: number[] = [];
    const insideLabels: { y: number; text: string }[] = [];
    const insideLabelHeight = 14;
    const drawYAxis = (side: "left" | "right", stepSize: number) => {
      const left = side === "left";
      const range = left ? command.leftRange : command.rightRange;
      const x = left ? graphLeft : graphLeft + graphWidth;
      const direction = left ? -1 : 1;
      const units = left ? command.leftUnits : command.rightUnits;
      const filter = left ? command.leftFilter : command.rightFilter;
      const scaler = new ValueScaler(range, [graphTop + graphHeightOpen, graphTop]);
      context.textAlign = left ? "right" : "left";
      context.beginPath();
      let value = Math.floor(range[1] / stepSize) * stepSize;
      for (let tick = 0; tick < 100; tick++, value -= stepSize) {
        const y = scaler.calculate(value);
        if (y > graphTop + graphHeightOpen) break;
        if (Math.abs(value) < this.MAX_DECIMAL_VALUE || value % 1 === 0) {
          const text = this.getAxisValueText(value, units, filter);
          if (isMobile && left) {
            if (y >= graphTop + insideLabelHeight / 2 && y <= graphTop + graphHeightOpen - insideLabelHeight / 2) {
              insideLabels.push({ y, text });
            }
          } else {
            context.fillText(text, x + direction * axisLabelOffset, y);
          }
          context.moveTo(x, y);
          context.lineTo(x + (isMobile && left ? 5 : direction * 5), y);
        }
        if (side === command.priorityAxis) horizontalGuides.push(y);
      }
      context.stroke();
    };
    context.globalAlpha = 1;
    if (showLeftAxis) drawYAxis("left", leftStepSize);
    if (command.showRightAxis) drawYAxis("right", rightStepSize);
    if (horizontalGuides.length) {
      context.globalAlpha = outdoor ? 0.42 : 0.1;
      context.beginPath();
      for (const y of horizontalGuides) {
        context.moveTo(graphLeft, y);
        context.lineTo(graphLeft + graphWidth, y);
      }
      context.stroke();
    }

    context.globalAlpha = 1;
    context.fillStyle = axisInk;
    context.textAlign = "center";
    for (const mark of sectorBlocks.length ? [] : command.sectorMarks ?? []) {
      const x = xScaler.calculate(mark.x);
      if (x >= graphLeft && x <= graphLeft + graphWidth) context.fillText(mark.label, x, graphTop + graphHeight + 29);
    }
    const titleY = compactWidth ? 11 : 15;
    context.textAlign = "left";
    context.fillText(command.leftTitle ?? "", graphLeft, titleY);
    context.textAlign = "right";
    context.fillText(command.rightTitle ?? "", graphLeft + graphWidth, titleY);
    if (command.lapLabels?.length) {
      // One row per lap above the plot: label on the left, value at the cursor on the right
      context.textBaseline = "middle";
      command.lapLabels.forEach((label, i) => {
        const y = 32 + LEGEND_ROW * i + LEGEND_ROW / 2;
        context.fillStyle = label.color;
        context.textAlign = "left";
        context.fillText(label.text, graphLeft, y);
        const value = command.lapValues?.[i];
        if (value) {
          context.textAlign = "right";
          context.fillText(value, graphLeft + graphWidth, y);
        }
      });
      context.fillStyle = axisInk;
    }
    // Render x axis
    context.textAlign = "center";
    let stepPos = Math.ceil(cleanFloat(displayTimeRange[0] / timeStepSize)) * timeStepSize;
    let iterCount = 0;
    const verticalGuides: number[] = [];
    context.beginPath();
    while (iterCount++ < 100) {
      let x = scaleValue(stepPos, displayTimeRange, [graphLeft, graphLeft + graphWidth]);

      // Clean up final x (scroll can cause rounding problems)
      if (x - graphLeft - graphWidth > 1) {
        break;
      } else if (x - graphLeft - graphWidth > 0) {
        x = graphLeft + graphWidth;
      }

      let text = cleanFloat(stepPos).toString() + (command.xUnit ?? "s");

      const halfWidth = isMobile ? context.measureText(text).width / 2 : 0;
      const labelX = isMobile ? clampValue(x, halfWidth + 1, width - halfWidth - 1) : x;
      context.fillText(text, labelX, graphTop + graphHeight + 15);
      context.moveTo(x, graphTop + graphHeight);
      context.lineTo(x, graphTop + graphHeight + 5);
      verticalGuides.push(x);
      stepPos += timeStepSize;
    }
    context.stroke();
    context.globalAlpha = 0.1;
    context.beginPath();
    for (const x of verticalGuides) {
      context.moveTo(x, graphTop);
      context.lineTo(x, graphTop + graphHeight);
    }
    context.stroke();
    if (insideLabels.length) {
      // Keep each inset label legible where a trace or a guide crosses it.
      const x = graphLeft + 7;
      context.globalAlpha = 1;
      context.textAlign = "left";
      for (const { y, text } of insideLabels) {
        context.fillStyle = themeColor("--canvas-background", light ? "#fff" : "#222");
        context.fillRect(x - 2, y - insideLabelHeight / 2, context.measureText(text).width + 4, insideLabelHeight);
        context.fillStyle = axisInk;
        context.fillText(text, x, y);
      }
    }
  }

  saveState(): unknown {
    return null;
  }

  restoreState(state: unknown): void {}
}

export type LineGraphRendererCommand = {
  /** Changes when the controller rebuilds graph data, even if the sample counts stay the same. */
  dataRevision?: string;
  message?: string;
  lapMode?: string;
  leftTitle?: string;
  rightTitle?: string;
  xUnit?: "s" | "m";
  lapTimeline?: { x: number[]; time: number[] };
  lapLabels?: { text: string; color: string }[];
  /** Sector gate markers on the x axis (x in axis units). */
  sectorMarks?: { x: number; label: string }[];
  /** Lap distance mode: one block per sector of the reference lap, in axis units. */
  sectorBar?: { lap: number; blocks: { start: number; end: number; label: string }[] };
  /** Lap mode: ΔT drawn in its own strip under the overlay. */
  deltaStrip?: {
    fields: LineGraphRendererCommand_NumericField[];
    range: [number, number];
    title: string;
    referenceLabel?: string;
    /** ΔT of each lap at the cursor. */
    readout?: { text: string; color: string }[];
  };
  /** Per-lap value(s) at the cursor, aligned with lapLabels. */
  lapValues?: string[];
  timeRange: [number, number];
  displayOffset: number;
  selectionMode: SelectionMode;
  selectedTime: number | null;
  hoveredTime: number | null;
  grabZoomRange: [number, number] | null;

  leftRange: [number, number];
  rightRange: [number, number];
  showLeftAxis: boolean;
  showRightAxis: boolean;
  leftUnits: Units.UnitConfig | null;
  rightUnits: Units.UnitConfig | null;
  leftFilter: LineGraphFilter;
  rightFilter: LineGraphFilter;
  priorityAxis: "left" | "right";
  leftFields: LineGraphRendererCommand_NumericField[];
  rightFields: LineGraphRendererCommand_NumericField[];
  discreteFields: LineGraphRendererCommand_DiscreteField[];
  alerts: LineGraphRendererCommand_AlertSet;
};

export type LineGraphRendererCommand_NumericField = {
  gaps?: TraceGap[];
  timestamps: number[];
  values: number[];
  color: string;
  type: "smooth" | "stepped" | "points";
  size: "normal" | "bold" | "verybold";
};

export type LineGraphRendererCommand_DiscreteField = {
  timestamps: number[];
  values: string[];
  color: string;
  colorMap?: { [key: string]: string };
  type: "stripes" | "graph";
  toggleReference: boolean;
};

export type LineGraphRendererCommand_AlertSet = LineGraphRendererCommand_Alert[][];

export type LineGraphRendererCommand_Alert = {
  type: "error" | "warning" | "info";
  text: string;
  range: [number, number];
};
