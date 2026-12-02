# Codebase health review, 2026-12-01

Reviewed commit: `aac88b0e` (tip of `origin/mur-voir/main`, the build live on hosted Lite). The fork point is upstream AdvantageScope `92c47d94` (2026-10-26). In the 540 commits since then, `src/` changed by +28.9k/-17.1k lines across 232 files. Line numbers below are at `aac88b0e`.

The review only reads code. Nothing was changed.

**Correction, 2026-12-02.** The Build workflow declares `pull_request` without a base branch filter, so PRs against `main` can trigger it. It also runs on pushes to `mur-voir/main`, on `v*` tags and on manual dispatch. The standalone Lite ZIP contains `lite/static/` and `tools/lite-serve/main.mjs`, plus the README and license files. It omits `lite/lite_server.py` and `lite/ipk/`. See [build.yml](../../.github/workflows/build.yml).

## Summary

The MUR domain code that stands on its own is in good shape. `LapEngine`, `Trackside.ts`, `Cells.ts`, `DBCFault.ts`, the archive client/job/view split and the generated live and archive API types are pure, tested modules with clear owners. The fork has no `@ts-ignore`, 16 `: any` in added lines, and the headless patching is in one place.

The problems are at the joins between that code and the upstream shell. Upstream AdvantageScope routes every tab through an enum plus switches, stores app state in `window.*` globals, talks between processes with untyped string messages, and has two separate main processes. Each MUR feature has extended those mechanisms instead of replacing them, so each new feature makes the next one more expensive. The PR footprint shows this. `www/hub.css`, `www/hub.html`, `Tabs.ts`, `Sidebar.ts` and both main processes are edited by nearly every feature PR, and adding a tab type touches 16 places.

Ranked by how much they cost future agent work:

1. The branch called `main` is not the trunk. An agent told to "branch from main" builds on upstream.
2. There is no tab contract. The tab container knows about specific tabs.
3. Cross-tab state lives in module singletons and per-tab saves. The app has no car profile or channel limits concept.
4. There is no single signal catalogue. Five modules parse the bundled DBCs independently, each with its own key rules.
5. Two main processes speak an untyped message protocol, and "Lite compatible" is only a menu filter.
6. Renderers in `shared/` depend on `hub/`, and the phone layout is spread through generic code as branches.
7. Timing is solved locally many times over: frame pace, satellite sends and state saves each have their own throttle.
8. About 37k lines of FRC-only upstream code are still wired in.
9. Agent guidance is missing an architecture map, and the docs are stale.

Smaller code-practice items follow at the end.

---

## 1. `main` is upstream's tip, not the trunk

- GitHub's default branch is already `mur-voir/main`. But the repo still has a `main` branch at `92c47d94`, the upstream fork point, 540 commits behind trunk (`aac88b0e`). CI only runs on pushes to `mur-voir/main` (`.github/workflows/build.yml:5`).
- Locally, `origin/HEAD` was cached as `main`, so the Claude Code harness reported "Main branch: main". `gh` with no `-R` resolved to upstream `Mechanical-Advantage/AdvantageScope`. Both were fixed on 2026-12-01 with `git remote set-head origin -a` and `gh repo set-default`.
- The main checkout at `/Users/jasper/code/MUR/telemetry-dashboard/app` is detached at `origin/perf/round5` (2026-11-25), 6 days behind trunk. This review started on that stale tree before the mismatch showed up.
- An agent following the usual "branch from main, open a PR against main" flow bases its work on upstream code that has no MUR features. A PR against `main` gets no CI run.

What remains is deleting the stale `main` branch on origin. `92c47d94` is an ancestor of trunk, so deleting the branch loses no commits.

## 2. No tab contract: the container knows its tabs

Adding a tab type takes these edits (checked against how Cells was added in #39):

| # | Where | What |
|---|---|---|
| 1 | `src/shared/TabType.ts:9-26` | enum value, with reserved numbers to avoid |
| 2-3 | `TabType.ts` `NEW_TAB_TYPES`, `LITE_COMPATIBLE_TABS` | menu and Lite lists |
| 4-6 | `TabType.ts` `getDefaultTabTitle`, `getTabIcon`, `getTabAccelerator` | three switches; accelerator letters are hand-picked with no collision check |
| 7 | `Tabs.ts:918-985` | `addTab` switch builds the controller |
| 8 | `Tabs.ts:140-153` | `FIXED_CONTROL_HEIGHTS` (Cells is missing; nothing caught it) |
| 9 | `src/satellite.ts:76-120` | renderer switch for pop-out windows |
| 10-11 | `www/hub.html` `controllerNN`, `www/satellite.html` `rendererNN` | HTML templates looked up by numeric id |
| 12 | `www/hub.css`, `www/renderers.css` | styles (Cells added 50 and 129 lines) |
| 13+ | `DefaultLayouts.ts`, `layouts/default.json`, tests, `lite-smoke.mjs` | layouts and checks |

That list is upstream's design. The fork made it worse by teaching `Tabs` about individual tabs:

- Trackside. `Tabs.sendSatelliteCommand` (`Tabs.ts:765-799`) takes a `trackside` flag and runs a Trackside-only diff/patch protocol (`diffTrackside`) inside the generic satellite channel. `Tabs.ts:447` and `:875` reach into `TracksideController` with `instanceof` for alert configuration and limits.
- Laps. `Tabs` keeps a `lapTabs` set (`:1062`), adds `lapService.fields()` to field subscriptions (`:821`, `:852`), and feeds timeline bands from the lap service (`:429`). `TrackMap` and legacy `Laps` share a case in both switches (`Tabs.ts:976`, `satellite.ts:114`).
- Line graph. `setRobotModeVisible`, `clearAxis`, `addTableRange` and `updateLineGraphMobileUI` (`Tabs.ts:1252-1359`) cast the selected controller to `LineGraphController`.
- The phone view force-adds a Trackside tab from the default layout (`Tabs.ts:1316-1325`).

Root cause: `TabController`/`TabRenderer` describe drawing, but say nothing about what a tab needs from its host (extra fields, alerts, satellite encoding, timeline bands, control height, Lite support). So each need was answered with a special case in `Tabs`.

Direction: one descriptor per tab (type id, title, icon, accelerator, Lite support, controller and renderer factories, controls template) and a small set of optional capabilities on the controller (`extraFields()`, `alerts()`, `timelineBands()`, `encodeSatelliteCommand()`). `Tabs`, `satellite.ts` and both menus then iterate the registry. Add a CI test that every `TabType` has a complete descriptor. Without that, the next tab adds another `instanceof`.

## 3. Cross-tab state has no owner

Several things that belong to the car or the session are stored as module singletons or as per-tab state.

- Lap settings. `lapService` is a module singleton (`LapService.ts:653`). Every lap tab writes the singleton's settings, reference and overlays into its own saved state (`LapController.ts:176-189`) and overwrites the singleton on restore (`:191-223`). In a layout with two lap tabs, the last one restored wins silently. The line graph also reads and writes the singleton (`LineGraphController.ts:166, 175, 1320-1451`). Lap state is layout-level state saved in the wrong place.
- Car constants. Wheel radius `0.203` is defaulted in both `LapService.ts:81` and `CarDynamicsController.ts:30`, and the user edits it separately in each tab. Final drive `39 / 9` (`LapService.ts:82`), steering ratio `3.827` (`CarDynamicsController.ts:31, 80`) and brake scale `1000` psi (`DriverInputsController.ts:20, 40`) are per-tab defaults. Cell segment size `18` appears four times unnamed in `CellsController.ts:42, 43, 68, 121`. Nothing stops the Laps tab and Car Dynamics tab from disagreeing about the wheel radius.
- Limits. Trackside limits are stored per Trackside tab (`TracksideController.ts:69`), and the global alert strip derives from them via `Tabs`. Cells has its own low/high per tab. The `value < low || value > high` test is written separately in `Cells.ts:73`, `Trackside.ts:155` and `Trackside.ts:217`. A channel's limits are a property of the channel, but here each tab owns a copy.
- Session state. `hub.ts` grew a live/archive session state machine as module-level `let`s: `liveSession`, `liveLostAt`, `liveAutoStartHeld`, `liveAddress`, `liveStatus`, `openRun`, `murConnectionAddress`, `canSaveState`, `lastSavedState` (`hub.ts:118-140` region). `hub.ts:663` and `:785-788` special-case `sourceDefinition.id === "mur"`.
- Globals. Upstream's `window.*` service locator gained `liveStatus`, `getLiveLink`, `getLoadingFields` and `requestStateSave` (`hub.ts:57-90`). `Sidebar.ts:285, 293, 334, 464` read `window.liveStatus` to decide the field filter.

Root cause: the app has no model for "the car" or for "what this window is showing". Upstream never needed one, because an FRC robot's constants live in robot code. The commit history shows the cost. "Lap and Track Map" (8+ fix commits 11-05 to 11-11) and "connection state" (11-02 to 12-01) are the two longest fix-on-fix chains.

Direction: a layout-level `CarProfile` (wheel radius, final drive, steering ratio, brake scale, cell layout) and `ChannelSettings` (limits, display unit) that tabs read instead of owning. The lap service becomes layout state with one save location. A `Session` object owns live connection and open-run state, and `Sidebar` and `Tabs` get it injected instead of reading `window`.

## 4. No single signal catalogue

The bundled DBCs are parsed independently in five places, each building its own lookup.

| Consumer | How it maps a signal to a key |
|---|---|
| `CandumpImporter.ts:48-70, 201` | sorted files, `getSignalKey` (qualifies clashes as `NODE/Message/Signal`) |
| `MQTTPayload.ts:19-25` | sorted files, `getSignalKey`, built at module import |
| `jsonlWorker.ts:31-41, 114-116` | sorted files, first message by signal name wins, then `getNodeName + "/" + name` with no clash handling |
| `csvWorker.ts:35` | `Object.entries` order (unsorted), metadata only |
| `LiveSentinels.ts:39-48` | its own by-name list |

`CANKeys.ts:36-40` says clashes are rare because "the MUR DBCs forbid" duplicate signal names. A check against the bundled files finds 97 signal names defined in more than one message. The same frame is repeated in the control, telemetry and dashboard DBCs, sometimes with a different transmitter (`REAR_ShockPotRearLeft` is sent by `REAR` in one file and `ECU` in another). With five sets of resolution rules, the key a signal gets depends on which source loaded it, and layouts are saved by key. I did not prove a live mismatch on a real log, but the rules differ and the precondition exists.

Related:

- `RadioSource` decodes CAN through `decodeCANFrame` in `mqtt/MQTTPayload.ts` (`RadioSource.ts:11, 273`), the module for the debug-only MQTT source. MQTT and radio both import their time base from `mur/MURTime`. CAN decoding and session time are shared services living inside particular sources. `MQTTSource` and `RadioSource` also share about 60 near-identical lines (status provider, `put*` dispatch, metadata, clock observation: `MQTTSource.ts:29-38, 102-136` vs `RadioSource.ts:82-91, 293-313`).
- DBC-to-field metadata (enum string field plus `/raw` numeric child, `comment`, `values`, `unit`) is built three times: `CandumpImporter.ts:206-236`, `jsonlWorker.ts:118-136`, `CSVChannelMetadata.ts:25-46`.
- `LiveSentinels.ts:10-30` hand-copies the unit conversion table from Wireless-telem's `cellular.py`. That is cross-repo contract knowledge outside the mur-msgs schema. When the publisher changes, nothing fails.

Direction: one `SignalCatalogue` module built once from the bundled DBCs. It owns key assignment, clash rules, enum field shape and metadata, and every importer and live source uses it. CAN frame decoding and the session clock move out of `mqtt/` and `mur/` into `can/` and a shared time module. The publisher unit table belongs in mur-msgs alongside the schema the live API is already generated from.

## 5. Two main processes and an untyped protocol

- Hub and main talk via `NamedMessage { name: string; data?: any }` (`src/shared/NamedMessage.ts`). The hub sends 39 distinct names. Electron's main handles 50 cases and Lite's 38. 30 are implemented in both.
- Feature PRs edit both mains almost every time (#21 Download runs: Lite main +255/-84; #52 phone: +121/-46; #51, #54, #56 both). The Download runs popup has the same `switch` over `load/download/open/retry/cancel-job/copy-link/close` in `downloadRuns.ts:148-190` and `lite/main.ts:484-531`.
- "Lite first" is a stated priority, but Electron is the reference implementation and Lite is the port.
- `LITE_COMPATIBLE_TABS` only filters menus. Trackside is not on it, and `docs/cellular-telemetry.md:44` says Trackside is desktop-only. Yet the bundled default layout contains two Trackside tabs (`default.json:21, 1117`), and the phone view, which runs in Lite, force-adds one (`Tabs.ts:1316-1325`). Nothing defines what "compatible" means, so the list and the behaviour disagree.

Root cause: upstream's two-entry-point design with no shared typed contract. Every message is a new string in up to three files, and `tsc` cannot catch a missing handler.

Direction: a typed message map (`HubToMain`, `MainToHub`) in `shared/`, used by the hub, `satellite.ts` and both mains, so a missing case fails `typecheck`. Then move platform-neutral main logic (state save/restore, layouts, archive popup control, menu model) into one module with Electron and Lite adapters for dialogs, clipboard and windows. Decide whether Trackside works in Lite, and make the compatibility list enforce it.

## 6. Layering: `shared/` renderers depend on `hub/`, and the phone layout is branches

- Upstream had 3 `shared/ -> hub/` imports. Now there are 10. `LapRenderer` imports `hub/LapService` (type), `hub/ResizeHandle` and `hub/ScrollSensor`. `LineGraphRenderer` imports `hub/FrameScheduler`, `hub/MobileLayout`, `hub/ScrollSensor` and `hub/TouchMomentum`. `shared/Preferences.ts` imports `hub/dataSources/mqtt/MQTTConfig`. `shared/Trackside.ts` imports `hub/dataSources/LiveStatus`.
- Renderers run in satellite windows that have no hub state, so `LineGraphRenderer.ts:602, 704-711` reads `document.body.classList` (`mobile-layout`, `trackside-layout`) to decide its layout. `LapRenderer.ts:891` notes that satellites lack context the hub has.
- `isMobileLayout()` is called from 9 generic files, 12 times in `Tabs.ts` alone. PR #52 added 1375 lines to `hub.css` and 317 to `Tabs.ts`. `www/hub.css` (3462 lines) has the highest churn in the repo (81 commits since the fork).
- Renderers also do domain work: `LapRenderer` calls `deltaTime` and `sectorCrossings` (`LapRenderer.ts:1024, 1218`), which then also run in every satellite.

Direction: renderer inputs are the command plus an explicit `RenderContext` (layout mode, colour scheme key, interaction hints). Renderers stop importing `hub/` and stop reading the DOM for mode. The controller computes lap data. The phone view is a separate shell composition (its own tab strip and sheet code) that reuses controllers and renderers, instead of branches inside the desktop `Tabs`, `Timeline` and `Sidebar`. Split `hub.css` per component so a phone change does not touch desktop rules.

## 7. Timing is solved locally many times

- `FrameScheduler.ts` replaces upstream's `requestAnimationFrame` loop. On top of it, separate throttles and trailing retries exist for satellite sends (`Tabs.ts:131, 765-799`), state checks and saves (`hub.ts:160-188, 351-356`, `afterFrames`, `guardedInterval`), the satellite window (`satellite.ts:282-288`) and the connect grace period (`hub.ts:215`, `CONNECT_GRACE_MS + 50`).
- The 20 Hz live pace is defined in `MURSource.ts:48-50` and restated in `FrameScheduler.ts:111` and the hub's pace supplier (`hub.ts:145-153`). `LineGraphController.getCommand(liveTime?)` threads live time through and tests `liveTime === undefined` four times (`:653-666`). `followsLiveTime()` was added to `TabController` so lap mode can influence frame pace.
- History: "Pace hub frames by activity" (11-22), "Cut live render work and fix graph and satellite updates" (11-23), "Reuse settled graph geometry and isolate satellite ownership" (11-24), then "Keep live graphs scrolling at 20 Hz when data stalls" (11-25), a regression fix on the scheduler.

Root cause: no single owner for "what changed and when should work run". Each subsystem invented its own throttle when the perf work removed the always-on loop. Direction: `FrameScheduler` owns all deferred work (save, satellite send, status checks) as named tasks with a pace, and the live clock is one object the scheduler and controllers read.

## 8. FRC upstream code still wired in

- About 37k lines of FRC-only data source code remain: `nt4/`, `rlog/`, `roadrunnerlog/`, `wpilog/`, `schema/URCL*`, and `schema/spark/` (31.8k lines alone). `LiveSourceRegistry.ts:31-36` registers NT4 and `:65` filters it straight back out.
- Robot concepts are still threaded through MUR code paths: `RobotState`/`getEnabledData` in `hub.ts:21, 978`, `setRobotModeVisible` through `hub.ts:1150` -> `Tabs.ts:1270` -> `LineGraphController.ts:458`, `AKIT_TIMESTAMP_KEYS`, `window.tuner` with tuning UI in `Sidebar.ts:468-1101` (only NT4 offers a tuner, and NT4 is unreachable), `PhotonStructDecoder`, and `Field2d` with the `FRCEvergreen` asset.
- Every grep, every agent search and every "how does X work" read passes through this code, and some of it shapes generic APIs (the `"robot" | "sim"` argument of `startLive`).

You have said the fork can stay diverged, so removal is in line with that. Before deleting, confirm which importers are actually used: `DEVELOPING.md:62` still lists WPILOG as supported. Removing a whole subsystem at once is better than trimming references piecemeal.

## 9. Agent guidance and docs

- There is no architecture overview covering source -> `Log` -> controllers -> renderers, hub vs main vs satellite, Electron vs Lite, or desktop vs phone. There is no glossary and no decision log. Decisions live in PR text, `research/` proposals and memory.
- Stale docs:
  - README.md:21, DEVELOPING.md:68 and `docs/cellular-telemetry.md:44` list tabs without Cells.
  - README.md:9 and DEVELOPING.md:52 omit the 900 MHz radio source.
  - `research/default-views/PROPOSAL.md:1-9` says nothing in `src/` changed and names a menu that does not exist. Line 244 runs a script that does not exist.
  - `docs/live-lap-update-verification.md` is a one-off PR #15 record that reads like current instructions.
  - `docs/reviews/trackside-critical-limits.md:15` and PROPOSAL.md (~line 250) hard-code old `/Users/jasper/code/telemetry-dashboard/...` paths.
- `lite/` (`lite_server.py`, `lite/ipk/*`) is packaged by CI (`build.yml:84`) but no doc explains it or how it relates to `tools/lite-serve`.
- CI does not check lint, unused exports or dead code, tab completeness, or Electron/Lite parity. The tab-completeness test from section 2 and a dead-export check (knip or ts-prune) would catch the class of misses seen here (Cells missing from `FIXED_CONTROL_HEIGHTS`, unreachable NT4).

## Smaller code-practice items

- Silent failures: `Log.ts:345` (`catch {}` on channel metadata JSON) falls back to empty metadata with no signal. The same pattern is at `CSVDecoder.ts:59, 67`, `csvWorker.ts:245`, `lite/main.ts:372, 382` and `archive.ts:250`.
- Leftover `console.warn`/`console.log` in `MURSource.ts:177, 253, 331, 379`, `CandumpImporter.ts:50, 312` and `MDFImporter.ts:95`. There is no logging policy.
- Non-null assertions are concentrated in fork files: `LapRenderer.ts` (19), `LapEngine.ts` (11), `MobileFieldSearch.ts` (11), and `CellsRenderer.ts:54-59` with `root.querySelector(...)!` for every element.
- Controller boilerplate (`refresh`, `newAssets`, `getActiveFields`, `showTimeline`, the `restoreState` guard) is copied across `CarDynamics`, `DriverInputs`, `Statistics` and upstream `Points`. A base class for source-list tabs would remove it, and it fits naturally into the tab descriptor in section 2.
- Popup window boilerplate is copied between `editRange.ts`, `preferences.ts` and upstream `unitConversion.ts`.
- `tools/` launch and teardown (`mkdtemp` + `MURVOIR_HEADLESS` + `_electron.launch` + wait for `window.messagePort`) is repeated in `screenshot.mjs`, `cellular-smoke.mjs` and `perf-bench.mjs`. A shared `tools/lib/launch.mjs` would give agents one place to change.
- `test/importers/reference/csvWorker.ts` (275 lines) and `test/log/LegacyRange.ts` are deliberate frozen copies used for differential tests. That is fine while the rewrite is recent. Delete them once the new code has run on real logs for a while, or they become a second implementation to maintain.

## What is working

- The generated live and archive API types (`tools/live-api.mjs`) have a CI drift check. The archive is split into a client, a job and a view model with an Electron file sink.
- `LiveSourceRegistry` is a real single registry. Adding a live source means one entry there.
- Domain logic that was extracted into pure modules (`LapEngine`, `LapAnalysis`, `Trackside.ts`, `Cells.ts`, `DBCFault.ts`, `TraceGaps.ts`) has focused tests. Section 2 should follow this model.
- Headless patching is in one place (`headless.ts`), and AGENTS.md explains how to see the app without a window.

## Issues

| Section | Issue |
|---|---|
| 1 stale `main` branch | #66 (done 2026-12-01: branch deleted) |
| 2 tab registry | #57 |
| 3 car profile, channel settings, lap state, session | #58 |
| 4 signal catalogue | #59 |
| 5 typed protocol, shared main logic, Lite compatibility | #60 |
| 6 render context, phone shell, CSS split | #61 |
| 7 FrameScheduler owns deferred work | #62 |
| 8 FRC removal, dead-code check | #63 |
| 9 architecture docs, decisions, stale docs | #64 |
| smaller items | #65 |

## Suggested order

1. Delete the stale `main` branch (section 1). Done.
2. Write `docs/ARCHITECTURE.md` (data flow, processes, tabs, sources, where car constants live) and a short decisions log, and fix the stale docs. Do this before more features.
3. Signal catalogue (section 4). It is small and self-contained, and it removes a correctness risk.
4. Tab descriptor and capabilities, with the completeness test (section 2). Every future tab gets cheaper.
5. Car profile, channel settings and session object (section 3).
6. Typed message map (section 5), then the shared main-process module.
7. Render context, and the phone shell as its own composition (section 6).
8. Remove the FRC code (section 8) once importer use is confirmed.
