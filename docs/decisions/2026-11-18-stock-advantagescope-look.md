# Keep the stock AdvantageScope look

[PR #21](https://github.com/Melbourne-University-Motorsports/mur-voir/pull/21), merged 2026-11-18.

**Context.** The Download runs popup first used text buttons and its own chrome. The UI was drifting from AdvantageScope's.

**Decision.** New UI looks like the stock app:

- Actions are icon buttons using the Material Symbols in `www/symbols` (see its README), not text buttons.
- Popups use the stock chrome: a grey inset list with alternating rows, file icons, and round icon buttons at the bottom right.
- Title bar actions are icons.

**Consequences.** If a symbol is missing, add it from Material Symbols instead of falling back to text. Compare a screenshot of new UI with its stock equivalent before merging.
