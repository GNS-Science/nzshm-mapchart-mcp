// Chart tools. Each chart is a Vega-Lite spec in its own window, called through a "view"
// object with the same interface as a map window (see mcp.js).
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { numericStats, pickFields } from './layers.js';
import { json } from './results.js';
import { describeArg } from './notes.js';
import { modeSchema, whereSchema } from './select.js';

export const CHART_INSTRUCTIONS = `Charts: chart_show draws a Vega-Lite spec in its own window, one per chart id. The user selects by gesture (drag a range, click a line for its series, click points; shift-click adds). When they refer to a chart or their selection in it, call chart_get_state first; chart_select selects rows for them.`;

const DATA_TYPES = { '.csv': 'csv', '.tsv': 'tsv', '.json': 'json' };

/** The text of a data file and its type; the window parses it. */
function readDataFile(file) {
    const type = DATA_TYPES[path.extname(file).toLowerCase()];
    if (!type) throw new Error(`Unsupported data file "${file}": use .csv, .tsv or .json.`);
    return { text: fs.readFileSync(file, 'utf8'), type };
}

/**
 * Registers the chart_* tools.
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {(opts: {id: string, title: string, onClosed: () => void, onFocus: () => void, onChange: () => void}) => object} chartView
 *   makes the window of one chart: a view (ensure, isOpen, request, screenshot) plus setTitle
 *   and close. onClosed is called when the user closes it, onFocus when they bring it forward,
 *   onChange when they change the selection.
 * @param {{onChange?: (id: string) => void, onActive?: (id: string) => void, onRemoved?: (id: string) => object[], usage?: (id: string) => object, readers?: (id: string) => string[],
 *          onNotes?: (id: string, msg: object) => Promise<object>}} [hooks]
 *   called when a chart's selection changes, when it becomes the active chart, and when a chart is removed or closed (returns the
 *   links removed with it); usage gives the links a change to the chart touches, for results;
 *   readers gives the ids of the links that read the chart; onNotes handles the window's notes buttons.
 * @returns {{state: (id: string) => Promise<object>, update: (id: string, out: {title?: string, spec?: object, path?: string}) => Promise<object>,
 *            notice: (id: string, notice: {key: string, text: string|null}) => Promise<void>,
 *            screenshot: (id?: string) => Promise<{png: Buffer, id: string}>, png: (id?: string, scale?: number) => Promise<{png: Buffer, id: string}>, svg: (id: string) => Promise<string>, list: () => object[]}}
 *   for links: a chart's state with all selected rows, a redraw with a new spec and/or data,
 *   and a notice (a failed run) shown over the chart; for the screenshot tool: a PNG of a chart
 *   (the active one by default); for get_state: the charts.
 */
export function registerChartTools(server, chartView, hooks = {}) {
    // id -> { chart, view, stale }. The charts as sent to their windows: the source of truth,
    // so a new window (after a crash) can be drawn again.
    const charts = new Map();
    let active = null; // the chart last shown or brought forward by the user

    /** The chart "id", or the active one. */
    function entry(id) {
        const e = charts.get(id ?? active);
        if (!e) throw new Error(id ? `No chart "${id}".` : 'No chart is shown.');
        return e;
    }

    function open(chart) {
        const { id } = chart;
        const e = { chart, stale: true };
        e.view = chartView({
            id,
            title: chart.title,
            onClosed: () => forget(id),
            onFocus: () => activateChart(id),
            onChange: () => hooks.onChange?.(id),
            onNotes: (msg) => hooks.onNotes?.(id, msg),
        });
        charts.set(id, e);
        return e;
    }

    function activateChart(id) {
        active = id;
        hooks.onActive?.(id);
    }

    function forget(id) {
        charts.delete(id);
        if (active === id) active = [...charts.keys()].at(-1) ?? null;
        return hooks.onRemoved?.(id) ?? [];
    }

    // Shows the chart's window, drawing the chart first if the window may not show it: it is
    // new or closed, the chart changed, or a request failed without an answer. Returns
    // setChart's result when it drew. Drawing twice (parallel calls) does no harm.
    async function ready(e) {
        if (!e.view.isOpen()) e.stale = true;
        await e.view.ensure();
        if (!e.stale) return null;
        const { id, title, spec, data } = e.chart;
        const shown = await e.view.request('setChart', { id, title, spec, data });
        e.stale = false;
        return shown;
    }

    // Runs fn on the chart's window, drawing it first if needed. A failure the page did not
    // answer with (timeout, crash) leaves the window in an unknown state, so it is redrawn next time.
    async function call(e, fn) {
        try {
            await ready(e);
            return await fn();
        } catch (err) {
            if (!err.fromPage) e.stale = true;
            throw err;
        }
    }

    server.registerTool(
        'chart_show',
        {
            description:
                'Draw a Vega-Lite chart in its own window, or replace the chart with this id. Data: a file "path" or spec.data.values, not spec.data.url. ' +
                'Single and layered specs without width/height fill the window. Lines and areas get hoverable points; marks without a tooltip get one of the source fields. ' +
                'Gesture selections: drag a "range" along x (a box on scatter plots), click a line or area for its series ("line"), or click a point, bar or slice ("points"); ' +
                'the result\'s selectModes lists those offered. Concat, facet and repeat charts get none, and specs with their own selections keep them ("custom"; give them "fields" or "encodings" so they map to source rows). ' +
                'Result "links" lists links that read or redraw this chart: check whether they need rewriting.',
            inputSchema: {
                id: z.string().describe('Chart id'),
                title: z.string().optional().describe('Window title (default: the id)'),
                description: describeArg,
                spec: z.record(z.string(), z.unknown()).describe('Vega-Lite spec'),
                path: z.string().optional().describe('Absolute path to a .csv, .tsv or .json file; spec.data.format may add options, e.g. {"property": "rows"}'),
            },
        },
        async ({ id, title, description, spec, path: file }) =>
            json({ shown: await show({ id, title: title ?? id, description: description ?? null, spec, data: file ? readDataFile(file) : null, file: file ?? null }), ...hooks.usage?.(id) }),
    );

    // Draws a chart, opening its window if needed; on failure the chart stays as it was.
    async function show(chart, { activate = true } = {}) {
        const { id } = chart;
        const previous = charts.get(id);
        const e = previous ?? open(chart);
        const before = { chart: e.chart, stale: e.stale || !e.view.isOpen() };
        Object.assign(e, { chart, stale: true });
        let shown;
        try {
            shown = await ready(e);
        } catch (err) {
            if (!previous) {
                forget(id);
                e.view.close();
            } else {
                // A page that rejects the chart still shows the one it had.
                Object.assign(e, { chart: before.chart, stale: before.stale || !err.fromPage });
            }
            throw err;
        }
        e.view.setTitle(chart.title);
        if (activate) activateChart(id); // a link's redraw leaves the active chart as it is
        return shown;
    }

    server.registerTool(
        'chart_remove',
        { description: 'Remove a chart and close its window, with the links that read or redraw it ("removedLinks").', inputSchema: { id: z.string() } },
        async ({ id }) => {
            const e = entry(id);
            const removedLinks = forget(id);
            e.view.close();
            return json({ removed: id, charts: [...charts.keys()], ...(removedLinks.length && { removedLinks }) });
        },
    );

    server.registerTool(
        'chart_get_state',
        {
            description:
                'One chart: source row count and fields, stats over all rows, the selected source rows with stats (count, sum, min, max, mean), ' +
                'and selectMode: "range", "line", "points", "rows" (from chart_select), "none", or "custom" (the spec\'s own selections).',
            inputSchema: {
                id: z.string().optional().describe('Chart id (default: the active chart)'),
                fields: z.array(z.string()).optional().describe('Only return and summarise these fields'),
                limit: z.number().int().nonnegative().optional().describe('Max rows in each row list (default 50)'),
                rows: z.boolean().optional().describe('Also return all source rows'),
            },
        },
        async ({ id, fields, limit = 50, rows = false }) => {
            const e = entry(id);
            const state = await call(e, () => e.view.request('getState', { fields, rows }));
            return json(summarise({ ...state, id: e.chart.id, title: e.chart.title }, fields, limit));
        },
    );

    server.registerTool(
        'chart_select',
        {
            description:
                'Select source rows in a chart as if the user had: by "rows" (indices) and/or "where" (on source and calculated fields; both must match), or "clear": true. ' +
                'Marks of other rows fade, except aggregates (e.g. a summed bar) and series lines. The user\'s next gesture replaces it. Not for "custom" charts. ' +
                'Links that read the chart run ("linksRun"). Returns the match count and the selection as chart_get_state does.',
            inputSchema: {
                id: z.string().optional().describe('Chart id (default: the active chart)'),
                rows: z.array(z.number().int()).optional().describe('Source row indices (0-based, in data order)'),
                where: whereSchema.optional(),
                mode: modeSchema,
                clear: z.boolean().optional().describe('Clear the selection instead'),
                fields: z.array(z.string()).optional().describe('Only return and summarise these fields'),
                limit: z.number().int().nonnegative().optional().describe('Max selected rows returned (default 20)'),
            },
        },
        async ({ id, rows, where, mode, clear, fields, limit = 20 }) => {
            if (clear && (rows || where)) throw new Error('"clear" takes no rows or where.');
            if (!clear && !rows && !where) throw new Error('Give "rows" or "where" to pick rows, or "clear": true.');
            const e = entry(id);
            const { matched } = await call(e, () => e.view.request('setSelection', { rows, where, mode, clear: !!clear }));
            hooks.onChange?.(e.chart.id);
            const state = await call(e, () => e.view.request('getState', { fields }));
            const { chart, selectedCount, selected, selectedStats } = summarise({ ...state, id: e.chart.id, title: e.chart.title }, fields, limit);
            const linksRun = hooks.readers?.(e.chart.id) ?? [];
            return json({ matched, chart, selectedCount, selected, selectedStats, ...(linksRun.length && { linksRun }) });
        },
    );

    return {
        /** PNG of the active chart or chart "id", with the status bar (selection and sums). */
        async screenshot(id) {
            const e = entry(id);
            return { png: await call(e, () => e.view.screenshot()), id: e.chart.id };
        },
        /** High-resolution PNG of the active chart or chart "id": the chart alone, at "scale" times its size. */
        async png(id, scale = 2) {
            const e = entry(id);
            const url = await call(e, () => e.view.request('png', { scale }));
            return { png: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), id: e.chart.id };
        },
        /** SVG of chart "id" (the chart alone, without the status bar). */
        async svg(id) {
            const e = entry(id);
            return call(e, () => e.view.request('svg'));
        },
        /** The charts, for get_state. hidden: the window is closed or minimised. */
        list: () =>
            [...charts.values()].map((e) => ({
                type: 'chart',
                id: e.chart.id,
                title: e.chart.title,
                open: e.view.isOpen(),
                hidden: !e.view.isOpen() || e.view.isVisible?.() === false,
                active: e.chart.id === active,
            })),
        /** How the chart's data was made: its description and data file. */
        about(id) {
            const { description, file } = entry(id).chart;
            return { description, file };
        },
        async state(id) {
            const e = entry(id);
            const state = await call(e, () => e.view.request('getState', {}));
            return summarise({ ...state, id: e.chart.id, title: e.chart.title }, undefined, Infinity);
        },
        // A new spec and/or data file; whichever is not given is kept. A new spec with its own
        // inline data drops the old data file.
        async update(id, { title, description, spec, path: file }) {
            const old = charts.get(id)?.chart;
            if (!old && !spec) throw new Error(`No chart "${id}" yet: the script must print a "spec" to create it.`);
            const keep = !file && !spec?.data?.values;
            const data = file ? readDataFile(file) : keep ? old?.data ?? null : null;
            const chart = { id, title: title ?? old?.title ?? id, description: description ?? old?.description ?? null, spec: spec ?? old.spec, data, file: file ?? (keep ? old?.file : null) ?? null };
            return show(chart, { activate: !old });
        },
        // Shows or clears ({key, text: null}) a notice over the chart. A closed chart needs none.
        async notice(id, notice) {
            const e = charts.get(id);
            if (!e || (!notice.text && !e.view.isOpen())) return;
            await call(e, () => e.view.request('notice', notice));
        },
    };
}

/**
 * What chart_get_state returns, from the window's state: { chart: {id, title, selectMode,
 * rowCount, fields}, stats (over all rows), selected (the selected source rows), and rows
 * (all source rows, only when asked for) }.
 */
export function summarise({ id, title, selectMode, rowCount, fields: names, stats, selected, rows }, fields, limit) {
    const pick = (r) => pickFields(r, fields);
    return {
        chart: { id, title, selectMode, rowCount, fields: names },
        stats, // the window gives them for "fields" only
        selectedCount: selected.length,
        selected: selected.slice(0, limit).map(pick),
        selectedStats: numericStats(selected, fields),
        ...(rows && { rows: rows.slice(0, limit).map(pick) }),
    };
}
