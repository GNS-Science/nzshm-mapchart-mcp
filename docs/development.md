# Development notes

For installing a release, see the [README](../README.md). This page covers running from source and how the app works.

Local map and chart windows for Claude. It is an Electron app (Leaflet maps, Vega-Lite charts) that is also an MCP server.

Claude sends it GeoJSON to draw. You click features or draw areas on the map, and Claude can then read what you selected ("what's in the area I highlighted?").

Everything runs on your machine. The base map is an offline NZ coastline built from OpenSHA's boundary data. OpenStreetMap tiles are an optional layer and are fetched only when you tick it.

```
Claude Code ──stdio (MCP)──▶ Electron main process ──IPC──▶ map windows (Leaflet), one per map id
                                                   └──IPC──▶ chart windows (Vega-Lite), one per chart
```

## Setup

Node 24 and Yarn 4 (through corepack, which pins the version in `package.json`), as in the other NSHM repos:

```bash
corepack enable
yarn install         # copies the renderer libraries into vendor/
yarn test            # unit tests
yarn lint            # ESLint (eslint.config.js)
yarn smoke           # starts the real app (Electron downloads its binary on first use), calls every tool, saves a screenshot
```

`.yarnrc.yml` only installs package versions that are at least 7 days old (`npmMinimalAgeGate`), except for NSHM packages.

On Linux (Ubuntu 24.04 and later), Electron from `node_modules` aborts with a `chrome-sandbox` error until its sandbox helper is setuid root. Run this after each Electron download:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

Register the source checkout with Claude Code (user scope, so it's available in every project). Use the full path of the checkout, and `electron.exe` on Windows:

```bash
claude mcp add --scope user nzshm-mapchart -- "<repo>/node_modules/electron/dist/electron" "<repo>"
```

Restart Claude Code, then ask for a map, for example "draw me a map of the fault section participation rates in <solution.zip>".

The map window opens on the first map call. Every map tool takes an optional `map` id; `map_show_layer` with a new id opens another map window with its own layers. Without an id, map tools use the active map: the one last drawn on with `map_show_layer`, or the map window you last brought forward (`main` at first), as chart tools do with the active chart. Their results say which map they used. Closing a map window only hides it; the next call to that map brings it back.

Each chart opens in its own window. Closing a chart window removes the chart. The server stops when Claude Code exits.

### 3D views

`map_show_layer` with a new map id and a 3D `view` opens a 3D window (deck.gl) with a free orbit camera that can look from any angle, including from below z = 0. Left-drag pans, right-drag or ctrl-drag rotates about the point under the pointer, and scroll zooms.

- `"view": "3d-map"` is for geographic data: GeoJSON in longitude/latitude with z in metres up, projected with Web Mercator to true metres around the data. OpenStreetMap tiles (loaded only around the data) and the NZ coastline lie on the ground; the tiles veil what is on the far side of the ground.
- `"view": "3d-plain"` is a plain 3D scene for shapes that are not on a map: coordinates are x, y, z in any one unit, used as they are, with no tiles or coastline. `map_set_view` then takes `center` as `[y, x]`, `bounds` as `[[ymin, xmin], [ymax, xmax]]`, and `zoom` as log2 of pixels per unit.

`map_show_model` shows LAS/LAZ point clouds (lidar) in a 3D window, decoded in the main process with loaders.gl's laz-rs loader (which reads LAS 1.4, as NZ lidar from LINZ and OpenTopography is) and drawn with `PointCloudLayer`. Give `crs: "nztm"` for points in NZTM2000 metres to place them on the map; otherwise the cloud is centred on `position` ([x, y, z] in plain mode, default [0, 0, 0]; [lon, lat, metres] in map mode, default the middle of New Zealand), with an optional `scale` and `rotation` ([pitch, yaw, roll] in degrees). `skip` keeps every Nth point (use about 10 for a 480 × 720 m lidar tile of ~9 million points), `pointSize` is in pixels, and noise points (classes 7 and 18) are dropped. `color` gives a cloud one colour; otherwise `colorBy` picks: `rgb` (the file's own colours), `class` (lidar classes: ground by elevation on the turbo colour map, low, medium and high vegetation in light, mid and dark green, buildings and bridges red, water blue, everything else grey) or `height` (elevation on turbo). The default is `rgb` if the file has colours, else `class` if it is classified, else `height`. Elevation colours use one range shared by all clouds in the window, so adjacent tiles match. Hovering over a point shows its class. `classes` keeps only points of some classes (e.g. `[2]` for bare ground), and `bands: {step: 1, count: 10}` colours elevations in 1 m bands, each the next colour of a rainbow that repeats every 10 bands, like contours. The vertical exaggeration slider stretches them too. `map_remove_layer` removes clouds as well. Mesh files (glTF, OBJ, PLY, STL) are not supported.

In both, `style.zScale` multiplies z (e.g. `-1000` when z is depth in km) and `style.extrudeBy` extrudes polygons by a property. The window has a vertical exaggeration slider (and a tile opacity slider in map mode). Zooming to a layer fits its whole 3D box. `map_set_view` takes `pitch` (0 straight down, 90 level, 180 straight up from below) and `bearing`. Every map tool works on a 3D window, but you cannot draw shapes there. `node scripts/smoke3d.mjs` checks both modes with the real app and saves screenshots.

## Tools

| Tool | What it does |
|---|---|
| `get_state` | All map and chart windows (id, title, which is active, which are hidden or minimised, map layers, and the links to and from each), the window last used, and the notes folder |
| `map_show_layer` | Add or replace a GeoJSON layer (inline `geojson` or a file `path`). Can colour by a property: numeric with a colour map and a linear or log scale, or text as categories |
| `map_show_model` | Add or replace a LAS/LAZ point cloud in a 3D map window (see above) |
| `map_remove_layer` | Remove one layer (or point cloud), a list of them, or all (`all: true`) |
| `map_set_view` | Move to a centre and zoom, to bounds, or to fit a layer |
| `map_get_state` | View, layers, selected features (with properties; `fields` and `limit` narrow them) and stats per layer over all of them, drawn shapes and last click, for one map |
| `map_select` | Set the selection, as if you had clicked: features of a layer by index, property tests (`where`) and/or area (`within`: the drawn shapes, the visible map, or a given geometry); replace, add to or remove from the selection, or clear it. Returns the selection with stats |
| `chart_show` | Draw or replace a [Vega-Lite](https://vega.github.io/vega-lite/) chart in its own window, with data from a CSV/TSV/JSON file `path` or inline in the spec |
| `chart_remove` | Remove a chart, closing its window (`get_state` lists the charts) |
| `chart_get_state` | The active chart (last shown, or the chart window you last brought forward) or the given one: row count, fields, stats over all rows, and the source rows you selected with their stats (count, sum, min, max, mean); `rows: true` also returns all source rows |
| `chart_select` | Set a chart's selection by source row index and/or property tests (`where`); replace, add to or remove from it, or clear it. Other marks fade; your next gesture replaces it |
| `screenshot` | PNG of a map (`map`, without the selection panel) or a chart (`chart`, with the status bar and its selection sums), so Claude can see it; by default the window last drawn on or brought forward |
| `link_create` | Link two windows: when you change the selection or drawn shapes in the source (map or chart), a script is run and the target (map layer or chart) is redrawn from its output |
| `link_list`, `link_remove` | List the links (runs, last run, last error), remove one |
| `notes_add` | Add a snapshot of a window to the notebook (see [Notes](#notes)), with an optional note (when you ask Claude to) |
| `export` | Write a map or chart to files for a document (see [Exporting](#exporting)) |

Reusing an id replaces the layer, point cloud, chart or link with that id. On a map, layers and point clouds share one set of ids, so a new layer replaces a point cloud with its id, and the other way round.

In a map window:
- Click a feature to select it; shift-click adds to the selection.
- The toolbar on the left draws markers, rectangles and polygons, and can edit or delete them.
- The panel on the right lists the selected features' properties.

In a chart window:
- What you select depends on the gesture; a new selection replaces the old one, and clicking empty space or double-clicking clears it:
  - **Range**: drag along the x axis, numbers or categories (a box on scatter plots). Dragging inside a range draws a new one.
  - **Line**: click a line or area to select the whole series (a colour or detail group, or the whole chart if it has one series); shift-click adds.
  - **Points**: click single points, bars or slices; shift-click adds.
- Line and area charts always show their data points, and hovering any point, bar or slice shows its values.
- Charts whose spec defines its own selection keep it instead; concatenated and faceted charts have none. A chart offers only the selections it can support (e.g. no range on a pie chart, no line on a bar chart).
- The status bar sums the chart's value field (y, pie slice size, or bar size) over the selected rows, split by colour category when there is one.
- Selections and the CSV/JSON download links use the chart's source rows, before any aggregation or filtering in the spec. A selected bar that sums many rows selects all of them.

## Notes

Map and chart windows have a **Snapshot** button (in the map's side panel, above a chart).

- **Snapshot** saves a screenshot of the window (what the `screenshot` tool shows), described by how its data was made, e.g. "MFD of the joint solution C:/…/solution.zip" or "PGA 2% in 50 years, and fault section participation rates cut off at 80%". You can then add a note to it.
- The description comes from the `description` Claude gives each layer, point cloud and chart when it draws them (`map_show_layer`, `map_show_model`, `chart_show`), one line per layer when a map has several. Without one, the data file is named. A window redrawn by a link also says which window and script drive it.
- The first snapshot opens the document in your browser, once you have added your note or skipped it. Refresh the page to see later snapshots.
- Everything goes in one folder, the notebook:
  - `notes.html`: the running document, rewritten on every change. Print it from the browser for a PDF.
  - `notes.json`: the entries (time, window, note, description), each with the facts at the time: layers and their sources, links, view, selection count and stats. For reuse elsewhere.
  - `001-map-main.png`, `002-chart-mfd.png`, …: the screenshots; charts also get an SVG (`002-chart-mfd.svg`), linked under the image in `notes.html`.
- The notebook folder is `<date>_<time>_<pid>` (when the server started, and its process id) under `NZSHM_NOTES_DIR` if set, else under `Documents/nzshm-mapchart-notes`, so each server (each Claude Code session) has its own notes.

## Exporting

`export` writes a window (`map`, `chart`, or the current one) to files that a document can include, for example when you ask Claude to write up the session:

- `<name>.png`: a chart alone (without the status bar) at twice its size, or a map area at the display's full resolution.
- `<name>.svg`: charts only. Maps are drawn on a canvas (2D) or with WebGL (3D), so there is no vector version.
- `<name>.md`: the text the notes would show: a heading, the optional note (`text`), the image and the description (how the data was made; `description` replaces it).

`path` must be absolute. It is either a folder (an existing one, or a path ending in `/`), where the files are named `chart-<id>` or `map-<id>`, or a file stem such as `/docs/figs/mfd` (a `.png`, `.svg` or `.md` extension is dropped). If any of the files exists, `-1`, `-2`, … is added to the stem, so the files keep one name and nothing is overwritten. The result gives the paths and the Markdown. Exports don't go in the notebook.

## Linked windows

A link makes one window follow another. Ask for example "create an MFD plot for the ruptures that intersect with the selection in the current map", or "draw a map of ruptures that match the selected magnitude ranges in the current plot". Claude writes a script and links the windows with `link_create`; from then on the target redraws by itself when you change the selection.

- Each time you click, shift-click, draw, edit or delete a shape in a map, or change a chart selection, the server waits until you stop (300 ms) and runs the script once, with the source window's state as JSON on stdin. Changes made while it runs are handled by one more run with the latest state.
- The script prints one JSON object: the arguments for redrawing the target, as for `map_show_layer` (e.g. `{"path": "ruptures.geojson"}`) or `chart_show` (`{"spec": …}` and/or `{"path": "mfd.csv"}`). What it leaves out is kept from the target as it is; `{}` leaves the target alone.
- `link_create` runs the script once straight away, and only makes the link if that works. Later failures (non-zero exit, bad JSON, over 60 s) leave the target as it was; `link_list` shows the last error, with the end of the script's stderr.
- When Claude changes a window that links use (`map_show_layer`, `map_remove_layer`, `chart_show`), the result lists them under `links`: `readBy` (links reading that window, whose scripts may need rewriting) and `drawnBy` (links that redraw what was changed, and will replace the change on their next run). `chart_remove` removes the links of that chart and lists them under `removedLinks`.
- Your selection changes start a run, and so do selections Claude sets with `map_select` or `chart_select` (their results list the links under `linksRun`). Other changes by Claude, and the link's own redraws, don't, so a link can't trigger itself. Closing a chart removes its links.
- Each run is a new process, so a script that loads a big solution should cache what it needs in a file.
- The script runs without a permission prompt each time; you approve it once, when Claude calls `link_create`.

## Building a release

```bash
yarn dist            # builds into release/ for the current platform
```

`scripts/build.mjs` copies the renderer libraries into `vendor/`, bundles the main process with esbuild into `dist/main.js` (with the laz-rs wasm next to it) and writes `dist/THIRD_PARTY_NOTICES.md` from the bundled and vendored packages. electron-builder then packages only `dist/`, `vendor/`, `src/renderer/`, `src/preload.cjs` and `assets/` (see `build` in `package.json`), as `release/<platform>-unpacked/` and an archive: `nzshm-mapchart-<os>-<arch>.tar.gz` on Linux and macOS, `.zip` on Windows. The Linux archives have one top-level folder of the same name; the Windows zip has the files at its top, and the macOS tar.gz has `nzshm-mapchart.app`. On macOS, `LICENSE` and `THIRD_PARTY_NOTICES.md` are in the app's `Contents/Resources` (files directly in `Contents/` break the code signature). All npm packages are dev dependencies, since none ship as `node_modules`.

To smoke-test a build, point the smoke scripts at its binary. On Linux they add `--no-sandbox`, because an unpacked build's `chrome-sandbox` is not setuid root:

```bash
NZSHM_MAPCHART_BIN=release/linux-unpacked/nzshm-mapchart node scripts/smoke.mjs
NZSHM_MAPCHART_BIN=release/linux-unpacked/nzshm-mapchart node scripts/smoke3d.mjs
```

To try the install script on a local build without touching your own registration, give it the archive and a temporary home:

```bash
HOME=$(mktemp -d) sh install.sh --archive release/nzshm-mapchart-linux-x64.tar.gz
```

`install.ps1` takes `-Archive <zip>` the same way.

### Releasing

1. Set `version` in `package.json` (e.g. with `yarn version 0.2.0`), and add a `## [0.2.0]` section to `CHANGELOG.md` ([Keep a Changelog](https://keepachangelog.com/en/1.1.0/)).
2. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.

`.github/workflows/release.yml` checks that the tag matches the `package.json` version and that `CHANGELOG.md` has an entry for it, builds and smoke-tests on each platform, and creates the GitHub release with the archives, `install.sh`, `install.ps1` and the changelog entry. A version with a suffix (`0.1.0-rc1`) becomes a prerelease. To try the build without releasing, run the workflow by hand from the Actions tab ("Run workflow", any branch).

To test a published release as users install it, run the "Install test" workflow by hand (`.github/workflows/install-test.yml`), with a tag such as `v0.1.0-rc1` or empty for the latest release. On Linux (x64, arm64), Windows (in Windows PowerShell 5.1) and macOS (arm64, and x64 on an Intel runner), it downloads the install script from the release and runs it as the README says, checks that Claude Code has the installed binary registered (Claude Code doesn't check the connection in CI's untrusted folder), runs both smoke tests against the installed binary, installs again as an update, and uninstalls.

Optionally, install the pre-push hook, which refuses to push a version tag that has no changelog entry:

```bash
ln -s ../../hooks/pre-push-changelog .git/hooks/pre-push
```

## Layout

| Path | Contents |
|---|---|
| `src/main.js` | Electron entry point; starts the MCP server on stdio |
| `src/mcp.js` | Tool definitions |
| `src/layers.js` | Layer store, GeoJSON validation, styles, spatial queries (pure Node) |
| `src/charts.js` | Chart tool definitions |
| `src/notes.js` | The notebook (notes.json, notes.html, screenshots), snapshot descriptions and the notes tools (pure Node) |
| `src/export.js` | The export tool: a window to PNG, SVG and Markdown files (pure Node) |
| `src/shared.js` | Shared by the tools: results, common arguments, row helpers (field names, stats) |
| `src/links.js` | Links between windows: runs a script on each change and redraws the target |
| `src/window.js` | Window lifecycle and the request/reply channel to a page (used by map and chart windows) |
| `src/preload.cjs` | The narrow IPC bridge exposed to the pages |
| `src/laz-rs.js` | Imports loaders.gl's laz-rs LAS/LAZ loader by file path, so esbuild can bundle it |
| `src/renderer/` | The map page (Leaflet, Geoman drawing tools, colour maps), the 3D map page (`map3d.html`, `map3d.js`, deck.gl) and the chart page (`charts.html`, `charts.js`) |
| `scripts/vendor.mjs` | Copies the renderer libraries the pages load into `vendor/` (runs on `yarn install` and `yarn start`) |
| `hooks/pre-push-changelog` | Optional git hook: no version tag without a changelog entry (from nshm-github-actions) |
| `scripts/build.mjs` | Builds `dist/` and `vendor/` for electron-builder (`yarn dist`) |
| `install.sh`, `install.ps1` | The install scripts users run (attached to each release) |
| `assets/nz-coastline.js` | Generated by `yarn build:coastline` from `../opensha` boundary data |

## Windows quirks handled

These are why some of the code looks the way it does:

- **stdin:** Electron's `process.stdin` does not read piped input on Windows, so `main.js` reads file descriptor 0 through a `net.Socket`.
- **Startup:** `app.whenReady()` must not be awaited at the top level of an ES-module entry point, because it deadlocks.
- **Painting:** Windows stops painting a window that other windows cover. Native occlusion detection and background throttling are turned off so screenshots are current.
- **Map moves:** the map is moved without animation when Claude moves it. In an unfocused window Leaflet's zoom animation may never finish, and Leaflet ignores further moves while one is running.
- **stdout:** stdout carries the MCP protocol, so all console output, including the page's, goes to stderr.

## Demo prompts

- draw participation rates for "<solution.zip>" south of -32 lat
- do a hazard overlay for joint hazard, PGA 10% 50years
- create a layer for the sections that carry 70% of the participation rate
- (select a hazard cell)
- for the selection, show the sections that would have had the strongest impact on the hazard
- for "<solution.zip>", create an mfd chart, then create a map that shows all fault sections (coloured by participation rate) that are selected on the chart. if nothing is selected, show all sections
- draw a graph of all M3+ earthquakes in a 50km radius around christchurch from 2010 to 2015. colour data points by magnitude type if they are not all the same. use geonet's box query as the radius query is broken.
- create a new chart that shows weekly bins of event count with count axis in log. for each individually selected event in the current chart, fit an omori curve. also add an omori sum curve
