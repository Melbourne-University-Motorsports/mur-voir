# One bundled Track Day layout

[PR #20](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/20), merged 2026-11-18. Research: [PROPOSAL.md](../../research/default-views/PROPOSAL.md).

**Context.** At the 2026-11-17 track day the team could not find values in mur-voir and went back to the car Pi's own page.

**Decision.** Ship one default layout, not a set of per-view layouts. It has nine tabs: Track day, Faults, States, HV voltage, Accu temp and current, Motor and torque, Drive temps, Pedals and Car. Loading it adds its tabs and keeps the open ones.

**How it loads.**

- File > Add Track Day Layout, on desktop and Lite.
- `?layout=default` in Lite, which skips if those tabs are already open and then leaves the URL.
- Lite's first open, when the browser has no saved layout.

**Consequences.** `tools/default-layout.mjs` generates `src/shared/layouts/default.json`. Its fields are live cellular paths with DBC signal names, so the same layout finds the signals in an MF4 run or the mock backend.
