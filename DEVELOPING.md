# Developing mur-voir

mur-voir uses Electron and TypeScript. Its Lite build runs in a browser. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code fits together and [docs/GLOSSARY.md](docs/GLOSSARY.md) for terms.

## Install and run

Install Node.js 22.18 or newer and npm, then run:

```sh
npm install
npm run compile
unset ELECTRON_RUN_AS_NODE
npm start
```

The `postinstall` script runs `installElectron.mjs` and `getLicenses.mjs`. These extract Electron and collect dependency licences.

`compile` writes the app bundles to `bundles/`. Unset `ELECTRON_RUN_AS_NODE` so Electron launches the app.

## Check changes

```sh
npm run typecheck
npm run knip
npm test
node --test tools/mock-backend/test/*.test.ts
npm run cellular-smoke
npx prettier --check README.md DEVELOPING.md CONTRIBUTING.md
```

The test runner bundles `test/**/*.test.ts` and runs Node's test runner. Pass a path filter to select tests, for example `npm test -- laps`.

`npm run knip` fails on unused files, dependencies and exports, and CI runs it. `knip.json` lists the entry points, which must change when a bundle or worker is added in `rolldown.config.mjs`. Its `ignoreIssues`, `ignoreDependencies` and `ignoreBinaries` entries are the allowlist.

Files inherited from upstream keep their original Littleton Robotics header. New mur-voir files carry the MUR header: see `file-header-config.json` and `file-header.txt`.

## Run the mock backend

```sh
npm run mock-backend
```

Open File > Connect (Cmd/Ctrl+K), choose MUR Telemetry and enter `http://localhost:8090`.

For valid laps, start the backend with the lap counter at normal speed:

```sh
npm run mock-backend -- --lap-counter --speed 1
```

High speeds mark every lap invalid. Stop the backend with Ctrl+C.

## Connect live sources

File > Connect offers MUR Telemetry, 900 MHz radio and MQTT direct (debug). The available sources come from `src/hub/dataSources/LiveSourceRegistry.ts`.

The window title shows `address (Searching)` while connecting, `address` while receiving data, `address (No car data)` when the backend is connected without fresh car data, and `address (Error)` after a connection error.

MUR Telemetry uses HTTP and WebSocket endpoints. 900 MHz radio reads the base radio over USB serial and needs no address. MQTT uses a `ws://` or `wss://` broker URL. The MQTT prompt accepts a topic filter, mapping, optional username and password, and a raw CAN timestamp option. Credentials last for the session. Mapping settings persist per broker.

MQTT and the radio bridge remain available until `telemetry-api` carries real car data. See the [radio bridge instructions](tools/radio-bridge/README.md) and [MQTT debug publisher](tools/mqtt-mock/README.md).

## Open files

File > Open Log(s) opens MF4, candump with DBC, CSV, JSONL and WPILOG files. Import workers live in `src/hub/dataSources/`; `HistoricalDataSource.ts` selects the worker for each extension.

CAN decoding uses bundled mur-msgs DBCs unless you select a DBC folder in Preferences. Candump files use the `.log` extension.

Every importer and live source takes field keys, enum fields and metadata from `src/hub/dataSources/can/SignalCatalogue.ts`. A signal's key is the path the live backend sends, `/vehicles/mur27/can<bus>/<message>/<signal>`; the module documents how it picks the bus. `LegacyKeys.ts` moves layouts saved with the older `<NODE>/<Signal>` keys.

## Use tabs and laps

The available tabs are Line Graph, Track and laps, Trackside, Cells, Table, Statistics, Console, Video, Points, Driver Inputs, Car Dynamics, Metadata and Documentation. Points plots data in 2D.

Track and laps offers Map, Laps and adjustable Split views with shared lap setup. Use Laps to choose a reference lap and overlays. Line Graph offers log time, lap time and distance on its x axis. Missing stretches in numeric traces use a dotted bridge.

Trackside has readout tiles, an optional stock graph and critical limits saved with the layout. DBC fault monitoring stays active across desktop tabs. See [the cellular guide](docs/cellular-telemetry.md) for operator instructions.

## Verify and release

`npm run cellular-smoke` launches the real Electron app headlessly with a separate profile. It checks five-minute history, wire subscriptions, outage/restart recovery, duplicate delivery and saved layouts for Track and laps, Trackside, Driver Inputs and Car Dynamics. Add `-- --soak-seconds 960` for a real-time long-session check or `-- --executable /path/to/mur-voir` to test an unpacked build.

Live lap analysis keeps at most 30 seconds of context beyond the log's retention boundary, then rebuilds against the retained log. This preserves incremental updates between checkpoints instead of scanning the whole window on each one-second trim. Plot retention is unchanged. Use `--retention-seconds 330` with a soak to exercise the boundary sooner.

The Build workflow runs the checks on Node 22 and packages macOS, Windows, Linux and Lite. A `v` tag matching `package.json` publishes the checked installers and checksums after every job passes. Add `docs/release-notes/<version>.md` before tagging. Desktop artifacts are unsigned.

All jobs run on [Blacksmith runners](https://docs.blacksmith.sh/blacksmith-runners/overview). Enable the Blacksmith GitHub App for this repository before merging changes to the runner labels. Linux and Windows use the smallest 2 vCPU runners; macOS uses the smallest 6 vCPU runner, pinned to macOS 15. Each host builds both target architectures, matching the existing cross-compilation setup.

Pull requests, pushes to `mur-voir/main` and version tags run CI. Feature-branch pushes wait for a PR, avoiding duplicate push and PR builds. The checks include dashboard and mock-backend unit tests, formatting, type checking, a dead-code check, desktop/WASM compilation, Lite browser checks and a two-minute cellular soak. CI also verifies macOS disk images, runs the packaged arm64 macOS app headlessly and tests the extracted standalone Lite ZIP. After publishing a tagged release, it downloads every asset and verifies the checksums. Build artifacts expire after one day; smoke-test screenshots and logs are retained for seven days. Published release downloads do not expire with CI artifacts.

To run the longer retention check, select **Actions > Build > Run workflow** and set `soak_seconds` to `960`. It uses the same 330-second retention window to exercise trimming and lap-cache checkpoints. Normal PR runs use `120` seconds.

Blacksmith's free allowance is shared across the organisation and measured in 3,000 x64 2 vCPU minutes per month. Windows minutes count twice and macOS minutes count twenty times. These workflows use no paid cache add-ons. They do not impose an account spending cap; check usage and billing settings in the Blacksmith dashboard to stay within the free allowance.

## Build and serve Lite

```sh
npm run lite-build
npm run lite-serve -- --port 5808 --backend http://127.0.0.1:8090
```

Open `http://localhost:5808/`. See [lite/README.md](lite/README.md) for what is in `lite/`. The Node server serves the Lite build and proxies HTTP and WebSocket requests under `/api/` to the backend. MUR Telemetry defaults to the page's origin. Use `wss://` for MQTT when the page uses HTTPS.

The browser file picker opens logs locally. Preferences and the current layout persist in browser local storage.

### Hosted Lite deployment

After the Build workflow verifies a push to `mur-voir/main`, it publishes the tested Lite ZIP and its
SHA-256 manifest to [the Lite build feed](https://melbourne-university-motorsports.github.io/mur-voir/).
The hosting VM checks the feed every five minutes. Packaged downloads on GitHub Releases still use
manually created version tags.

The VM runs `tools/lite-serve/deploy.py` as `azureuser` from
`/opt/headscale/mur-voir-lite/deploy.py`. The script verifies the ZIP, installs it in `releases/`, and
switches only the Lite service. If the new container fails its health check, the script restores the
previous Compose config. Read deployment logs with `journalctl -t mur-voir-lite-deploy`. After
investigating a failed build, remove `.failed-release` in the deployment directory to retry it.

For a manual rollback, pause the deployer's crontab entry first. In `/opt/headscale/mur-voir-lite`,
restore the appropriate `compose.yaml.before-*` backup and run
`docker compose up -d --no-deps --wait mur-voir-lite`. Resume the crontab entry when the build feed
points at the version you want the VM to serve.

Run the Lite smoke check with:

```sh
npm run lite-smoke
```

The smoke check builds Lite, starts isolated servers and Chromium, checks the connection and file flow, then closes them. Install its browser with `npx playwright install chromium` if needed.
