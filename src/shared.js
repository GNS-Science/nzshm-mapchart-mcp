// Shared by the MCP tools: results, arguments common to several tools, and helpers for rows of data.
import { z } from 'zod';

// ---- results ----

// Non-integer numbers are sent with 8 significant digits, to save tokens.
const round = (_, v) => (typeof v === 'number' && !Number.isInteger(v) && Number.isFinite(v) ? Number(v.toPrecision(8)) : v);

export function json(value) {
    return { content: [{ type: 'text', text: JSON.stringify(value, round) }] };
}

/** A PNG, and "info" (e.g. which window it shows) as text after it. */
export function image(png, info) {
    return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }, ...(info ? [{ type: 'text', text: JSON.stringify(info) }] : [])] };
}

// ---- arguments ----

/** The "description" argument of map_show_layer, map_show_model and chart_show. */
export const describeArg = z.string().optional().describe('How the data was made, in a line: inputs with paths, method, filters, cut-offs. Describes snapshots in the notes');

/** The "map" and "chart" arguments of the tools that take one window. */
export const windowArgs = {
    map: z.string().optional().describe('Map id'),
    chart: z.string().optional().describe('Chart id'),
};

/** The window that "map" or "chart" names, as {kind, id}; {} (the current window) for neither. */
export function windowTarget({ map, chart }) {
    if (map !== undefined && chart !== undefined) throw new Error('Give "map" or "chart", not both.');
    return chart !== undefined ? { kind: 'chart', id: chart } : map !== undefined ? { kind: 'map', id: map } : {};
}

// ---- rows (feature properties, chart data) ----

/** Every key used by the rows (objects; nulls are skipped). */
export function fieldNames(rows) {
    const names = new Set();
    for (const r of rows) for (const k of Object.keys(r ?? {})) names.add(k);
    return [...names];
}

/** The row with only "fields" (all of it when not given). */
export function pickFields(row, fields) {
    return fields ? Object.fromEntries(fields.map((k) => [k, row?.[k]])) : row;
}

/** Count, min, max, mean and sum of each numeric property over all rows. */
export function numericStats(rows, fields) {
    // A Map, so property names like __proto__ are ordinary keys.
    const stats = new Map();
    for (const r of rows) {
        for (const k of fields ?? Object.keys(r ?? {})) {
            const v = r?.[k];
            if (typeof v !== 'number' || !Number.isFinite(v)) continue;
            let s = stats.get(k);
            if (!s) stats.set(k, (s = { count: 0, min: Infinity, max: -Infinity, mean: 0, sum: 0 }));
            s.count++;
            s.sum += v;
            if (v < s.min) s.min = v;
            if (v > s.max) s.max = v;
        }
    }
    for (const s of stats.values()) s.mean = s.sum / s.count;
    return Object.fromEntries(stats);
}
