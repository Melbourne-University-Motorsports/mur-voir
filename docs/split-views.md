# Split views

A tab can show up to 6 views side by side in a grid. You build the grid by dragging tabs from the tab bar, or tab types from the add tab picker, into the current view. A preview shows the space the new view will take before you drop it.

This doc is the spec and the work plan. We work through the steps in order and tick them off here.

## Scope

- Desktop only. That means the Electron app and hosted Lite at desktop width. Phone layout (`isMobileLayout()`) never shows a grid. See [Phone layout](#phone-layout).
- Phase 1 (this doc) is the control flow: adding views, moving them, making one full screen, and taking them out again. Row and column sizes come only from splits and closes. You can't drag a divider yet.
- Phase 2 (later) adds dragging the dividers to resize rows and columns. Phase 1 already saves row and column sizes, so phase 2 needs no format change.

## Limits

- At most 6 views in a grid.
- At most 3 columns and at most 3 rows. The largest grids are 3×2 and 2×3.
- No column is narrower than 200 px and no row is shorter than 140 px. A drop that would go below that first tries the neighbour rule below, then is refused.
- The Documentation tab never joins a grid. It already can't be dragged.

## Terms

- **Tab.** An entry in the tab bar. A tab holds one view or a grid of views.
- **View.** One tab type with its own controller, renderer and controls. Today every tab is exactly one view.
- **Grid.** The rows and columns that a multi-view tab is laid out on. Each view covers a rectangle of whole cells. No cell is empty.
- **Focused view.** The view in the selected tab that the controls panel, Close and Pop out act on.

## Grid model

A grid is a CSS grid. Each view has a column, a row, a column span and a row span. Columns and rows are shared across the whole grid, so a column line runs from the top of the grid to the bottom. Each column and row has a size, saved as a fraction of the grid. Phase 2 resizes by moving those lines.

### Splitting

A split happens where you drop. The target view gives up space and every other view keeps its size and place. The rules, tried in order:

1. **Target one track wide.** A new line cuts the target's column (or row) in half where it is. The new view takes the half on the side you dropped on. Other views that cross that column keep their size and now span both halves.
2. **Target two or more tracks wide.** The target splits at the line it already crosses nearest its middle, and no line is added. A target two columns wide splits in half. A target three columns wide gives up the third on the side you drop on and keeps the other two thirds, because its middle has no line and the two lines are the same distance from it.
3. **No room.** If rule 1 would make a 4th column or row, or a column or row below the minimum size, the neighbour on the drop side gives up space instead. When every view there is wider than one track, the new view takes the track next to the target. Otherwise that track is cut in half and the new view takes the half next to the target. The neighbours must lie within the target's span so they stay rectangles.
4. **Otherwise refused**, with the reason.

Example, the layout below with Line Graph across the top:

```
Line Graph (3 wide)             drop Track and laps on the     Line Graph    | Track and laps
Track and laps | Trackside (2)  right of Line Graph:           Trackside (3 wide)
Cells | Driver | Car Dynamics   it takes the right third       Cells | Driver | Car Dynamics
```

A new edge column or row (dropped on the grid's outer strip) gets an equal share. The other tracks shrink in proportion.

### Removing

Removing a view (closing it, moving it, or dragging it out to the tab bar):

1. Find a side of the removed view where the neighbouring views exactly cover that side and do not stick out past it. Try left, then top, then right, then bottom.
2. Stretch those neighbours into the space.
3. Remove any column or row line that no longer separates two views. The tracks either side merge and keep their total size, so nothing else moves.
4. A grid left with one view becomes an ordinary single-view tab.

One shape has no such side: the centre of a pinwheel, where four views each overlap one side of a fifth. Splits can build it. Removing the centre grows its left neighbour into the space, and the view that neighbour runs into gives up that column.

These rules live in one pure module (`src/hub/splitGrid.ts`) with unit tests, separate from the DOM. The prototype's `SplitGrid` (branch `prototype/split-views`) is a working draft of it. The drag code asks the module what a drop at a given point would do: the grid as it looks during the drag (for the preview), the grid after the drop, or a refusal and its reason.

## Drop zones and the preview

While something is dragged over the selected tab's view area:

- **Edge of a view.** The diagonals of a view divide it into 4 triangles. The cursor's triangle picks the side, and the drop splits that view on that side.
- **Edge of the whole grid.** A 24 px strip along the grid's outer edge adds a full-height column or full-width row on that side. It only appears when the grid has 2 or more views, because otherwise it is the same as the view edge.
- **Centre of a view, moves only.** When you drag a view by its handle, the middle 40% of another view swaps the two views. New tabs and tab types have no centre zone.
- **Over the tab bar.** Tab bar reorder works as it does today. A view dragged here leaves its grid and becomes its own tab at that position.

The preview is a translucent accent rectangle with a 1 px accent border and no label. The dragged pill follows the cursor and says what is being dropped. Because a split only takes space from the target (or its neighbour under rule 3), the preview sits exactly where the new view will land.

While a view is being moved, it stays in place, dimmed, and the preview is drawn against the layout as you see it. On drop, the view leaves its old place and its neighbours fill the gap.

A refused drop shows no rectangle. A short label sits at the cursor instead: "Up to 6 views", "Up to 3 columns", "Up to 3 rows" or "Window too small". The 3-column and size checks run on the layout after the drop, so moving a view out of a full column can make room. Dropping there does nothing.

Escape cancels any drag.

A clickable prototype of this flow is `docs/split-views.prototype.html` on the throwaway branch `prototype/split-views`. Open it in a browser. Its `SplitGrid` module is the reference for `src/hub/splitGrid.ts`.

## Ways to add a view

### Drag a tab from the tab bar

1. Press on a tab pill and drag. This uses the drag code in `Tabs.ts` that reorders tabs.
2. While the cursor is over the tab bar it reorders as today.
3. Below the tab bar, over the selected tab's views, the reorder highlight hides and the split preview shows.
4. Dropping splits the screen. The dragged tab leaves the tab bar and becomes a view in the selected tab. Its controller, renderer, fields and controller UUID move with it.

Not allowed in phase 1:

- Dropping a tab onto its own view.
- Dropping a tab that is already a grid into another tab. Move its views one at a time with the view handle.

### Drag a tab type from the add tab button

Today + sends `ask-new-tab` to the main process. Electron opens a native `Menu` (`newTabPopup` in `src/main/electron/main.ts`) and Lite opens its popup menu (`openMenu` in `src/main/lite/main.ts`). Neither lets you drag an item out.

On desktop, + opens a tab type picker drawn in the hub page instead:

- It lists the same types in the same order, with icons and shortcut labels. It uses `NEW_TAB_TYPES`, filtered by `LITE_COMPATIBLE_TABS` on Lite.
- It uses the stock popup chrome, matching the current Lite menu.
- Clicking a type adds a new tab, as today.
- Pressing a type and dragging past the drag threshold closes the picker and starts a split drag with the same preview. Dropping adds a new view of that type to the selected tab.
- Phone layout keeps the current menu.

Keyboard shortcuts for new tabs (Alt+number) still add a tab, not a view.

## The view handle

The handle copies the Chrome split view handle: a small pill centred on the top edge of a view.

- It appears when the pointer is within 24 px of a view's top edge, or over the handle itself. It fades out 1 s after the pointer leaves.
- It only exists when the tab has 2 or more views.
- It holds two icon buttons from `www/symbols`:
  - **Grip.** Drag it to move the view to a split zone of another view, to the centre of another view to swap, or onto the tab bar to make it a separate tab.
  - **Full screen.** The view fills the whole grid. The button becomes Restore. Escape also restores.
- Double-clicking the grip also toggles full screen.

While a view is full screen, the other views stop rendering, like hidden tabs do today. The tab remembers which view was full screen.

## Focus, controls and title bar buttons

- Clicking anywhere in a view focuses it. A grid with 2 or more views draws a 1 px accent outline on the focused view.
- The bottom controls panel shows the focused view's controls. Each view keeps its own controls height, as each tab does now.
- **Close** in the title bar closes the focused view, and the grid fills the gap. In a single-view tab it closes the tab as today.
- **Pop out** pops out the focused view.
- Rename (right-click the pill) renames the tab. A grid tab's default title is its views' titles joined with " | ", cut to fit.
- Fields dragged from the sidebar drop onto the view under the cursor. Source lists already check their own position during a drag. Step 1 checks that this still holds when several are visible.
- The timeline shows when any visible view wants it. Live follow is on when any visible view follows live time.

## Tab bar

A grid tab is one pill made of one joined segment per view, like Chrome's split tab pills. Each segment shows its view's icon, and the focused view's segment also shows its title. Clicking a segment selects the tab and focuses that view.

## Phone layout

A phone never shows a grid. Each view in a grid shows as its own tab, in reading order (left to right, then top to bottom). The phone doesn't change the saved grid, so opening the same layout on desktop shows the grid again. When a Lite window is resized across the phone breakpoint, the grid comes back.

## Saved state

`tabList` stays a flat list of views, so controller indices, satellites, `select-tab` and the menus keep working. Views in a grid share a grid id.

```ts
interface TabState {
  // ...existing fields
  grid?: { id: string; col: number; row: number; colSpan: number; rowSpan: number };
}

interface TabsState {
  // ...existing fields
  grids?: {
    id: string;
    columns: number[]; // fractions of the grid width, set by splits and closes
    rows: number[];
    focused: string; // controller UUID
    fullScreen: string | null; // controller UUID
    title?: string; // set by renaming the tab
  }[];
}
```

- `selected` keeps pointing at a view index. Selecting any view in a grid selects the whole grid.
- Views in one grid are next to each other in the list, in reading order.
- Older builds ignore the new fields and show each view as its own tab, so old and new builds can share layout files.
- A full screen view is also the focused view. A desktop opens a grid on its focused view, even if a phone saved another view of it as `selected`.
- `filterRestorableTabs` drops tab types that no longer exist. When it drops a view from a grid, it runs the same removal rules as closing the view. Lite restores the same types as the desktop app, as it did before grids.
- An invalid grid in a file (overlapping cells, gaps, too many views) loads as separate tabs and does not throw.

## Performance

Up to 6 renderers draw per frame instead of 1. Every step that changes rendering gets a perf A/B against `mur-voir/main`, measured on the mock backend with 1 view and with 6 views live (Line Graph, Track Map, Trackside, Cells, Driver Inputs and Car Dynamics). Record the numbers in the PR.

## Work plan

Every step is its own PR on `mur-voir/main`. Each step lands with screenshots from `npm run screenshot` (both themes, mock data) and passes `npm run lite-smoke`.

- [x] **1. Grid model and rendering.** Write `splitGrid.ts` and its tests first, starting from the prototype's `SplitGrid`: split in place, split at an existing line, neighbour gives up space, edge tracks, refuse, remove, collapse lines, and repair invalid grids. Add the state fields and save/restore. Render a grid tab from state as a CSS grid. Make `getShownTabs`, `updateElements`, timeline visibility and live follow handle several visible views. Flatten grids on phone. There is no drag UI yet. Check the result by loading a layout file that holds a grid, or with `--eval`.
- [ ] **2. Focus and title bar.** Add the focused view, its outline, the controls panel following focus, and Close and Pop out acting on the focused view. Add the joined pill in the tab bar. Check that field drops land on the view under the cursor.
- [ ] **3. Drag tabs into a view.** Add drop zones, the preview, refused drops and their labels, and Escape to cancel. The drop moves the tab into the grid.
- [ ] **4. Add tab picker.** Draw the picker in the hub page on desktop for Electron and Lite. Clicking a type adds a tab, and dragging one starts a split drag. Phone keeps the current menu.
- [ ] **5. View handle.** Show the handle on hover. Add moving, swapping, dragging a view out to the tab bar, full screen and restore, and Escape.
- [ ] **6. Finish.** Run the perf A/B with 6 views. Screenshot another tab with its controls open to check that grid UI doesn't leak onto it. Update the docs tab and release notes.

Phase 2 (resize and more ways to rearrange) gets its own section here when phase 1 is done.

## Open questions

- Should a view dragged out of a grid land as a new tab right after the grid's pill, or where it is dropped on the bar? The current answer is where it is dropped.
- Should Close on a grid ask before closing the last two views? The current answer is no, it matches closing a tab today.
