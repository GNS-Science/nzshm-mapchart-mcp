# Public release plan

Status: steps 0–2 done, 3–6 open. Tracks [issue #1](https://github.com/GNS-Science/nzshm-mapchart-mcp/issues/1).

## 0. Decisions

- The repo is public, so installers can download from `releases/latest/download/<asset>` without a token.
- The `nzshm-solutions` skill was removed. The installers don't install a skill.
- License: MIT, the same as [nzshm-opensha](https://github.com/GNS-Science/nzshm-opensha). All dependencies are permissive and MIT-compatible.

## 1. License

- `LICENSE` (MIT, Earth Sciences New Zealand), and `license` in `package.json`.
- Binary bundle: the same license. CI adds `THIRD_PARTY_NOTICES.md`, generated from the production dependencies (e.g. with `license-checker`), next to Electron's own `LICENSES.chromium.html`. The notices credit the coastline data (OpenSHA boundaries, Apache-2.0).

## 2. README split

- The old README, which is mostly implementation detail, is now `docs/development.md`, with personal paths and the skill section removed.
- The new `README.md` covers what the app is, its features, install, update and uninstall, requirements, example prompts and the license.

## 3. Slim the build

See [packaging-plan.md](packaging-plan.md), "Slimming the build".

1. `scripts/vendor.mjs` copies the 9 renderer files into `vendor/` (gitignored). The 3 HTML pages load them from there instead of `../../node_modules/...`. The renderer packages move to `devDependencies`.
2. esbuild bundles `src/main.js` into `dist/main.js`. The laz-rs wasm and its JS are copied next to the bundle, and `src/pointcloud.js` resolves them from there.
3. electron-builder config:
   - `electronLanguages: ['en-US']`
   - targets: `dir`, then tar.gz on Linux and macOS (`.app`) and zip on Windows
   - ad-hoc signing on macOS
   - `files` limited to `dist/`, `vendor/`, `src/renderer`, `assets`
4. `npm run dist` builds it. Expect about 120 MB compressed per platform. `npm start` must keep working from source.

## 4. Install scripts

`install.sh` (Linux, macOS) and `install.ps1` (Windows). Each one:

1. Detects the OS and architecture.
2. Downloads `nzshm-mapchart-<os>-<arch>.<ext>` from the latest release.
3. Replaces `~/.local/share/nzshm-mapchart` or `%LOCALAPPDATA%\nzshm-mapchart`.
4. Runs `claude mcp remove nzshm-mapchart`, then `claude mcp add --scope user nzshm-mapchart -- <binary>`.

`--uninstall` removes the folder and the registration. The scripts are also attached to each release, so the one-liner URLs stay stable.

## 5. GitHub workflows

The reusable workflows in [nshm-github-actions](https://github.com/GNS-Science/nshm-github-actions) are for Python/uv projects (tox, `uv build`, PyPI), so they can't build an Electron app on an OS matrix. We follow the same conventions and reuse these pieces from it:

- [`GNS-Science/changelog-reader-action`](https://github.com/GNS-Science/changelog-reader-action) checks that `CHANGELOG.md` has a `## [x.y.z]` section for the tag, and provides it as the release body. This means adding a `CHANGELOG.md`, in Keep a Changelog format.
- [`GNS-Science/action-gh-release`](https://github.com/GNS-Science/action-gh-release) creates the release and uploads the assets.
- The `hooks/pre-push-changelog` hook (optional, local) blocks pushing a tag that has no changelog entry. Mention it in `docs/development.md`.
- Conventions: `actions/checkout@v7`, `shell: bash`, `timeout-minutes`, and the Slack failure message for scheduled runs if we add one.

If other NSHM repos need Node, `test.yml` could later become a `node-run-tests.yml` reusable workflow in nshm-github-actions.

- **`test.yml`** (on push and PR): runs `npm ci && npm test` on ubuntu, windows and macos. Ubuntu also runs `npm run smoke` and `scripts/smoke3d.mjs` under `xvfb-run`.
- **`release.yml`** (on a `v*` tag):
  1. Checks that the tag matches the `package.json` version, and runs the changelog reader.
  2. Builds on a matrix of linux-x64, linux-arm64, win-x64, mac-arm64 and mac-x64: `npm ci`, `npm run dist`, then packaging. Each build uploads its asset as a workflow artifact.
  3. Smoke-tests the packaged binary over stdio, at least on Linux and Windows.
  4. A final job downloads all the artifacts and runs `action-gh-release` with the assets, the install scripts and the changelog entry as the body.

## 6. Risks to check in packaged builds

- **Windows:** the GUI-subsystem exe has to work over stdio. `src/main.js` reads fd 0; test it with a real `claude mcp add`.
- **Linux:** on Ubuntu 24 and later, an unpacked Electron hits the AppArmor/SUID `chrome-sandbox` error. Either register with `--no-sandbox`, or document the AppArmor fix.
- **macOS:** `curl` downloads skip quarantine. Check that the ad-hoc signature runs on arm64.

## Order

1. Steps 0–2.
2. `test.yml`.
3. Step 3.
4. `release.yml`.
5. Step 4.
6. Test release `v0.1.0-rc1`.
7. `v0.1.0`.
