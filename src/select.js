// Shared by map_select and chart_select: the "where" filter and how a pick changes a selection.
// src/renderer/charts.js has a copy of whereTest, since the chart page evaluates it on its rows.
import { z } from 'zod';

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const whereSchema = z
    .record(z.string(), z.union([scalar, z.array(scalar), z.object({ min: z.number().optional(), max: z.number().optional() }).strict()]))
    .describe('Property tests, all must pass: {"name": "Alpine"} equals, {"partition": ["CRUSTAL", "HIKURANGI"]} is one of, {"rate": {"min": 1e-4, "max": 1e-2}} in a range (inclusive)');

export const modeSchema = z
    .enum(['replace', 'add', 'remove'])
    .optional()
    .describe('"replace" (default) makes the matches the selection, "add" adds them to it, "remove" takes them out of it');

/** A test of one row (an object of properties) for a "where" filter. */
export function whereTest(where) {
    const tests = Object.entries(where).map(([k, want]) => {
        if (Array.isArray(want)) {
            const set = new Set(want);
            return (r) => set.has(r?.[k]);
        }
        if (want !== null && typeof want === 'object') {
            const { min = -Infinity, max = Infinity } = want;
            return (r) => typeof r?.[k] === 'number' && r[k] >= min && r[k] <= max;
        }
        return (r) => r?.[k] === want;
    });
    return (r) => tests.every((t) => t(r));
}

/**
 * The selection after a pick: "replace" gives the picked items, "add" appends the ones not
 * yet selected, "remove" drops them. Items are compared by key(item).
 */
export function combine(current, picked, mode = 'replace', key = String) {
    if (mode === 'replace') return picked;
    const pickedKeys = new Set(picked.map(key));
    if (mode === 'remove') return current.filter((s) => !pickedKeys.has(key(s)));
    const have = new Set(current.map(key));
    return [...current, ...picked.filter((s) => !have.has(key(s)))];
}
