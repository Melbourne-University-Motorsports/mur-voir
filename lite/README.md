# `lite/`

This folder holds the static files of the browser build and two ways of serving them. For what differs between Lite and the desktop app, see [ARCHITECTURE.md](../docs/ARCHITECTURE.md).

## `static/`

The web root. `index.html`, `popups.css`, `icons/` and the `www` link to `../../www` are committed. `npm run lite-build` adds `bundles/` and `bundledAssets/`.

## Serving it

**Use `tools/lite-serve/main.mjs`** (`npm run lite-serve`). It needs Node.js only. It serves `static/` and proxies HTTP and WebSocket requests under `/api/` to the telemetry backend (`--backend`), so MUR Telemetry can use the page's own address. It proxies `/video/` to the car camera's WHEP server (`--video`, default port 8889 on the backend's host). The Lite ZIP that CI builds contains it with `static/`, and CI smoke-tests the unzipped archive.

`lite_server.py` is upstream AdvantageScope's Python server. Compared with `lite-serve`:

|                              | `tools/lite-serve`       | `lite_server.py`               |
| ---------------------------- | ------------------------ | ------------------------------ |
| Runtime                      | Node.js                  | Python with `requirements.txt` |
| `/api/` proxy to the backend | Yes                      | No                             |
| `/video/` proxy to mediamtx  | Yes                      | No                             |
| Logs from the host's disk    | No, `/logs` is empty     | With file access enabled       |
| Asset upload                 | No                       | With file access enabled       |
| Port                         | 5808, `--port` to change | 5808                           |

The Python server enables file access on Systemcore or when started with `--enable-file-access`. This lets any client read logs on the host and upload assets.

## `ipk/`

Upstream's packaging of `lite_server.py` as an IPK for an FRC Systemcore, still under AdvantageScope names. `ipk/build.sh` builds it by hand. No npm script or CI job runs it, CI does not ship it or `lite_server.py`, and mur-voir does not test either.
