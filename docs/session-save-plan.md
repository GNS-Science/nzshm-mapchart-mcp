# Saving and restoring sessions (scoping)

Status: proposal, not implemented.

## Goal

Let the user come back to a session later, or hand it to a colleague, and get back the map windows, layers, charts and links, along with the scripts and data that made them.

Requirements:
- **Neutral about sources.** The server doesn't know where data comes from or what language the scripts are in, and it should stay that way.
- **Restore always works.** Bringing back what was on screen must not depend on scripts or environments still working.
- **Rebuildable.** Where a script made something, it should be possible to run it again, for example on a new solution.zip.
- **Safe.** Loading a session must not run commands without the user knowing.

## The idea

A saved session is a folder holding two things:
1. **A snapshot of what's on screen**, written by the server. It needs no knowledge of where the data came from, so restoring always works.
2. **The recipe for each piece**, recorded by Claude when it creates it: which script, which inputs and which environment. This lets you rebuild a piece instead of only replaying it.

The server stores recipes without interpreting them. That keeps it neutral about language and data source.

## The session folder

```
my-session/
  session.json      # manifest (server writes it)
  SESSION.md        # what the user asked for and why (Claude writes it)
  scripts/          # data scripts and link scripts
  data/             # snapshot: every layer's GeoJSON, chart specs and data
  env/              # pyproject.toml + uv.lock, requirements.txt, package.json, renv.lock…
```

Sketch of the manifest:

```jsonc
{
  "format": "nzshm-mapchart-session/1",
  "inputs": [   // files outside the folder: recorded, not copied
    { "id": "solution", "path": "C:/runs/NZSHM22_.../solution.zip", "sha256": "…", "size": 123 }
  ],
  "envs": [
    { "id": "py", "files": ["env/pyproject.toml", "env/uv.lock"],
      "setup": [["uv", "sync", "--project", "env"]] }
  ],
  "windows": [
    { "kind": "map", "id": "main", "view": "2d", "camera": { "...": "..." }, "active": true,
      "layers": [{ "id": "sections", "args": { "style": {}, "name": "…" },
                   "data": "data/map.main.sections.geojson",
                   "recipe": { "command": ["uv", "run", "scripts/sections.py", "${input:solution}"],
                               "env": "py", "outputs": ["data/sections.geojson"] } }],
      "models": [{ "id": "tile1", "args": { "skip": 10 }, "path": "${input:lidar1}" }],
      "selection": [ "…" ], "drawn": { "type": "FeatureCollection" } },
    { "kind": "chart", "id": "mfd", "spec": "data/chart.mfd.vl.json", "data": "data/chart.mfd.csv", "recipe": { "...": "..." } }
  ],
  "links": [{ "id": "mfd", "source": { "...": "..." }, "target": { "...": "..." },
              "command": ["uv", "run", "scripts/link_mfd.py"], "cwd": ".", "env": "py" }]
}
```

Rules:
- Paths inside the folder are relative to it.
- Outside files are listed under `inputs` with a hash. If you move or share the folder, they can be pointed elsewhere and changes are detected.
- `${input:x}` stands for an input's path and is replaced on load.

## Server changes

- **`session_save({dir, title?})`**
  - Writes `session.json` and copies each layer's GeoJSON and each chart's spec and data into `data/`. The server already keeps all of this in memory: the layer store has `geojson` and `input`, the chart store has `spec` and `data`, and links have `command` and `cwd`.
  - Point clouds are referenced by path and hash, not copied. A flag could copy them.
  - Link scripts outside the folder are copied into `scripts/` and their commands rewritten. This covers scripts Claude forgot to put in the folder.
- **`session_load({dir, remap?})`**
  - Rebuilds windows, layers, charts, cameras and selections from the snapshot. This is quick and needs no scripts or environment.
  - Does **not** start links. It returns them as "pending", together with the `envs` setup commands and any inputs that are missing or changed. Links run arbitrary commands, and a session folder may come from someone else, so Claude starts them with the existing `link_create` once the environment is ready. That also test-runs each one.
- **An optional `recipe` argument** on `map_show_layer`, `map_show_model` and `chart_show`: `{command, env?, inputs?, outputs?, note?}`. The server only stores it.
- **Small gap:** no tool can set drawn shapes yet. The renderer needs a `setDrawn` so drawings come back. Selections can already be restored with `map_select` and `chart_select` by index.

## How Claude works when it first creates a map or chart

This would be a new paragraph in the server instructions, plus an update to the nzshm-solutions skill, which currently says to put scripts in the scratchpad. The scratchpad is temporary and belongs to one Claude session, so that is the main thing to change.

1. **Choose a session folder at the first step that produces data**, for example `<cwd>/map-sessions/<slug>/`, and write scripts and outputs there instead of the scratchpad.
2. **Write scripts that can be rerun:** inputs as arguments, outputs to files, no paths specific to one session. Load caches from next to the script, as link scripts already do.
3. **Record the environment the scripts need.** Default per language:
   - **Python:** PEP 723 inline metadata (`# /// script` with dependencies), run with `uv run script.py`, so each script carries its own environment. Use a `pyproject.toml` + lock in `env/` when there is a shared environment.
   - **Python built on an existing project such as solvis:** record that project as an input, with its path and git commit, and `poetry run` as the command.
   - **Node:** `package.json` and its lock file. **R:** `renv.lock`.
   - **Stdlib only:** no environment needed.
4. **Pass `recipe` on each show call** that came from a script. Data Claude typed by hand doesn't need one; the snapshot covers it.
5. **Keep `SESSION.md` up to date** with what the user asked for. A later Claude needs the intent, not just the commands.

## How Claude restores a session

1. `session_load({dir})`: the windows come back from the snapshot straight away.
2. Read `SESSION.md` and the pending list.
3. For each environment, run its `setup` commands. Ask first if they install anything.
4. Call `link_create` for each pending link and report any that fail.
5. Optionally rebuild: if an input changed, or the user asks ("same maps, new solution"), rerun the recipes with the remapped inputs and show the results again.

This could live in the server instructions, or in a small `map-session` skill if it gets long.

## Options rejected

- **Replaying the tool-call log** (the debug `ToolLog`): it includes failed and replaced calls and large inline GeoJSON, and it doesn't capture user gestures.
- **The server managing environments itself:** that breaks language neutrality. The server records commands; Claude runs them.
- **A dependency graph between recipes:** each recipe is one self-contained command run in order. Making it a build system isn't worth it.

## Open questions

- **Autosave:** should the server save `session.json` (not the data) on every change, so a crash or forgotten save loses nothing?
- **Point clouds:** copy them by default, or only reference them?
- **Default folder:** under the project, or under `~/nzshm-mapchart/sessions/`?
