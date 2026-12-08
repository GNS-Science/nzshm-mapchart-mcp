# Public release plan

Status: steps 0–5 done (✅); First dry run: linux-x64, linux-arm64 and win-x64 built and passed both smoke tests (so Windows stdio works); macOS failed to sign, fixed since. Second dry run: all five build, and all four smoke-tested ones pass (mac-arm64 included, so the ad-hoc signature runs). `v0.1.0-rc1` released (prerelease, all five builds): the Linux x64 install from it works (download, registration, smoke test, uninstall). A stray `nz-coastline.js` was attached, because the release job downloaded the builds into the repo's `assets/`; fixed (`release-assets/`) and removed from the release. The Windows install from it works too (see step 6). Next: the macOS install. Items marked ⬜ are open. Tracks [issue #1](https://github.com/GNS-Science/nzshm-mapchart-mcp/issues/1).

## 0. Decisions ✅

- The repo is public, so installers can download from `releases/latest/download/<asset>` without a token.
- The `nzshm-solutions` skill was removed. The installers don't install a skill.
- License: MIT, the same as [nzshm-opensha](https://github.com/GNS-Science/nzshm-opensha). All dependencies are permissive and MIT-compatible.

## 1. License

- ✅ `LICENSE` (MIT, Earth Sciences New Zealand), and `license` in `package.json`.
- ✅ Binary bundle: `LICENSE` and `THIRD_PARTY_NOTICES.md` sit next to Electron's own `LICENSES.chromium.html`. `scripts/build.mjs` writes the notices from the packages esbuild bundled (its metafile) and the vendored ones, plus the coastline data (OpenSHA boundaries, Apache-2.0). The vendored files are prebuilt bundles; their own license comments cover what they include (e.g. d3 in vega).

## 2. README split ✅

- The old README, which is mostly implementation detail, is now `docs/development.md`, with personal paths and the skill section removed.
- The new `README.md` covers what the app is, its features, install, update and uninstall, requirements, example prompts and the license.

## 3. Slim the build ✅

See [packaging-plan.md](packaging-plan.md), "Slimming the build".

1. `scripts/vendor.mjs` copies the 9 renderer files, and Leaflet's 5 images, into `vendor/` (gitignored). It runs on `postinstall` and `prestart`. The 3 HTML pages load them from there.
2. `scripts/build.mjs` bundles `src/main.js` with esbuild into `dist/main.js` (1.6 MB, ESM, `electron` external, a `require` shim for CommonJS dependencies). `src/laz-rs.js` imports the laz-rs loader by file path so it gets bundled; the wasm is copied to `dist/`, where `src/pointcloud.js` looks first. `src/window.js` finds `src/renderer` and `src/preload.cjs` from `app.getAppPath()`.
3. electron-builder config (`build` in `package.json`): `electronLanguages: ['en-US']`; targets `dir` plus tar.gz on Linux and macOS, zip on Windows; `artifactName: nzshm-mapchart-${os}-${arch}.${ext}` (`os` is `linux`, `mac` or `win`); ad-hoc signing on macOS (`identity: '-'`); `files` limited to `dist/`, `vendor/`, `src/renderer`, `src/preload.cjs` and `assets`; `extraMetadata.main` points at `dist/main.js`; `publish: null`. All npm packages are now dev dependencies, so no `node_modules` ships.
4. `yarn dist` builds it. Linux x64: 279 MB unpacked, app.asar 4.5 MB, tar.gz 118 MB. The Linux archives have one top-level folder (`nzshm-mapchart-linux-x64/`), which the install script must strip; the Windows zip has none; the macOS tar.gz has `nzshm-mapchart.app/` at its top. `yarn start` still runs from source.
5. The smoke scripts take `NZSHM_MAPCHART_BIN` to test a packaged binary (`--no-sandbox` added on Linux). Both pass on the Linux x64 build, 3D and LAS point clouds included.

Found: the packaged Linux binary aborts without `--no-sandbox` (the SUID `chrome-sandbox` error, step 6), also on this dev machine.

## 4. Install scripts ✅

`install.sh` (Linux, macOS) and `install.ps1` (Windows). Each one:

1. Detects the OS and architecture.
2. Downloads `nzshm-mapchart-<os>-<arch>.<ext>` from the latest release.
3. Replaces `~/.local/share/nzshm-mapchart` or `%LOCALAPPDATA%\nzshm-mapchart`.
4. Runs `claude mcp remove nzshm-mapchart`, then `claude mcp add --scope user nzshm-mapchart -- <binary>`.

`--uninstall` removes the folder and the registration. The scripts are also attached to each release, so the one-liner URLs stay stable.

Done:
- Both unpack into `<folder>.new` and swap it in, so a failed download or unpack leaves the old install. On Windows the swap fails while the app runs (the exe is locked); the script then says to quit Claude Code.
- On Linux the binary is registered with `--no-sandbox` (step 6).
- `--version <tag>` / `-Version` installs a given release: `releases/latest` skips prereleases, so `v0.1.0-rc1` needs it. `--archive <file>` / `-Archive` installs a local build, for testing.
- Without `claude` on the PATH, they install and print the `claude mcp add` command.
- `install.ps1` never calls `exit` (it would close the window under `iex`), and runs `claude` with stderr not turned into errors (PowerShell 5.1). On Windows on Arm it installs the x64 build.
- macOS: under Rosetta, `install.sh` still picks arm64; it clears the quarantine attribute in case.
- Tested: `install.sh` under dash with the local Linux x64 build in a temporary `HOME` (install, re-install, uninstall; `claude mcp get` shows it connected); `install.ps1` parsed and run in Linux PowerShell with a fake zip (install, re-install, uninstall, a 404 under `iex`). The Windows `claude mcp add` and the macOS paths are untested until the rc.
- `release.yml` now fails if an asset or script is missing (`fail_on_unmatched_files: true`).

## 5. GitHub workflows

The reusable workflows in [nshm-github-actions](https://github.com/GNS-Science/nshm-github-actions) are for Python/uv projects (tox, `uv build`, PyPI), so they can't build an Electron app on an OS matrix. We follow the same conventions and reuse these pieces from it:

- [`GNS-Science/changelog-reader-action`](https://github.com/GNS-Science/changelog-reader-action) checks that `CHANGELOG.md` has a `## [x.y.z]` section for the tag, and provides it as the release body. This means adding a `CHANGELOG.md`, in Keep a Changelog format.
- [`GNS-Science/action-gh-release`](https://github.com/GNS-Science/action-gh-release) creates the release and uploads the assets.
- The `hooks/pre-push-changelog` hook (optional, local) blocks pushing a tag that has no changelog entry. Mention it in `docs/development.md`.
- Conventions: `actions/checkout@v7`, `shell: bash`, `timeout-minutes`, and the Slack failure message for scheduled runs if we add one.

If other NSHM repos need Node, `test.yml` could later become a `node-run-tests.yml` reusable workflow in nshm-github-actions.

- ✅ **`test.yml`** (on push to main, PR, manual): runs `yarn install --immutable && yarn test` on ubuntu, windows and macos (Node 24). Ubuntu then runs `scripts/smoke.mjs` and `scripts/smoke3d.mjs` under `xvfb-run`, after turning off the AppArmor userns restriction, and uploads the screenshots. It passes in CI, 3D included. The smoke scripts now pass `env: process.env` to Electron, because the MCP SDK otherwise drops `DISPLAY`.
- ✅ `CHANGELOG.md` with a `## [0.1.0]` section (no date yet; add it when tagging).
- ✅ `hooks/pre-push-changelog` copied from nshm-github-actions, and described with the release steps in `docs/development.md`.
- ✅ **`release.yml`** (on a `v*` tag, or run by hand with a `dry-run` input, default on):
  1. `version` job: the tag must equal the `package.json` version; a version with a `-` suffix is a prerelease. The changelog reader fails without a matching `CHANGELOG.md` entry (it also runs on manual runs, against the `package.json` version).
  2. `build` job, matrix: linux-x64 (`ubuntu-latest`), linux-arm64 (`ubuntu-24.04-arm`), win-x64 (`windows-latest`), mac-arm64 and mac-x64 (both `macos-latest`; x64 is cross-built, which works without native modules). `yarn install --immutable`, `yarn dist <platform> <arch>`, then the archive is uploaded as a workflow artifact.
  3. Smoke test: the archive is unpacked and `scripts/smoke.mjs` and `scripts/smoke3d.mjs` run against its binary (`NZSHM_MAPCHART_BIN`) on every build except mac-x64. Linux runs under `xvfb-run`, with `--no-sandbox`. This covers the Windows stdio and macOS ad-hoc signature risks of step 6.
  4. `release` job (tag, not dry-run): downloads the artifacts and runs `action-gh-release` with them, `install.sh` and `install.ps1`, and the changelog entry as the body.
- macOS: the notices go in `Contents/Resources` (`mac.extraResources`): as `extraFiles` they landed in `Contents/` and codesign failed ("code object is not signed at all, in subcomponent Contents/LICENSE").
- macOS ad-hoc signing needs `hardenedRuntime: false` (electron-builder: otherwise library validation rejects Electron's own frameworks), now set.

## 5a. Yarn ✅

Moved from npm to Yarn 4 (corepack, `packageManager: yarn@4.18.0`), like nzshm-llm-tools and weka: `.yarnrc.yml` with `nodeLinker: node-modules` and the same 7-day `npmMinimalAgeGate` (replacing `.npmrc`'s `min-release-age=7`), and `yarn.lock` instead of `package-lock.json`. Differences from npm handled: Yarn doesn't install peer dependencies, so deck.gl's (`@loaders.gl/core`, `@luma.gl/core`, `engine`, `shadertools`) are now listed; and it doesn't run `pre*` scripts, so `start` runs `vendor.mjs` itself.

## 5b. Install test ✅

`install-test.yml`, run by hand with a release tag (or empty for the latest): on all five platforms, mac-x64 on an Intel runner (`macos-15-intel`), it installs with the README's commands, the install script downloaded from the release (`curl … | sh`, and `irm … | iex` in Windows PowerShell 5.1). Claude Code comes from its native installer, and is put on the PATH only after the install script ran, which so finds it in `~/.local/bin` as on a fresh machine. It then checks with `claude mcp get` that the registered command and arguments are the installed binary: in CI, `claude mcp get` reports "Not checked (folder not trusted)" instead of connecting (observed; the docs only describe this for `.mcp.json` servers). Then it runs both smoke tests against the installed binary, installs again as an update, and uninstalls. A workflow that only runs by hand can only be started once it's on `main`.

## 5c. Clients ✅

Checked against the Claude Code docs (2026-12-09): the app works wherever Claude Code runs, as user-scope servers in `~/.claude.json` are shared: the CLI, the VS Code and JetBrains extensions, and Claude Desktop's Code tab. Not in Claude Desktop's regular chat (its own `claude_desktop_config.json`, no file or shell access). The VS Code extension doesn't put `claude` on the PATH; JetBrains needs the CLI installed. So the README asks for the CLI (native installer), and the install scripts also look for `claude` where the native installer puts it (`~/.local/bin`, `%USERPROFILE%\.local\bin`), and without it print how to install it, or to add the server with `/mcp` in VS Code.

## 6. Risks to check in packaged builds ⬜

- ✅ **Windows:** the GUI-subsystem exe has to work over stdio. `src/main.js` reads fd 0. Installed `v0.1.0-rc1` with `install.ps1` (version from `$env:NZSHM_MAPCHART_VERSION`), registered and ran in Claude Code. The first 3D view after install was slow to open, and fast after a restart: a first-run cost (likely Defender scanning the new files, or the GPU shader cache).
- ✅ **Linux:** on Ubuntu 24 and later, an unpacked Electron hits the AppArmor/SUID `chrome-sandbox` error. `install.sh` registers with `--no-sandbox`.
- **macOS:** `curl` downloads skip quarantine. Check that the ad-hoc signature runs on arm64.

## Order

1. ✅ Steps 0–2.
2. ✅ `test.yml`, and the `release.yml` placeholder.
3. ✅ Step 3.
4. ✅ `release.yml`.
5. ✅ Step 4.
6. Test release `v0.1.0-rc1`, tagged on `chore/release`. The `CHANGELOG.md` entry is titled `[0.1.0-rc1]` for it; for 0.1.0, retitle it `[0.1.0] - <date>` and run `yarn version 0.1.0`.
7. `v0.1.0`.
