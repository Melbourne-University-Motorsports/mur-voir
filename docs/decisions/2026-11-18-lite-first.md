# Design for hosted Lite first

Decided 2026-11-17. First built into [PR #20](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/20), merged 2026-11-18.

**Context.** At the track, team members open a web page to see telemetry. They will not install the Electron app or Tailscale to do it.

**Decision.** Design a new feature for hosted Lite first, then check the desktop app. It should work in the browser without an install, a file import or a typed connection address.

**Consequences.** Lite opens with the Track Day layout when the browser has none saved. MUR Telemetry defaults to the page origin. This lets a hosted deployment connect without asking for an address. The phone layout ([PR #52](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/52)) was built for Lite. In the code, Lite's main process still follows Electron's (#60).
