// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { hex, hsl } from "color-convert";
import { SourceListOptionValueConfig } from "./SourceListConfig";

export const GraphColors: SourceListOptionValueConfig[] = [
  { key: "#2b66a2", display: "Blue" },
  { key: "#e5b31b", display: "Gold" },
  { key: "#af2437", display: "Red" },
  { key: "#80588e", display: "Purple" },
  { key: "#e48b32", display: "Orange" },
  { key: "#c0b487", display: "Tan" },
  { key: "#858584", display: "Gray" },
  { key: "#3b875a", display: "Green" },
  { key: "#d993aa", display: "Pink" },
  { key: "#5f4528", display: "Brown" }
];

export const NeonColors: SourceListOptionValueConfig[] = [
  { key: "#00ff00", display: "Green" },
  { key: "#ff0000", display: "Red" },
  { key: "#0000ff", display: "Blue" },
  { key: "#ff8c00", display: "Orange" },
  { key: "#00ffff", display: "Cyan" },
  { key: "#ffff00", display: "Yellow" },
  { key: "#ff00ff", display: "Magenta" }
];

export const NeonColors_RedStart: SourceListOptionValueConfig[] = [
  { key: "#ff0000", display: "Red" },
  { key: "#0000ff", display: "Blue" },
  { key: "#00ff00", display: "Green" },
  { key: "#ff8c00", display: "Orange" },
  { key: "#00ffff", display: "Cyan" },
  { key: "#ffff00", display: "Yellow" },
  { key: "#ff00ff", display: "Magenta" }
];

const DARK_MIN_LIGHTNESS = 65;
const LIGHT_MAX_LIGHTNESS = 45;

/**
 * Adjusts color brightness to ensure contrast with the background based on the application theme.
 *
 * @param color The hex color in the format "#??????"
 * @param darkMode Whether the application is in dark mode (optional)
 * @returns The adjusted hex color in the same format
 */
export function ensureThemeContrast(color: string, darkMode?: boolean): string {
  if (darkMode === undefined) {
    darkMode = window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  let hslVal = hex.hsl(color.slice(1));
  if (darkMode) {
    hslVal[2] = Math.max(hslVal[2], DARK_MIN_LIGHTNESS);
  } else {
    hslVal[2] = Math.min(hslVal[2], LIGHT_MAX_LIGHTNESS);
  }
  return "#" + hsl.hex(hslVal);
}

export const PHONE_GRAPH_PALETTE = {
  light: { background: "#f5f2ea", ink: "#182332", edge: "#79786e", cursor: "#005d7c" },
  dark: { background: "#343e49", ink: "#f5f8fb", edge: "#8d9cab", cursor: "#9bdffc" }
};

const chartColors = { dark: new Map<string, string>(), light: new Map<string, string>() };

function luminance(color: string): number {
  const [r, g, b] = hex.rgb(color).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Use the lower-contrast surface in each palette so traces and their source-list icons agree.
const chartBackground = { dark: luminance("424e5b"), light: luminance(PHONE_GRAPH_PALETTE.light.background) };

/** Keeps graph traces discernible on Slate Dark and Daylight. */
export function ensureChartContrast(color: string, dark: boolean): string {
  const theme = dark ? "dark" : "light";
  const cache = chartColors[theme];
  const cached = cache.get(color);
  if (cached !== undefined) return cached;

  const adjusted = hex.hsl(ensureThemeContrast(color, dark).slice(1));
  const background = chartBackground[theme] + 0.05;
  const minimumContrast = 3.5;
  let result = hsl.hex(adjusted);
  while (adjusted[2] > 0 && adjusted[2] < 100) {
    const foreground = luminance(result) + 0.05;
    if ((dark ? foreground / background : background / foreground) >= minimumContrast) break;
    adjusted[2] += dark ? 1 : -1;
    result = hsl.hex(adjusted);
  }
  const hexColor = "#" + result;
  cache.set(color, hexColor);
  return hexColor;
}
