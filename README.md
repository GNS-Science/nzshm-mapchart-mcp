# nzshm-mapchart-mcp

Lets Claude Code create chart and map windows, that Claude can draw in and read from, for free exploration of datasets.

## Features

- **Charts**: tell Claude to draw any chart from data that you have or that Claude needs to compute first. Then select data points or ranges and ask Claude about them.
- **Maps** Ask Claude to draw 2D or 3D maps from your spatial data. Then select features or draw aeras and ask Claude about them.
- **Point Clouds** rudimentary support for LAS/LAZ point clouds (lidar).
- **Linked windows:** tell Claude to create charts or maps that automatically compute and draw data based on selection changes in other maps or charts.
- **Notes:** a Snapshot button saves static charts and maps with notes and data provenance into an HTML notebook to keep track of your data exploration.

## Installation

You need [Claude Code](https://code.claude.com/docs/en/setup), with the `claude` command on your PATH. The script uses it to register the app. Install it with:

```bash
curl -fsSL https://claude.ai/install.sh | bash        # Linux, macOS
```

```powershell
irm https://claude.ai/install.ps1 | iex               # Windows
```

The app then works wherever Claude Code runs: in the terminal, the VS Code and JetBrains extensions, and the Code tab of Claude Desktop. It doesn't work in Claude Desktop's regular chat, which has its own MCP servers and no file or shell access.

The VS Code extension alone doesn't put `claude` on your PATH. Without it, the script installs the app and prints the command and path to register it; add it instead with `/mcp` in the extension's chat panel.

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
claude mcp remove --scope user nzshm-mapchart; Remove-Item -Recurse "$env:LOCALAPPDATA\nzshm-mapchart"
```

To install a particular release, such as a prerelease, pass its tag: `sh -s -- --version v0.1.0-rc1`. On Windows, set it first: `$env:NZSHM_MAPCHART_VERSION = 'v0.1.0-rc1'; irm … | iex`.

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
