# Fields reach tabs only by drag or a saved layout

[PR #4](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/4), merged 2026-11-13.

**Context.** Hidden default DBC signals that fill a tab's slots on their own surprise people. Stock AdvantageScope tabs start empty.

**Decision.** A tab gets a field when someone drags it in or loads a layout that names it. Don't hard-code signal names or signs. When a sensor's mounting flips a sign, use the stock per-source Invert option (Normal or Inverted), which saves with the layout.

**Consequences.** Driver Inputs, Car Dynamics, Trackside and Cells start empty. Ready-made views ship as layouts. The README lists the Invert settings for the car's SBG mounting.

**Existing exceptions.** Lap setup fills an empty role, such as latitude or wheel speed, from a field whose name matches (`LapService.fields()`). DBC-defined faults alert without a tile. Don't add more.
