# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-15

### Added

- `export` tool: writes a window to files for a document, such as a session summary that Claude writes: a high-resolution PNG, an SVG for charts, and Markdown with the text the notes would show. Existing files are never overwritten: `-1`, `-2`, … is added to the name.

### Changed

- Electron 45 (was 44).

## [0.1.0] - 2026-12-10

### Changed

- Install scripts find Claude Code in `~/.local/bin` when it isn't on the PATH yet, and explain how to install it or register the app from the VS Code extension.
- `install.ps1` takes the release to install from `NZSHM_MAPCHART_VERSION` when piped to `iex`.
- README: installation requirements, where the app works, and uninstalling on Windows.

## [0.1.0-rc1] - 2026-12-08

### Added

- MCP server for Claude Code with map windows (2D Leaflet with the NZ coastline, and 3D deck.gl views) and Vega-Lite chart windows.
- Selections and drawn shapes that Claude can read and set.
- Linked windows: a script redraws a map layer or chart when the selection in another window changes.
- LAS/LAZ point clouds in 3D views.
- Notes: snapshots with notes and data provenance in an HTML notebook.
- Builds for Linux (x64, arm64), macOS (arm64, x64) and Windows (x64) on GitHub Releases.
- Install scripts (`install.sh`, `install.ps1`) that download the latest build and register it with Claude Code.
