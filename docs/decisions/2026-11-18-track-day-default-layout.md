# One bundled Track Day layout

[PR #20](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/20), merged 2026-11-18. See the original [proposal](../../research/default-views/PROPOSAL.md).

**Context.** At the 2026-11-17 track day the team could not find values in mur-voir and went back to the car Pi's own page.

**Decision.** Ship one bundled layout. The original layout added nine tabs. The current layout adds ten tabs. Track day opens first, followed by Cells, Faults, States, HV voltage, Accu temp and current, Motor and torque, Drive temps, Pedals and Car. Adding the layout keeps the open tabs and skips its Documentation home tab.

**How it loads.**

- File > Add Track Day Layout, on desktop and Lite.
- `?layout=default` in Lite. It skips the addition if all layout tabs are already open by type and title, then removes the parameter from the URL.
- Lite's first open, when the browser has no saved layout.

**Consequences.** `tools/default-layout.mjs` generates `src/shared/layouts/default.json`. It saves cellular keys with DBC signal names where available. Those names let source lists match compatible fields under different keys when a log provides the matching metadata.
