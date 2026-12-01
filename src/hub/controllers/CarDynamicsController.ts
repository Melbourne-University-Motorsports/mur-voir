// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Ported from the upstream SwerveController. The settings and orientation controls are stock; the
// sources are one numeric field per measured signal instead of swerve structs.

import { NeonColors_RedStart } from "../../shared/Colors";
import { SourceListState } from "../../shared/SourceListConfig";
import { CarDynamicsRendererCommand } from "../../shared/renderers/CarDynamicsRenderer";
import { Orientation } from "../../shared/renderers/Field2dRenderer";
import { Units } from "../../shared/units";
import { clampValue, createUUID } from "../../shared/util";
import LayoutStore from "../LayoutStore";
import SourceList from "../SourceList";
import CarDynamicsController_Config from "./CarDynamicsController_Config";
import { numberPreview, sourceNumberAt } from "./DbcFields";
import TabController, { setupKeyboardControls } from "./TabController";

/** Acceleration at the edge of the g circle */
const G_CIRCLE_FULL_SCALE = 2;

export default class CarDynamicsController implements TabController {
  UUID = createUUID();

  // Last valid values of the tab settings, so unfinished input text never reaches a command or layout.
  // Wheel radius and steering ratio are the car profile's, shared with every tab.
  private damperRange = 50;
  private syncedVersion = -1;
  private unsubscribe = () => {};
  private DAMPER_RANGE: HTMLInputElement;
  private MAX_SPEED: HTMLInputElement;
  private WHEEL_RADIUS: HTMLInputElement;
  private STEERING_RATIO: HTMLInputElement;
  private SIZE_X: HTMLInputElement;
  private SIZE_Y: HTMLInputElement;
  private ORIENTATION_SWITCHER: HTMLElement;

  private sourceList: SourceList;
  private orientation = Orientation.DEG_90;

  constructor(
    root: HTMLElement,
    private layout = new LayoutStore()
  ) {
    this.sourceList = new SourceList(
      root.firstElementChild as HTMLElement,
      CarDynamicsController_Config,
      [],
      undefined,
      numberPreview
    );
    let settings = root.getElementsByClassName("car-dynamics-settings")[0] as HTMLElement;
    this.DAMPER_RANGE = settings.getElementsByClassName("damper-range")[0] as HTMLInputElement;
    this.MAX_SPEED = settings.getElementsByClassName("max-speed")[0] as HTMLInputElement;
    this.WHEEL_RADIUS = settings.getElementsByClassName("wheel-radius")[0] as HTMLInputElement;
    this.STEERING_RATIO = settings.getElementsByClassName("steering-ratio")[0] as HTMLInputElement;
    this.SIZE_X = settings.getElementsByClassName("size-x")[0] as HTMLInputElement;
    this.SIZE_Y = settings.getElementsByClassName("size-y")[0] as HTMLInputElement;
    this.ORIENTATION_SWITCHER = settings.getElementsByClassName("orientation-switcher")[0] as HTMLElement;

    // Enforce ranges
    this.damperRange = Number(this.DAMPER_RANGE.value);
    this.syncInputs(true);
    this.unsubscribe = layout.subscribe(() => this.syncInputs());
    this.DAMPER_RANGE.addEventListener("change", () => {
      if (!Number.isFinite(Number(this.DAMPER_RANGE.value)) || Number(this.DAMPER_RANGE.value) <= 0)
        this.DAMPER_RANGE.value = this.damperRange.toString();
      else this.damperRange = Number(this.DAMPER_RANGE.value);
    });
    this.WHEEL_RADIUS.addEventListener("change", () => {
      this.layout.setCar({ wheelRadius: Number(this.WHEEL_RADIUS.value) });
      this.syncInputs(true);
    });
    this.MAX_SPEED.addEventListener("change", () => {
      if (!Number.isFinite(Number(this.MAX_SPEED.value)) || Number(this.MAX_SPEED.value) <= 0)
        this.MAX_SPEED.value = "0.1";
    });
    this.STEERING_RATIO.addEventListener("change", () => {
      this.layout.setCar({ steeringRatio: Number(this.STEERING_RATIO.value) });
      this.syncInputs(true);
    });
    this.SIZE_X.addEventListener("change", () => {
      if (!Number.isFinite(Number(this.SIZE_X.value)) || Number(this.SIZE_X.value) <= 0) this.SIZE_X.value = "0.1";
    });
    this.SIZE_Y.addEventListener("change", () => {
      if (!Number.isFinite(Number(this.SIZE_Y.value)) || Number(this.SIZE_Y.value) <= 0) this.SIZE_Y.value = "0.1";
    });

    // Orientation controls
    setupKeyboardControls(this.ORIENTATION_SWITCHER.children[0] as HTMLElement);
    this.ORIENTATION_SWITCHER.children[0].addEventListener("click", () => {
      this.orientation++;
      if (this.orientation > 3) this.orientation = 0;
    });
    setupKeyboardControls(this.ORIENTATION_SWITCHER.children[1] as HTMLElement);
    this.ORIENTATION_SWITCHER.children[1].addEventListener("click", () => {
      this.orientation--;
      if (this.orientation < 0) this.orientation = 3;
    });
  }

  /** Shows the car profile, including edits made in another tab. An input being typed in keeps its text. */
  private syncInputs(edited = false) {
    if (!edited && this.syncedVersion === this.layout.version) return;
    const car = this.layout.getCar();
    let typing = false;
    for (const [input, value] of [
      [this.WHEEL_RADIUS, car.wheelRadius],
      [this.STEERING_RATIO, car.steeringRatio]
    ] as const) {
      if (edited || document.activeElement !== input) input.value = value.toString();
      else typing = true;
    }
    if (!typing) this.syncedVersion = this.layout.version;
  }

  dispose() {
    this.sourceList.stop();
    this.unsubscribe();
  }

  saveState(): unknown {
    return {
      sources: this.sourceList.getState(),
      maxSpeed: Number(this.MAX_SPEED.value),
      damperRange: this.damperRange,
      sizeX: Number(this.SIZE_X.value),
      sizeY: Number(this.SIZE_Y.value),
      orientation: this.orientation
    };
  }

  restoreState(state: unknown): void {
    if (typeof state !== "object" || state === null) return;

    if (!("damperRange" in state)) this.DAMPER_RANGE.value = "50";
    if (
      "damperRange" in state &&
      typeof state.damperRange === "number" &&
      Number.isFinite(state.damperRange) &&
      state.damperRange > 0
    ) {
      this.DAMPER_RANGE.value = state.damperRange.toString();
    }
    this.damperRange = Number(this.DAMPER_RANGE.value);
    if ("sources" in state) {
      this.sourceList.setState(state.sources as SourceListState);
    }
    if (
      "maxSpeed" in state &&
      typeof state.maxSpeed === "number" &&
      Number.isFinite(state.maxSpeed) &&
      state.maxSpeed > 0
    ) {
      this.MAX_SPEED.value = state.maxSpeed.toString();
    }
    // Wheel radius and steering ratio are the layout's, which restores before the tabs.
    this.syncInputs(true);
    if ("sizeX" in state && typeof state.sizeX === "number" && Number.isFinite(state.sizeX) && state.sizeX > 0) {
      this.SIZE_X.value = state.sizeX.toString();
    }
    if ("sizeY" in state && typeof state.sizeY === "number" && Number.isFinite(state.sizeY) && state.sizeY > 0) {
      this.SIZE_Y.value = state.sizeY.toString();
    }
    if (
      "orientation" in state &&
      (state.orientation === Orientation.DEG_0 ||
        state.orientation === Orientation.DEG_90 ||
        state.orientation === Orientation.DEG_180 ||
        state.orientation === Orientation.DEG_270)
    ) {
      this.orientation = state.orientation;
    }
  }

  refresh(): void {
    this.sourceList.refresh();
    this.syncInputs();
  }

  newAssets(): void {}

  getActiveFields(): string[] {
    return this.sourceList.getActiveFields();
  }

  showTimeline(): boolean {
    return true;
  }

  getCommand(): CarDynamicsRendererCommand {
    this.syncInputs();
    const car = this.layout.getCar();
    let time = window.selection.getRenderTime();
    if (time === null) time = window.log.getTimestampRange()[1];

    let sources = this.sourceList.getState();
    let read = (slot: string, unit: string) => sourceNumberAt(sources, slot, time!, unit);

    // The front wheels turn by the road wheel angle. The rear wheels have no measurements, so the
    // renderer draws only their outlines.
    let steering = read("steering", "degrees");
    // Angular wheel speed needs a physical radius before normalizing against km/h.
    let wheelSpeed = (slot: string) => {
      const key = sources.find((source) => source.type === slot && source.visible)?.logKey;
      const unit = key === undefined ? null : window.log.getUnit(key);
      if (unit !== null && Units.GROUP_BY_UNIT[unit] === Units.GROUP_BY_UNIT["radians/second"]) {
        const angular = read(slot, "radians/second");
        return angular === null ? null : Units.convert(angular * car.wheelRadius, "meters/second", "kilometers/hour");
      }
      return read(slot, "kilometers/hour");
    };
    let speedFL = wheelSpeed("speedFL");
    let speedFR = wheelSpeed("speedFR");
    let moduleVelocities: CarDynamicsRendererCommand["moduleVelocities"] = [];
    if (steering !== null || speedFL !== null || speedFR !== null) {
      let roadWheelAngle = steering === null ? null : ((steering / car.steeringRatio) * Math.PI) / 180;
      let normalize = (speed: number | null) =>
        speed === null ? null : clampValue(speed / Number(this.MAX_SPEED.value), -1, 1);
      moduleVelocities.push({
        values: [
          { velocity: normalize(speedFL), angle: roadWheelAngle },
          { velocity: normalize(speedFR), angle: roadWheelAngle }
        ],
        color: NeonColors_RedStart[0].key
      });
    }

    // Yaw rate is drawn as the stock angular speed arc
    let yawRate = read("yawRate", "radians/second");
    let robotVelocities: CarDynamicsRendererCommand["robotVelocities"] = [];
    if (yawRate !== null) {
      robotVelocities.push({ value: { vx: 0, vy: 0, omega: yawRate }, color: NeonColors_RedStart[1].key });
    }

    // Acceleration scaled to the g circle. Values with no known unit are taken as m/s², the DBC unit.
    let accelX = read("accelX", "meters/second²");
    let accelY = read("accelY", "meters/second²");
    let accel: CarDynamicsRendererCommand["accel"] = null;
    if (accelX !== null && accelY !== null) {
      let x = Units.convert(accelX, "meters/second²", "standard gravity") / G_CIRCLE_FULL_SCALE;
      let y = Units.convert(accelY, "meters/second²", "standard gravity") / G_CIRCLE_FULL_SCALE;
      let length = Math.hypot(x, y);
      if (length > 1) {
        x /= length;
        y /= length;
      }
      accel = { x: x, y: y, fullScale: G_CIRCLE_FULL_SCALE };
    }

    return {
      rotation: this.orientation * (Math.PI / 2),
      frameAspectRatio: Number(this.SIZE_Y.value) / Number(this.SIZE_X.value),
      moduleVelocities: moduleVelocities,
      robotVelocities: robotVelocities,
      accel: accel,
      damperRange: this.damperRange,
      dampers: ["shockFL", "shockFR", "shockRL", "shockRR"].map((slot) => read(slot, "millimeters"))
    };
  }
}
