# Packaging and installing for users

Status: implemented: the slimmed build (`npm run dist`), the release workflow and the install scripts (`install.sh`, `install.ps1`). Progress is tracked in [release-plan.md](release-plan.md).

## Goal

Users on Linux, Windows and macOS can install the server into Claude Code without Node, npm or a clone of this repo. They run one install script, and it fetches the latest release for their platform and sets everything up.

## Requirements

- **No Node needed.** Ship the Electron app as a native build for each platform. Electron carries its own runtime.
- **One script per shell.** `install.sh` for Linux and macOS, and `install.ps1` for Windows. Users get it with a one-liner (`curl … | sh`, `irm … | iex`).
- **The script does the whole install:**
  1. Detects the OS and architecture (x64, arm64).
  2. Downloads the latest release asset for that platform.
  3. Unpacks it to a per-user folder: `~/.local/share/nzshm-mapchart` on Linux and macOS, or `%LOCALAPPDATA%\nzshm-mapchart` on Windows.
  4. Registers the server with `claude mcp add --scope user nzshm-mapchart -- <binary>`.
- **Updating means re-running the script.** It replaces the old install.
- **Releases live on GitHub Releases.** CI builds the app for each platform, and the script downloads from `releases/latest/download/<asset>`. Downloading without a token needs a public repo, or a public repo just for releases.
- **macOS: ad-hoc signing is enough.** Downloading with `curl` doesn't add the quarantine attribute, so Gatekeeper doesn't check the app. Apple Silicon still needs an ad-hoc signature, which electron-builder adds by default. Notarize only if browser downloads have to work.

## Build size

Measured from `node_modules` on Linux, 2026-12-08. There's no packaging config yet.

| Part | Unpacked | Compressed |
|---|---|---|
| Electron runtime (fixed) | 283 MB | ~117 MB |
| `node_modules` without Electron | ~160 MB | |
| `src` + `assets` | 0.5 MB | |

Packaged as it is, a build would be about 440 MB unpacked, or about 170 MB compressed.

Every dependency is used, but most of what's in `node_modules` never runs:
- **Renderer libraries** are loaded as one prebuilt file each, yet whole package trees would ship:

  | Package | Tree | File the app loads |
  |---|---|---|
  | `@deck.gl/core` + `layers` | 68 MB | 1.0 MB |
  | `vega` + `vega-lite` + `vega-embed` | 31 MB | 0.8 MB |
  | `leaflet` + `leaflet-geoman` | 16 MB | 0.45 MB |
- **Main-process libraries** carry code paths the app doesn't use:
  - `@modelcontextprotocol/sdk` (28 MB) is mostly its HTTP transport stack (hono, express, ajv). The app only uses stdio.
  - `@loaders.gl/las` (28 MB) includes apache-arrow (11 MB) and laz-perf. The app only uses the laz-rs loader and its wasm.
  - `zod` is 8 MB on disk, of which only a few hundred KB is used.

## Slimming the build

1. Copy the 9 renderer files (the JS and CSS that the HTML pages load from `node_modules`) into a `vendor/` folder at build time. Point the HTML pages at them, and move those packages to `devDependencies`.
2. Bundle the main process into one file with esbuild. Copy the laz-rs wasm and its JS next to the bundle, since `src/pointcloud.js` imports them by file path.
3. Set `electronLanguages: ['en-US']` in electron-builder (saves about 8 MB of locales).

This shrinks the app's own files to about 5 MB, so a build comes to about 115–120 MB compressed per platform. Almost all of that is the Electron runtime.

## To check

- Stdio works in the packaged builds, especially Windows, where the build is a GUI-subsystem app. `src/main.js` already reads fd 0 directly.
- Link scripts are written by Claude in whatever language is installed (usually Python), so document Python as optional.
