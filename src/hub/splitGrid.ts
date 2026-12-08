// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type { GridPosition, GridState } from "../shared/HubState";

export type Side = "left" | "top" | "right" | "bottom";
export type Area = { w: number; h: number };
export type View = { id: string; type?: number | string };
export type GridView = View & { col: number; row: number; colSpan: number; rowSpan: number };
export type Grid = { columns: number[]; rows: number[]; views: GridView[] };

export const LIMITS = { views: 6, columns: 3, rows: 3, minWidth: 200, minHeight: 140 };
const SIDES = ["left", "top", "right", "bottom"] as const;
const COLUMNS = { start: "col", span: "colSpan", sizes: "columns" } as const;
const ROWS = { start: "row", span: "rowSpan", sizes: "rows" } as const;
type Axis = typeof COLUMNS | typeof ROWS;
type Refusal = "Up to 6 views" | "Up to 3 columns" | "Up to 3 rows" | "Window too small";

type Placement = { grid: Grid; how: "cut" | "line" | "borrow" | "edge" | "swap"; from?: string[] };
type Operation =
  | { kind: "split"; targetId: string; side: Side; view: View; movedId?: string }
  | { kind: "edge"; side: Side; view: View; movedId?: string }
  | { kind: "swap"; targetId: string; movedId: string };

function axes(side: Side): [Axis, Axis] {
  return side === "left" || side === "right" ? [COLUMNS, ROWS] : [ROWS, COLUMNS];
}

function startsBefore(side: Side): boolean {
  return side === "left" || side === "top";
}

function copy(grid: Grid): Grid {
  return { columns: [...grid.columns], rows: [...grid.rows], views: grid.views.map((view) => ({ ...view })) };
}

function sum(sizes: number[], from = 0, to = sizes.length): number {
  return sizes.slice(from, to).reduce((total, size) => total + size, 0);
}

export function single(view: View): Grid {
  return { columns: [1], rows: [1], views: [{ ...view, col: 0, row: 0, colSpan: 1, rowSpan: 1 }] };
}

export function refusal(grid: Grid, area?: Area): Refusal | null {
  if (grid.views.length > LIMITS.views) return "Up to 6 views";
  if (grid.columns.length > LIMITS.columns) return "Up to 3 columns";
  if (grid.rows.length > LIMITS.rows) return "Up to 3 rows";
  if (
    area &&
    (Math.min(...grid.columns) * area.w < LIMITS.minWidth - 0.5 ||
      Math.min(...grid.rows) * area.h < LIMITS.minHeight - 0.5)
  ) {
    return "Window too small";
  }
  return null;
}

/** Cut a track in half. Views crossing it cover both halves. */
function cutTrack(grid: Grid, { start, span, sizes }: Axis, track: number) {
  const half = grid[sizes][track] / 2;
  grid[sizes].splice(track, 1, half, half);
  for (const view of grid.views) {
    if (view[start] > track) view[start]++;
    else if (view[start] + view[span] > track) view[span]++;
  }
}

/** Split at the nearest existing line, or through the middle of a single track. */
export function splitInPlace(original: Grid, targetId: string, side: Side, view: View): Placement {
  const grid = copy(original);
  const target = grid.views.find(({ id }) => id === targetId)!;
  const [axis] = axes(side);
  const { start, span, sizes } = axis;
  const before = startsBefore(side);
  const { col, row, colSpan, rowSpan } = target;
  const incoming = { col, row, colSpan, rowSpan, ...view };
  const first = target[start];
  const end = first + target[span];
  let line = first + 1;

  if (target[span] === 1) {
    cutTrack(grid, axis, first);
  } else {
    const middle = (sum(grid[sizes], 0, first) + sum(grid[sizes], 0, end)) / 2;
    let best = Infinity;
    for (let candidate = first + 1; candidate < end; candidate++) {
      const distance = Math.abs(sum(grid[sizes], 0, candidate) - middle);
      const tie = Math.abs(distance - best) < 1e-9;
      if (tie ? !before : distance < best) {
        best = distance;
        line = candidate;
      }
    }
  }

  const cut = end - first === 1;
  const limit = cut ? end + 1 : end;
  incoming[start] = before ? first : line;
  incoming[span] = before ? line - first : limit - line;
  target[start] = before ? line : first;
  target[span] = before ? limit - line : line - first;
  grid.views.push(incoming);
  return { grid, how: cut ? "cut" : "line" };
}

/** Borrow a track (or half of one) from neighbours that fit inside the target's side. */
export function splitBorrow(original: Grid, targetId: string, side: Side, view: View): Placement | null {
  const grid = copy(original);
  const target = grid.views.find(({ id }) => id === targetId)!;
  const [axis, across] = axes(side);
  const { start, span, sizes } = axis;
  const before = startsBefore(side);
  if (target[span] !== 1) return null;
  const track = target[start] + (before ? -1 : 1);
  if (track < 0 || track >= grid[sizes].length) return null;

  const lo = target[across.start];
  const hi = lo + target[across.span];
  const neighbours = grid.views.filter(
    (view) => view[start] <= track && view[start] + view[span] > track && overlaps(view, across, lo, hi)
  );
  if (neighbours.length === 0 || neighbours.some((view) => !fits(view, across, lo, hi))) return null;

  let position = track;
  if (neighbours.some((view) => view[span] < 2)) {
    cutTrack(grid, axis, track);
    if (before) position++;
  }
  for (const neighbour of neighbours) {
    if (!before) neighbour[start]++;
    neighbour[span]--;
  }
  const { col, row, colSpan, rowSpan } = target;
  const incoming = { col, row, colSpan, rowSpan, ...view };
  incoming[start] = position;
  incoming[span] = 1;
  grid.views.push(incoming);
  return { grid, how: "borrow", from: neighbours.map(({ id }) => id) };
}

function overlaps(view: GridView, { start, span }: Axis, lo: number, hi: number): boolean {
  return view[start] < hi && view[start] + view[span] > lo;
}

function fits(view: GridView, { start, span }: Axis, lo: number, hi: number): boolean {
  return view[start] >= lo && view[start] + view[span] <= hi;
}

export function addEdge(original: Grid, side: Side, view: View): Placement {
  const grid = copy(original);
  const [{ start, span, sizes }, across] = axes(side);
  const tracks = grid[sizes].length;
  grid[sizes] = grid[sizes].map((size) => (size * tracks) / (tracks + 1));
  const before = startsBefore(side);
  const incoming = single(view).views[0];
  incoming[start] = before ? 0 : tracks;
  incoming[span] = 1;
  incoming[across.span] = grid[across.sizes].length;
  if (before) {
    for (const view of grid.views) view[start]++;
    grid[sizes].unshift(1 / (tracks + 1));
  } else {
    grid[sizes].push(1 / (tracks + 1));
  }
  grid.views.push(incoming);
  return { grid, how: "edge" };
}

/** Fill a removed rectangle from the first side whose neighbours exactly cover it. */
export function remove(original: Grid, id: string): Grid {
  const grid = copy(original);
  const removed = grid.views.find((view) => view.id === id);
  if (!removed) return grid;
  grid.views = grid.views.filter((view) => view !== removed);
  if (grid.views.length === 0) return { columns: [1], rows: [1], views: [] };

  let filled = false;
  for (const side of SIDES) {
    const [{ start, span }, across] = axes(side);
    const before = startsBefore(side);
    const lo = removed[across.start];
    const hi = lo + removed[across.span];
    const neighbours = grid.views.filter((view) => {
      const touches = before
        ? view[start] + view[span] === removed[start]
        : view[start] === removed[start] + removed[span];
      return touches && overlaps(view, across, lo, hi);
    });
    if (neighbours.some((view) => !fits(view, across, lo, hi))) continue;
    if (neighbours.reduce((total, view) => total + view[across.span], 0) !== hi - lo) continue;
    for (const neighbour of neighbours) {
      if (!before) neighbour[start] = removed[start];
      neighbour[span] += removed[span];
    }
    filled = true;
    break;
  }
  if (!filled) fillPinwheel(grid, removed);
  return collapse(grid);
}

/**
 * The centre of a pinwheel has no side its neighbours cover exactly. The left neighbour grows into the
 * space, and the view it runs into gives up that column.
 */
function fillPinwheel(grid: Grid, removed: GridView) {
  const left = grid.views.find(
    (view) =>
      view.col + view.colSpan === removed.col && overlaps(view, ROWS, removed.row, removed.row + removed.rowSpan)
  )!;
  left.colSpan += removed.colSpan;
  const end = left.col + left.colSpan;
  for (const view of grid.views) {
    if (view === left || !overlaps(view, ROWS, left.row, left.row + left.rowSpan)) continue;
    if (!overlaps(view, COLUMNS, left.col, end)) continue;
    view.colSpan = view.col + view.colSpan - end;
    view.col = end;
  }
}

/** Merge tracks across lines that no longer separate views. */
export function collapse(grid: Grid): Grid {
  for (const { start, span, sizes } of [COLUMNS, ROWS]) {
    for (let line = grid[sizes].length - 1; line >= 1; line--) {
      if (grid.views.some((view) => view[start] === line)) continue;
      for (const view of grid.views) {
        if (view[start] > line) view[start]--;
        else if (view[start] < line && view[start] + view[span] > line) view[span]--;
      }
      grid[sizes][line - 1] += grid[sizes][line];
      grid[sizes].splice(line, 1);
    }
  }
  return grid;
}

export function swap(original: Grid, firstId: string, secondId: string): Grid {
  const grid = copy(original);
  const first = grid.views.find(({ id }) => id === firstId)!;
  const second = grid.views.find(({ id }) => id === secondId)!;
  for (const key of ["col", "row", "colSpan", "rowSpan"] as const) {
    [first[key], second[key]] = [second[key], first[key]];
  }
  return grid;
}

/** Preview a move before removing the old view. Apply track and size limits to the result after removal. */
export function place(
  grid: Grid,
  operation: Operation,
  area?: Area
): (Placement & { shown: Grid; previewId: string }) | { refuse: Refusal } {
  if (operation.kind === "swap") {
    const swapped = swap(grid, operation.movedId, operation.targetId);
    return { grid: swapped, shown: swapped, previewId: operation.movedId, how: "swap" };
  }

  let previewId = "__incoming";
  while (grid.views.some(({ id }) => id === previewId)) previewId += "_";
  const incoming = { ...operation.view, id: previewId };
  const attempts =
    operation.kind === "edge"
      ? [() => addEdge(grid, operation.side, incoming)]
      : [
          () => splitInPlace(grid, operation.targetId, operation.side, incoming),
          () => splitBorrow(grid, operation.targetId, operation.side, incoming)
        ];
  let firstRefusal: Refusal | null = null;
  for (const attempt of attempts) {
    const result = attempt();
    if (!result) continue;
    const placed = operation.movedId ? remove(result.grid, operation.movedId) : copy(result.grid);
    placed.views.find(({ id }) => id === previewId)!.id = operation.view.id;
    const reason = refusal(placed, area);
    if (!reason) return { ...result, grid: placed, shown: result.grid, previewId };
    firstRefusal ??= reason;
    if (reason === "Up to 6 views") break;
  }
  return { refuse: firstRefusal! };
}

export function readingOrder(grid: Grid): GridView[] {
  return [...grid.views].sort((a, b) => a.row - b.row || a.col - b.col);
}

export function rect(grid: Grid, view: GridView, area: Area) {
  return {
    x: sum(grid.columns, 0, view.col) * area.w,
    y: sum(grid.rows, 0, view.row) * area.h,
    w: sum(grid.columns, view.col, view.col + view.colSpan) * area.w,
    h: sum(grid.rows, view.row, view.row + view.rowSpan) * area.h
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeSizes(value: unknown, limit: number): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > limit) return null;
  const sizes = Array.from(value);
  if (!sizes.every((size) => typeof size === "number" && Number.isFinite(size) && size > 0)) return null;
  const total = sum(sizes);
  if (!Number.isFinite(total)) return null;
  const fractions = Math.abs(total - 1) < 1e-9 ? sizes : sizes.map((size) => size / total);
  return fractions.every((size) => size > 0) ? fractions : null;
}

function isTrackRange(start: unknown, span: unknown, count: number): boolean {
  return (
    typeof start === "number" &&
    Number.isInteger(start) &&
    start >= 0 &&
    typeof span === "number" &&
    Number.isInteger(span) &&
    span >= 1 &&
    start + span <= count
  );
}

/** Keep valid geometry and repair positive track fractions. Reject layouts that cannot tile the grid. */
export function validate(value: unknown): Grid | null {
  if (!isRecord(value)) return null;
  const columns = normalizeSizes(value.columns, LIMITS.columns);
  const rows = normalizeSizes(value.rows, LIMITS.rows);
  if (
    !columns ||
    !rows ||
    !Array.isArray(value.views) ||
    value.views.length === 0 ||
    value.views.length > LIMITS.views
  ) {
    return null;
  }

  const cells = new Set<number>();
  const ids = new Set<string>();
  const views: GridView[] = [];
  for (const candidate of value.views) {
    if (!isRecord(candidate)) return null;
    const view = candidate as GridView;
    if (
      typeof view.id !== "string" ||
      view.id.length === 0 ||
      ids.has(view.id) ||
      !isTrackRange(view.col, view.colSpan, columns.length) ||
      !isTrackRange(view.row, view.rowSpan, rows.length)
    ) {
      return null;
    }
    ids.add(view.id);
    views.push({ ...view });
    for (let row = view.row; row < view.row + view.rowSpan; row++) {
      for (let col = view.col; col < view.col + view.colSpan; col++) {
        const cell = row * columns.length + col;
        if (cells.has(cell)) return null;
        cells.add(cell);
      }
    }
  }
  return cells.size === columns.length * rows.length ? collapse({ columns, rows, views }) : null;
}

/** A grid's saved state for a layout. Focus and full screen only name views that are still in it. */
export function gridState(saved: GridState, grid: Grid): GridState {
  const has = (id: string | null) => grid.views.some((view) => view.id === id);
  const fullScreen = has(saved.fullScreen) ? saved.fullScreen : null;
  return {
    id: saved.id,
    columns: grid.columns,
    rows: grid.rows,
    focused: fullScreen ?? (has(saved.focused) ? saved.focused : readingOrder(grid)[0].id),
    fullScreen,
    ...(typeof saved.title === "string" && saved.title ? { title: saved.title } : {})
  };
}

/**
 * Checks the grids of a saved layout. Views of a valid grid come out next to each other in reading
 * order. Dropped views are removed with the same rules as closing them. Views of an invalid grid load
 * as separate tabs.
 */
export function restoreGrids<T extends { controllerUUID?: string; grid?: GridPosition }>(
  tabs: T[],
  saved: unknown,
  isKept: (tab: T) => boolean,
  canJoin: (tab: T) => boolean
): { tabs: T[]; grids: GridState[] } {
  const states = (Array.isArray(saved) ? saved : []).filter(
    (state): state is GridState => isRecord(state) && typeof state.id === "string" && state.id !== ""
  );
  const grids: GridState[] = [];
  const members = new Map<string, T[]>();
  for (const state of states) {
    if (states.filter((other) => other.id === state.id).length > 1) continue;
    const group = tabs.filter((tab) => tab.grid?.id === state.id);
    const unique = group.every(
      (tab) => canJoin(tab) && tabs.filter((other) => other.controllerUUID === tab.controllerUUID).length === 1
    );
    let grid = unique
      ? validate({
          columns: state.columns,
          rows: state.rows,
          views: group.map(({ controllerUUID, grid }) => ({
            id: controllerUUID,
            col: grid!.col,
            row: grid!.row,
            colSpan: grid!.colSpan,
            rowSpan: grid!.rowSpan
          }))
        })
      : null;
    if (!grid) continue;
    for (const tab of group) {
      if (!isKept(tab)) grid = remove(grid, tab.controllerUUID!);
    }
    if (grid.views.length < 2) continue;
    grids.push(gridState(state, grid));
    members.set(
      state.id,
      readingOrder(grid).map(({ id, col, row, colSpan, rowSpan }) => ({
        ...group.find((tab) => tab.controllerUUID === id)!,
        grid: { id: state.id, col, row, colSpan, rowSpan }
      }))
    );
  }

  const placed = new Set<string>();
  const restored = tabs.filter(isKept).flatMap((tab) => {
    if (tab.grid === undefined) return [tab];
    const group = members.get(tab.grid?.id);
    if (!group) {
      const { grid, ...standalone } = tab;
      return [standalone as T];
    }
    if (placed.has(tab.grid.id)) return [];
    placed.add(tab.grid.id);
    return group;
  });
  return { tabs: restored, grids };
}
