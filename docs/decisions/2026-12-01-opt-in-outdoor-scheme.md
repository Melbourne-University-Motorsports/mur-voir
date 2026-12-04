# Stock colours by default, Outdoor opt-in

[PR #54](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/54), merged 2026-12-01.

**Context.** Screens are hard to read in sunlight. The phone layout had shipped its own palette, which was always on.

**Decision.** The stock AdvantageScope colours are the default, on desktop and phone. Choose Outdoor in Preferences > Color Scheme. Outdoor uses Daylight in light mode and Slate Dark in dark mode.

**Consequences.** Outdoor colours live only in `www/theme-outdoor.css`, scoped to `data-scheme="outdoor"`. Canvases read them through `src/shared/ColorScheme.ts`. `test/theme.test.ts` checks contrast. Light or dark is a separate Theme preference, which Lite also honours since [PR #56](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/56).
