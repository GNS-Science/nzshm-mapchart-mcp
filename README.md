# nzshm-mapchart-mcp

Map and chart windows on your desktop that Claude can draw in and read from, for free exploration of datasets.

Ask Claude to "put all NZ earthquakes of the last 30 years greater than M4 on a map", then "for area selections on that map, show an MFD bar chart with 0.1 bins". You will get a bar chart that automatically updates when you select areas on the map.

Everything runs on your machine. The base map is an offline NZ coastline. OpenStreetMap tiles are optional and are fetched only when you switch them on.

## Features

- **Charts**: tell Claude to draw any chart from data that you have or that Claude needs to compute first. Then select data points or ranges and ask Claude about them.
- **Maps** Ask Claude to draw 2D or 3D maps from your spatial data. Then select features or draw aeras and ask Claude about them.
- **Linked windows:** tell Claude to create charts or maps that automatically compute and draw data based on selection changes in other maps or charts.
- **Notes:** a Snapshot button saves screenshots with notes and data provenance into an HTML notebook you can print to PDF.

## Install

You need [Claude Code](https://claude.com/claude-code).

Linux and macOS:

```bash
curl -fsSL https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/latest/download/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/latest/download/install.ps1 | iex
```

The script:

1. Downloads the latest release for your platform.
2. Unpacks it to `~/.local/share/nzshm-mapchart` (or `%LOCALAPPDATA%\nzshm-mapchart` on Windows).
3. Registers it with Claude Code as the user-scope MCP server `nzshm-mapchart`.

Restart Claude Code afterwards.

On Linux the app is registered with `--no-sandbox`: an unpacked Electron app can't use Chromium's sandbox without root (and Ubuntu 24.04 and later block it). The app only loads its own pages.

To update, run the same command again. Quit Claude Code first on Windows, where the running app can't be replaced.

To uninstall:

```bash
curl -fsSL https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/latest/download/install.sh | sh -s -- --uninstall
```

```powershell
& ([scriptblock]::Create((irm https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/latest/download/install.ps1))) -Uninstall
```

or remove the folder and run `claude mcp remove --scope user nzshm-mapchart`.

To install a particular release, such as a prerelease, pass its tag: `sh -s -- --version v0.1.0-rc1`, or `-Version v0.1.0-rc1` on Windows.

Python is optional. Claude usually writes Python scripts for data processing and linked windows, so having it installed helps.

## Try it

- "Draw a map of the fault section participation rates in `<solution.zip>`."
- "Create an MFD chart for `<solution.zip>`, then a map of the fault sections in the magnitude range I select on the chart."
- "Plot all M3+ earthquakes within 50 km of Christchurch from 2010 to 2015, coloured by magnitude."
- "Show this lidar tile in 3D, coloured by class."
- "What's the mean slip rate of the sections I selected?"

## Development

To run from source, and for how it works, see [docs/development.md](docs/development.md).

## License

[MIT](LICENSE) © Earth Sciences New Zealand Te Whatu Ao
