# Architecture

Read this first. Terms are defined in [GLOSSARY.md](GLOSSARY.md), past decisions are in [decisions/](decisions/), and [DEVELOPING.md](../DEVELOPING.md) covers commands. Paths starting with `hub/`, `main/` or `shared/` are under `src/`. The files `preload.ts` and `satellite.ts` are also under `src/`. All other paths start at the repository root.

mur-voir is a fork of AdvantageScope. It builds as an Electron app and as "Lite", a browser build. Hosted Lite is the [first design target](decisions/2026-11-18-lite-first.md).

## Data flow

```text
live source            log file
(hub/dataSources)      (import worker)
       \                  /
        v                v
      Log (window.log: timestamped fields by key)
                 |
  FrameScheduler frame -> Tabs
                 |
      TabController.getCommand()        reads Log and Selection
                 |
      TabRenderer.render(command)       in the hub
                 \-> main process -> satellite window -> TabRenderer
```

- `shared/log/Log.ts` stores timestamped fields and their metadata. Live sources write to a log. Import workers send decoded fields to the hub. Controllers read the hub log.
- Each tab has a controller (`hub/controllers/`) that owns its settings, source lists and saved state, and a renderer (`shared/renderers/`) that uses the command to draw the view.
- `getActiveFields()` runs the other direction. `Tabs.getActiveFields` collects keys for tabs, open lap views, DBC faults and timeline state. MUR Telemetry uses active fields for its subscription. NT4 uses them in low-bandwidth mode. Historical sources request fields on demand from workers that support partial loading. MQTT uses its configured broker filter, which defaults to `mur/#`.
- `hub/SelectionImpl.ts` holds the timeline cursor, zoom, playback and live lock.
- `hub/FrameScheduler.ts` decides when to draw. Some subsystems still throttle their own work. #62 will change this.

## Processes and windows

- **Main process.** `main/electron/main.ts` owns windows, native menus, file reads, popups and saved files in Electron's user data folder.
- **Hub window.** `hub/hub.ts` with `www/hub.html` is the app window. It owns the sidebar, tabs, timeline, `Log` and live sources. `hub/Tabs.ts` holds the tab container.
- **Satellite windows.** `satellite.ts` with `www/satellite.html` shows one popped-out tab. It has a renderer and no `Log`. It gets commands from the hub through main (`update-satellite`).
- **Popups.** Preferences, Edit Range, Download runs and the rest are the top-level `src/*.ts` files with matching `www/*.html`.
- **Workers.** Importers decode files off the hub thread. `hub/exportWorker.ts` exports data.

Windows talk over `MessagePort`s with `{ name, data }` messages (`shared/NamedMessage.ts`). `preload.ts` hands the port to an Electron page. Message names and payloads have no shared type contract, so a missing handler compiles (#60 will change this).

## Session state

`hub/hub.ts` keeps the live connection, the open archive run and save gating in module variables. The hub writes and reads `window.liveStatus`. `Sidebar`, `LiveControl`, `TracksideAlerts` and the Trackside, Line Graph and Cells controllers also read it. #58 will change who owns saved layout state.

A layout saves the sidebar and each tab's type, title, controller state and renderer state in `HubState`. It stores fields by key. If a saved key is missing or has the wrong type, `hub/SourceList.ts` looks for fields with the saved DBC signal name. It remaps when exactly one candidate matches the saved type. A sole candidate may also switch between Boolean and Number if the slot accepts its type.

## Live sources

`hub/dataSources/LiveSourceRegistry.ts` lists them. Each extends `LiveDataSource` and `hub/dataSources/LiveConnection.ts` owns the connection attempt.

| Source              | Path                     | Notes                                              |
| ------------------- | ------------------------ | -------------------------------------------------- |
| MUR Telemetry       | `hub/dataSources/mur/`   | The default. HTTP catalogue and history, WebSocket |
| 900 MHz radio       | `hub/dataSources/radio/` | Base radio over Web Serial                         |
| MQTT direct (debug) | `hub/dataSources/mqtt/`  | WebSocket broker                                   |
| NetworkTables 4     | `hub/dataSources/nt4/`   | FRC leftover, hidden from menus (#63)              |

The live API types in `shared/mur/` are generated from a pinned mur-msgs schema. See `shared/mur/api/README.md`. The run archive behind File > Download Runs has its client in `shared/mur/archive.ts`, `shared/mur/archiveJob.ts` and `shared/mur/archiveView.ts`.

## Importers

`hub/dataSources/HistoricalDataSource.ts` uses the extension to pick a worker for MF4/MDF, CSV, JSONL, WPILOG/WPILOGXZ or RLOG. It also checks the contents of a `.log` file. Candump goes to `candumpWorker` in `hub/dataSources/can/`. Other `.log` files go to `roadRunnerWorker` in `hub/dataSources/roadrunnerlog/`. RLOG and Road Runner are FRC leftovers (#63).

Bundled DBCs are in `hub/dataSources/can/dbc/`. `SOURCE.txt` there records the mur-msgs commit. Several modules parse them separately and do not share one key rule (#59 will change this).

## Tabs and layouts

- Tab types, titles, icons, shortcuts and the Lite list are in `shared/TabType.ts`.
- Source lists (`hub/SourceList.ts`) are how fields get into most tabs. [How users add fields](decisions/2026-11-13-fields-by-drag-or-layout.md).
- Bundled layouts are listed in `shared/DefaultLayouts.ts`. The Track Day layout is `shared/layouts/default.json`, generated by `tools/default-layout.mjs`.
- Colours: `shared/ThemeMode.ts` (light or dark), `shared/ColorScheme.ts` and `www/theme-outdoor.css` (Outdoor). Styles are in `www/hub.css` and `www/renderers.css` (#61 will split `hub.css`).

## Car constants, limits and laps

Tabs and lap analysis own their settings today. #58 will move shared settings into layout state.

| Value                             | Where it lives                                                     |
| --------------------------------- | ------------------------------------------------------------------ |
| Wheel radius 0.203 m              | `hub/LapService.ts` and `hub/controllers/CarDynamicsController.ts` |
| Final drive 39/9                  | `hub/LapService.ts`                                                |
| Steering ratio 3.827              | `hub/controllers/CarDynamicsController.ts`                         |
| Brake full scale 1000 psi         | `hub/controllers/DriverInputsController.ts`                        |
| Cells per segment 18              | `hub/controllers/CellsController.ts`                               |
| Critical limits                   | Per Trackside tab and per Cells tab                                |
| Lap settings, reference, overlays | The `lapService` singleton, saved into each lap tab's state        |

Lap analysis is in `shared/laps/`. DBC fault decoding is in `shared/DBCFault.ts`. Trackside values and alarms are in `shared/Trackside.ts` and `hub/TracksideAlerts.ts`.

## Electron and Lite

Both builds share the hub, sources, controllers and renderers. `shared/buildConstants.ts` exports `IS_LITE`.

|             | Electron                                  | Lite                                                                             |
| ----------- | ----------------------------------------- | -------------------------------------------------------------------------------- |
| Main        | `main/electron/main.ts`                   | `main/lite/main.ts`, running in the page                                         |
| Windows     | Native windows                            | Hub and popups are iframes of `lite/static/index.html`                           |
| Satellites  | Yes                                       | None                                                                             |
| Saved state | Files in the user data folder             | `localStorage`                                                                   |
| Menus       | Native                                    | Drawn in the page                                                                |
| First open  | Documentation, Line Graph, Track and laps | Track Day layout. `?layout=default` adds the layout unless all its tabs are open |
| Served by   | Not served                                | `tools/lite-serve` (see [lite/README.md](../lite/README.md))                     |

Most features need a change in both main files (#60 will move shared logic out). Lite uses `LITE_COMPATIBLE_TABS` to filter new-tab menus and keyboard shortcuts. Trackside is absent from those lists. Lite can still restore Trackside from a saved or bundled layout (#60).

Build Electron with `npm run compile` and Lite with `npm run lite-build`. `rolldown.config.mjs` lists the bundle entry points.

## Phone layout

At 767 px wide or less, `hub/MobileLayout.ts` puts `mobile-layout` on the body. It uses the same hub and tabs as the wide layout. The phone parts are `hub/Mobile*.ts`, `isMobileLayout()` branches in files such as `Tabs.ts`, and rules in `www/hub.css` and `www/renderers.css`. On layout restore or when entering phone layout, the hub selects the first Trackside tab. If it has none, it adds Trackside using the bundled settings. It was built for hosted Lite. #61 will move phone layout code into a shell.

## Add a tab

This is how it works today. #57 will replace most of it with a registry.

1. `shared/TabType.ts`: add the enum value without reusing a reserved number, then update `NEW_TAB_TYPES` and the title, icon and accelerator switches. Add Lite-compatible tabs to `LITE_COMPATIBLE_TABS`. Check that the accelerator letter is free.
2. Write `hub/controllers/<Name>Controller.ts` (`TabController`) and `shared/renderers/<Name>Renderer.ts` (`TabRenderer`).
3. `hub/Tabs.ts`: add a case in `addTab`. Set an entry in `FIXED_CONTROL_HEIGHTS` if controls have a fixed height or need to be hidden.
4. `satellite.ts`: add the renderer case.
5. `www/hub.html`: add `controller<N>` and `renderer<N>`. `www/satellite.html`: add `renderer<N>`. `<N>` is the enum value.
6. Style it in `www/hub.css` or `www/renderers.css`, with the [stock look](decisions/2026-11-18-stock-advantagescope-look.md).
7. Add tests, and screenshot it and another tab with its controls open (see [AGENTS.md](../AGENTS.md)).

Both menus read `NEW_TAB_TYPES`, so they need no edit.

## Add a data source

This is how it works today. #59 will change how sources name and decode signals.

A live source:

1. Extend `LiveDataSource`. Write into a `Log`, call the output callback, and implement `takeChangedFields` and `getStatusProvider` if you can.
2. Register it in `LiveSourceRegistry.ts`. Both menus get the list from the hub.

A file importer:

1. Write a worker under `hub/dataSources/<format>/`.
2. Map the extension in `HistoricalDataSource.ts` (`WORKER_NAMES` and the list in `openRaw`).
3. Add the worker to `rolldown.config.mjs`.
4. Add the extension to the open dialogs and launch arguments in `main/electron/main.ts`, to the file picker in `main/lite/main.ts`, and to `fileAssociations` in `package.json`.

## Checks and tools

Unit tests are in `test/`. `tools/mock-backend/` stands in for the car. `tools/screenshot.mjs`, `tools/lite-smoke.mjs` and `tools/cellular-smoke.mjs` drive the real app headlessly. CI is `.github/workflows/build.yml`.
