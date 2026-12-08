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
      TabRenderer.render(command, context)  in the hub
                 \-> main process -> satellite window -> TabRenderer
```

- `shared/log/Log.ts` stores timestamped fields and their metadata. Live sources write to a log. Import workers send decoded fields to the hub. Controllers read the hub log.
- Each tab has a controller (`hub/controllers/`) that owns its settings, source lists and saved state, and a renderer (`shared/renderers/`) that uses the command to draw the view. The render context (`shared/renderers/RenderContext.ts`) tells the renderer the layout (desktop, phone or trackside), colour scheme, whether it is in a satellite and whether touch gestures apply.
- Code in `shared/` imports nothing from `hub/`; `test/layering.test.ts` fails if it does.
- `getActiveFields()` runs the other direction. `Tabs.getActiveFields` collects keys for tabs, open lap views, DBC faults and timeline state. MUR Telemetry uses active fields for its subscription. Historical sources request fields on demand from workers that support partial loading. MQTT uses its configured broker filter, which defaults to `mur/#`.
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

`hub/Session.ts` holds the live connection and its status, the open archive run and save gating. `hub/hub.ts` creates and changes it. `Sidebar`, `Tabs`, `LiveControl` and the alert strip receive it. Tab controllers and `SourceList` read `window.session`.

A layout saves the sidebar, each tab's type, title, controller state and renderer state, and the layout-level state in `HubState`. It stores fields by key. If a saved key is missing or has the wrong type, `hub/SourceList.ts` looks for fields with the saved DBC signal name. It remaps when exactly one candidate matches the saved type. A sole candidate may also switch between Boolean and Number if the slot accepts its type.

## Live sources

`hub/dataSources/LiveSourceRegistry.ts` lists them. Each extends `LiveDataSource` and `hub/dataSources/LiveConnection.ts` owns the connection attempt.

| Source              | Path                     | Notes                                              |
| ------------------- | ------------------------ | -------------------------------------------------- |
| MUR Telemetry       | `hub/dataSources/mur/`   | The default. HTTP catalogue and history, WebSocket |
| 900 MHz radio       | `hub/dataSources/radio/` | Base radio over Web Serial                         |
| MQTT direct (debug) | `hub/dataSources/mqtt/`  | WebSocket broker                                   |

The live API types in `shared/mur/` are generated from a pinned mur-msgs schema. See `shared/mur/api/README.md`. The run archive behind File > Download Runs has its client in `shared/mur/archive.ts`, `shared/mur/archiveJob.ts` and `shared/mur/archiveView.ts`.

## Car video

The Video tab plays the car camera live. When the viewer selects the video button, the hub's Video renderer creates a `<video>` and `hub/video/CarVideoStream.ts` opens a WHEP session to mediamtx. The endpoint is `http://host:8889/video/car/whep` for a MUR address `http://host:8080`, or the page's origin plus `/video/car/whep` behind a proxy (`shared/video/whepUrl.ts`). The stream reconnects with backoff on a 404 (no stream) or ICE failure. When the viewer stops watching or the tab stays hidden for 30 s, the hub closes the session and removes the element. Closing a hidden session saves Azure egress. When the tab becomes visible again, the hub resumes a stopped session if the viewer still wants to watch.

Every frame carries its capture time in an H.264 SEI message, on the clock that stamps CAN samples. An encoded-frame transform reads it (`RTCRtpScriptTransform` in `hub/video/frameStampWorker.ts`, or Chromium's `createEncodedStreams`) and `shared/video/FrameClock.ts` maps RTP timestamps to capture times. `requestVideoFrameCallback` names the frame on screen. While the tab's lock is on, `Selection.setVideoTime` makes that frame's time the live edge, so every tab shows data from the moment the video shows. With no frame for 2 s the live edge returns to the newest data. The window title shows how far the video is behind. The stream plays in the hub, so a popped-out Video tab shows only its status. The backend side is in Wireless-telem's `docs/video-livestream.md`.

## Importers

`hub/dataSources/HistoricalDataSource.ts` uses the extension to pick a worker for MF4/MDF, CSV, JSONL, WPILOG/WPILOGXZ or candump (`.log`, `candumpWorker` in `hub/dataSources/can/`).

Bundled DBCs are in `hub/dataSources/can/dbc/`. `SOURCE.txt` there records the mur-msgs commit. Several modules parse them separately and do not share one key rule (#59 will change this).

## Tabs and layouts

- Tab types, titles, icons, shortcuts and the Lite list are in `shared/TabType.ts`.
- Source lists (`hub/SourceList.ts`) are how fields get into most tabs. [How users add fields](decisions/2026-11-13-fields-by-drag-or-layout.md).
- Bundled layouts are listed in `shared/DefaultLayouts.ts`. The Track Day layout is `shared/layouts/default.json`, generated by `tools/default-layout.mjs`.
- Colours: `shared/ThemeMode.ts` (light or dark), `shared/ColorScheme.ts` and `www/theme-outdoor.css` (Outdoor). Styles are in `www/renderers.css` and the hub files: `www/hub.css`, then `hub-title-bar.css`, `hub-sidebar.css`, `hub-timeline.css`, `hub-tab-controls.css` and `hub-phone.css`, loaded in that order by `hub.html`.

## Car constants, limits and laps

`hub/LayoutStore.ts`, owned by `Tabs`, holds what every tab of a layout shares. `shared/LayoutState.ts` defines it and lifts the per-tab values of older layouts on restore.

| Value                             | In the layout state                  |
| --------------------------------- | ------------------------------------ |
| Wheel radius 0.203 m              | `car.wheelRadius`                    |
| Final drive 39/9                  | `car.finalDrive`                     |
| Steering ratio 3.827              | `car.steeringRatio`                  |
| Brake full scale 1000 psi         | `car.brakeScale`                     |
| Cells per segment 18              | `car.cellSegmentSize`                |
| Critical limits                   | `channels`, by field key, with units |
| Lap settings, reference, overlays | `laps`                               |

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

Most features need a change in both main files (#60 will move shared logic out). Lite filters new-tab menus and keyboard shortcuts by each tab descriptor's `lite` flag. Every tab in the New Tab menu, Video included, is in Lite's too.

Build Electron with `npm run compile` and Lite with `npm run lite-build`. `rolldown.config.mjs` lists the bundle entry points.

## Phone layout

At 767 px wide or less, `hub/MobileLayout.ts` puts `mobile-layout` on the body and reports the change. The hub keeps one tab list and shows it through a shell (`hub/TabsShell.ts`): `DesktopShell`, or `PhoneShell` (`hub/PhoneShell.ts`). `PhoneShell` decides the shown tab, controls sheet, close confirmation, section header, readouts and footer. The sidebar drawer, sheet resize, field search and add-field prompt are in `hub/phone/`. Phone styles are in `www/hub-phone.css` and `www/renderers.css`. On layout restore or when entering phone layout, the hub selects the first Trackside tab. If it has none, it adds Trackside using the bundled settings. It was built for hosted Lite.

A few breakpoint checks stay outside the shell: the alert banner's phone form (`hub/TracksideAlerts.ts`), the field drag preview's width (`hub/SourceList.ts`), the Line Graph command (`hub/controllers/LineGraphController.ts`), and Lite's frame around the hub (`main/lite/main.ts`).

## Add a tab

This is how it works today. #57 will replace most of it with a registry.

1. `shared/TabType.ts`: add the enum value without reusing a reserved number, then update `NEW_TAB_TYPES` and the title, icon and accelerator switches. Add Lite-compatible tabs to `LITE_COMPATIBLE_TABS`. Check that the accelerator letter is free.
2. Write `hub/controllers/<Name>Controller.ts` (`TabController`) and `shared/renderers/<Name>Renderer.ts` (`TabRenderer`).
3. `hub/Tabs.ts`: add a case in `addTab`. Set an entry in `FIXED_CONTROL_HEIGHTS` if controls have a fixed height or need to be hidden.
4. `satellite.ts`: add the renderer case.
5. `www/hub.html`: add `controller<N>` and `renderer<N>`. `www/satellite.html`: add `renderer<N>`. `<N>` is the enum value.
6. Style it in `www/hub-tab-controls.css` (controls) or `www/renderers.css` (view), with the [stock look](decisions/2026-11-18-stock-advantagescope-look.md).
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
