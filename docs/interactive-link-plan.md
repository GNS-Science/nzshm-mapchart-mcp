# Interactive links between charts and maps (scoping)

Status: a simple version of the recommended design below is implemented in `src/links.js` (see "Linked windows" in the README). Differences from this plan:
- One process per change (debounced 300 ms, only the latest change runs), not a long-lived worker. Scripts cache slow loads in a file.
- Any command (`["python", "script.py"]`, `["poetry", "run", "python", …]`), JSON on stdin and stdout.
- The output is not a list of tool calls but the arguments for redrawing one target (a map layer or a chart), merged over what the target has now and checked against the tool schemas.
- Loops: pages only report the user's own changes, and a run is skipped when the selection and drawn shapes are unchanged.

Before this, the map and chart windows were independent: a chart selection only reached the map when Claude read it with `chart_get_state`, reran a script and redrew the layer.

## Goal

Let the user say things like "show the ruptures that are selected in the chart" and have the map follow the selection automatically from then on.

Requirements:
- **Free-form.** The user describes an interaction in words, and Claude turns it into a link. The app must not limit links to a fixed menu of interaction types.
- **No precomputation.** The data a link needs, such as rupture → section membership, can't be prepared ahead of time; it has to be computed per selection.
- **Any direction.** Chart → map, map → chart, map → map, chart → chart.

## Options considered

### Generated JavaScript in the pages: rejected

- The map and chart are separate windows in separate renderer processes, so linking code would have to live in the main process or talk between pages through it.
- The data is too big for a page: a rupture query works over about 400k ruptures and a 100 MB `indices.csv`.
- The code would run with page permissions and can't be tested before it runs. A wrong field name would just mean the map never updates.

### Precomputed link tables or a SQL fact table: rejected

These need data prepared ahead of time: tables of selection key → feature → value, or a rupture × section fact table for DuckDB. That rules them out under the no-precomputation requirement. A handler (below) can still use DuckDB internally.

### Claude in the loop, woken by selection events: possible complement

The MCP server pushes "selection changed" into the Claude Code session, and Claude handles it like a new request.

- No generated code runs on its own, and every request gets Claude's full flexibility.
- Each change takes a full Claude turn (tens of seconds) and uses tokens, so it suits occasional updates, not following the selection while dragging.
- Depends on Claude Code's experimental support for MCP servers pushing messages into a session (channels). Check that the installed version supports it.

## Recommended design: links as generated Python handlers

From the user's free-form request, Claude writes a small Python file with one function. The function's output is a list of calls to the existing MCP tools:

```python
def handle(event):
    # event = {"source": "chart:joint1-mfd", "selected": [...source rows...], "state": {...}}
    ...  # any analysis: zipfile, numpy, solvis, duckdb
    return [{"tool": "map_show_layer", "args": {...}}]
```

New tools:
- `link_create({on: "chart:<id>" | "layer:<id>", handler: "<path>.py"})` registers a link. It first runs the handler on the current selection and refuses the link if the handler fails or returns invalid tool calls.
- `link_list` lists the links with their last run time and last error.
- `link_remove` removes a link.

Runtime behaviour:
- **Events:** the chart and map pages already track selections. Changes are sent to the main process, batched while the user drags, and only the latest one is processed.
- **Workers:** each link runs as one long-lived Python worker, exchanging JSON lines over stdin and stdout. The handler module stays loaded, so it can load a solution zip into memory once (rates, magnitudes, rupture → section arrays) and answer later selections in milliseconds to a second.
- **Applying results:** the returned tool calls are checked against the existing zod schemas and run through the same code as Claude's own tool calls. Handlers can't change the app's code or reach into the pages.
- **Feedback:** the window shows "updating…" while a handler runs, and errors appear in its status bar and in `link_list`, so Claude can fix the handler. Each run has a timeout.

Why this is not brittle:
- The app's code is fixed; only the handler is generated, and its output is limited to tool calls.
- The handler is tested before the link goes live, and Claude can also run it from the shell like any script.
- Failures are visible, not silent.

The two approaches combine well: Claude handles an interaction once in the loop, and when the user says "keep doing this automatically", it saves the logic as a handler.

## Risks and open questions

1. **Python environment:** should handlers use a project environment (for example solvis via Poetry) or plain `python` on the PATH? The app needs a configured interpreter path.
2. **Permissions:** a registered handler runs on every selection change without the permission prompt Claude's own commands get. Approve once at `link_create`; handlers are plain files the user can read.
3. **Speed:** should the map follow the selection while dragging, or is a short wait after letting go acceptable? Following while dragging needs the long-lived workers; a short wait allows one-off script runs.
4. **Resources:** each worker may hold a whole solution in memory, so links need a lifecycle (removed with their chart or layer, limit on concurrent workers).
5. **Loops:** a handler that updates the window its event came from could trigger itself. Ignore events caused by a link's own tool calls.
