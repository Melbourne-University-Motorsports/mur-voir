# Users choose the fields in a tab

[PR #4](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/4), merged 2026-11-13.

**Context.** Hidden default DBC signals that fill a tab's slots on their own surprise people. Stock AdvantageScope tabs start empty.

**Decision.** Users add fields by dragging them in, tapping them in the phone field picker or loading a layout that names them. Keep default signal names and signs out of tab code. When a sensor's mounting flips a sign, use the stock per-source Invert option (Normal or Inverted), which saves with the layout.

**Consequences.** Driver Inputs, Car Dynamics, Trackside and Cells start empty. Ready-made views ship as layouts. The README lists the Invert settings for the car's SBG mounting.

**Existing exceptions.** Lap setup fills an empty role, such as latitude or wheel speed, from a field whose name matches (`LapService.fields()`). DBC-defined faults alert without a tile. In the phone layout, when no Trackside tab is open, the hub adds the bundled Track day Trackside tab with its fields (`Tabs.selectMobileDefault`). Don't add more.
