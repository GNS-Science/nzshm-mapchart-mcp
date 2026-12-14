// The chart page: one Vega-Lite chart per window. Keeps the chart's source rows, matches
// the user's selection back to them, and answers requests through window.host.
(function () {
    const MODES = ['range', 'line', 'points'];
    // The selections this page adds; "rows" is set only by the server (chart_select), by source row.
    const PARAM = { range: 'select_range', line: 'select_line', points: 'select_points', rows: 'select_rows' };
    const SERIES = ['line', 'area', 'trail']; // marks drawn as one shape per series
    const SCATTER = ['point', 'circle', 'square', 'tick'];
    const ONE_SERIES = '_series'; // constant field that "line" selects a single-series chart by
    const ROW = '__row'; // source row index, added to the rows Vega gets
    const GROUPS = ['color', 'fill', 'stroke', 'strokeDash', 'shape', 'detail']; // channels that split a chart into series
    const POINT_CHANNELS = ['x', 'y', 'color', 'fill', 'stroke', 'shape', 'size', 'detail', 'theta', 'xOffset', 'yOffset'];
    const HINTS = {
        range: 'drag to select a range',
        line: 'click a line to select its series',
        points: 'click a point or bar to select it',
    };
    const OWN_HINTS = { point: 'Click marks to select them; shift-click adds.', interval: 'Drag to select a range; double-click clears.' };
    const DRAG = 4; // pixels a press must move to count as a drag
    // Vega event filters that tell what a click hit: a line or area (its series), or another mark.
    const SERIES_HIT = "(event.item.mark.marktype === 'line' || event.item.mark.marktype === 'area' || event.item.mark.marktype === 'trail')";
    const MARK_HIT = "event.item && event.item.mark.role === 'mark'";
    const HIT = { line: `${MARK_HIT} && ${SERIES_HIT}`, points: `${MARK_HIT} && !${SERIES_HIT}` };
    const panes = document.getElementById('charts');
    const status = document.getElementById('status');
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    /** The chart: { id, base, source, rows, modes, selections: string[], hint, view, vis }. view is set once drawn. */
    const c = { rows: [], selections: [] };

    // A press that moves DRAG pixels or more is a drag. Its moves are flagged (event.dragged)
    // before Vega sees them, so only drags draw a range, and the click that ends a drag is
    // dropped, so it does not also select the line or point it ends on.
    let press = null;
    addEventListener('pointerdown', (e) => (press = { x: e.clientX, y: e.clientY, dragged: false }), true);
    addEventListener(
        'pointermove',
        (e) => {
            if (!press || !e.buttons) return;
            press.dragged ||= Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG;
            e.dragged = press.dragged;
        },
        true,
    );
    addEventListener(
        'click',
        (e) => {
            if (press?.dragged) e.stopPropagation();
            press = null;
        },
        true,
    );

    async function setChart({ id, title, spec, data }) {
        const next = parse(spec, data);
        const modes = analyse(next.base);
        // If drawing fails, the page keeps the chart it had, as the server does.
        await draw(next, modes);
        Object.assign(c, { id, ...next, modes });
        showStatus();
        return { id, title, rows: next.rows.length, selectModes: modes ?? 'custom' };
    }

    /** Draws a parsed chart ({ base, source, rows }) with the selections for "modes" (none when the spec has its own). */
    async function draw({ base, source, rows }, modes) {
        // Vega adds fields to the rows it is given, so it gets a copy and the source rows stay
        // as read. Each copy carries its source row's index, which selections are mapped back by.
        const values = structuredClone(rows);
        values.forEach((r, i) => (r[ROW] = i));
        const full = { ...decorate(base, modes, rows[0]), ...(source && { data: { ...source, values } }) };
        const vis = document.createElement('div');
        vis.className = 'vis';
        // A chart sized to the window never needs scrollbars, and one appearing would resize
        // it, which hides the scrollbar again, in a loop.
        if (base.width === 'container') vis.classList.add('fill');
        panes.append(vis);
        let result;
        try {
            result = await vegaEmbed(vis, full, { actions: false, theme: dark ? 'dark' : undefined, patch: passBrush });
        } catch (e) {
            vis.remove();
            throw e;
        }
        c.view?.finalize();
        c.vis?.remove();
        const types = selectionTypes(full);
        const kinds = new Set(types.values());
        const hint = modes ? hintFor(modes) : [...kinds].map((k) => OWN_HINTS[k]).filter(Boolean).join(' ');
        const vgData = result.vgSpec?.data ?? [];
        const derived = await derive(values, vgData);
        Object.assign(c, { vis, view: result.view, datasets: vgData.map((d) => d.name), derived, selections: [...types.keys()], hint, ...measures(full) });
        for (const name of c.selections) {
            try {
                // Listeners are added after drawing, so only the user's selections report a change.
                c.view.addDataListener(`${name}_store`, () => {
                    scheduleStatus();
                    window.host.changed();
                });
            } catch {
                // a selection param that is not a store (e.g. a bound input)
            }
        }
    }

    /**
     * The rows (with their source row index) with the fields Vega-Lite adds to each row (time
     * units, calculate), or null if it adds none. Vega's own datasets have these only after
     * aggregating, when the row index is gone, so a selection on them is matched here.
     */
    async function derive(values, vgData) {
        const steps = vgData.flatMap((d) => d.transform ?? []).filter((t) => t.type === 'formula' || t.type === 'timeunit');
        if (!steps.length) return null;
        const format = vgData.find((d) => d.values)?.format;
        // Formulas that use signals or aggregated fields can fail on their own: then time units only.
        for (const transform of [steps, steps.filter((t) => t.type === 'timeunit' || /^toDate\(/.test(t.expr))]) {
            try {
                const view = new vega.View(vega.parse({ data: [{ name: 'rows', values: structuredClone(values), ...(format && { format }), transform }] }));
                await view.runAsync();
                const rows = view.data('rows');
                view.finalize();
                return rows;
            } catch {
                // try the safer steps
            }
        }
        return null;
    }

    /** "Drag to select a range, click a line to …; shift-click adds, double-click clears." */
    function hintFor(modes) {
        const text = modes.map((m) => HINTS[m]).join(', ');
        const clicks = modes.some((m) => m !== 'range') ? 'shift-click adds, ' : '';
        return `${text[0].toUpperCase()}${text.slice(1)}; ${clicks}double-click clears.`;
    }

    /**
     * Makes the range brush ignore the pointer (a Vega spec patch for vegaEmbed), so clicks
     * inside a range reach the lines and points under it, and dragging there draws a new range.
     */
    function passBrush(vg) {
        (function walk(marks) {
            for (const m of marks ?? []) {
                if (m.name === `${PARAM.range}_brush` || m.name === `${PARAM.range}_brush_bg`) m.interactive = false;
                walk(m.marks);
            }
        })(vg.marks);
        return vg;
    }

    /**
     * The spec without its data ("base", filling the window unless it has a size), the data's
     * name when it has data ("source"), and the data parsed into rows.
     */
    function parse(spec, data) {
        const { data: d, ...rest } = spec;
        if (d?.url) throw new Error('Give data files as "path", not spec.data.url.');
        const base = structuredClone(rest);
        if ((base.mark || base.layer) && base.width === undefined && base.height === undefined) {
            Object.assign(base, { width: 'container', height: 'container', autosize: { type: 'fit', contains: 'padding' } });
        }
        let values = d?.values;
        if (!data && values === undefined) {
            if (d?.sequence) {
                // A sequence is made into rows here, so selections can map back to them.
                const { start, stop, step = 1, as = 'data' } = d.sequence;
                values = [];
                for (let v = start; step > 0 ? v < stop : v > stop; v += step) values.push({ [as]: v });
            } else if (d?.name && base.datasets?.[d.name] !== undefined) {
                values = base.datasets[d.name];
            } else {
                // No data, or data the chart makes itself (sphere, graticule) or gets nowhere: no source rows.
                if (d) base.data = d;
                return { base, source: null, rows: [] };
            }
        }
        // Read with the spec's format, which then isn't needed: Vega gets the rows as values.
        let rows = data ? read(data.text, { type: data.type, ...d?.format }) : read(values, { type: 'json', ...d.format });
        // Vega-Lite wraps plain values (numbers, strings) as { data: value }.
        rows = (Array.isArray(rows) ? rows : []).map((r) => (r !== null && typeof r === 'object' ? r : { data: r }));
        return { base, source: { ...(d?.name && { name: d.name }) }, rows };
    }

    function read(text, format) {
        const dsv = format.type === 'csv' || format.type === 'tsv' || format.type === 'dsv';
        return vega.read(text, dsv ? { parse: 'auto', ...format } : format);
    }

    // ---- selection modes ----
    // Single-view and layered charts without their own selection get up to three, picked by
    // the gesture: "range" (drag over x, and y too for scatter plots), "line" (click a line
    // or area to select its series: its colour/detail group, or the whole chart when it has
    // one series), and "points" (click single marks). A new selection clears the others.
    // Lines and areas always get a layer of points, for hover info and point selection, and
    // lines a wide invisible twin that is easier to click. Each selection maps back to source rows.

    /** The chart as layers sharing the top-level encoding, or null for other layouts (concat, facet, repeat). */
    function asLayers(spec) {
        if (spec.mark) {
            const { mark, ...rest } = spec;
            return { ...rest, layer: [{ mark }] };
        }
        return Array.isArray(spec.layer) && spec.layer.every((l) => l.mark) ? spec : null;
    }

    const markType = (l) => l.mark.type ?? l.mark;
    const isSeries = (l) => SERIES.includes(markType(l));
    const fieldDef = (def) => typeof def?.field === 'string' && !def.aggregate;
    const encOf = (spec, l) => ({ ...spec.encoding, ...l?.encoding });
    const continuous = (def) => fieldDef(def) && !def.bin && ['quantitative', 'temporal'].includes(def.type);

    /**
     * The chart as layers, with a point layer over each line or area, and tooltips listing
     * the source fields on point-like layers that have none. Returns the added point layers too,
     * and the layers with their own data (reference lines, labels): those aren't the source rows,
     * so they get no points, tooltips, selection or fading.
     */
    function withPoints(spec, sample) {
        const layered = asLayers(spec);
        const added = new Set();
        const own = new Set(layered.layer.filter((l) => l.data));
        for (const l of [...layered.layer]) {
            if (!isSeries(l) || own.has(l)) continue;
            if (typeof l.mark === 'object') delete l.mark.point; // replaced by the layer below
            const { transform, encoding } = l;
            const points = { ...(transform && { transform }), mark: { type: 'point', filled: true }, encoding: { ...encoding, ...stacked(layered, l) } };
            layered.layer.push(points);
            added.add(points);
        }
        const fields = Object.keys(sample ?? {});
        for (const l of layered.layer) {
            const hasTooltip = encOf(layered, l).tooltip || (typeof l.mark === 'object' && 'tooltip' in l.mark);
            if (isSeries(l) || hasTooltip || own.has(l) || !fields.length) continue;
            const type = (v) => (typeof v === 'number' ? 'quantitative' : v instanceof Date ? 'temporal' : 'nominal');
            l.encoding = { ...l.encoding, tooltip: fields.map((f) => ({ field: f, type: type(sample[f]) })) };
        }
        return { layered, added, own };
    }

    /**
     * Areas are stacked by default but points are not: the encoding that stacks the points over
     * an area the same way (on y, or on x for a horizontal area), or {} if nothing is needed.
     */
    function stacked(layered, l) {
        if (markType(l) !== 'area') return {};
        const enc = encOf(layered, l);
        const ch = enc.y?.type === 'quantitative' ? 'y' : enc.x?.type === 'quantitative' ? 'x' : null;
        return ch && enc[ch].stack === undefined ? { [ch]: { ...enc[ch], stack: 'zero' } } : {};
    }

    /** The first layer drawn from the source rows (not one with its own data), if any. */
    const mainLayer = (layered, own) => layered.layer.find((l) => !own.has(l));

    /** For each mode, the layer its selection goes on and the channels it projects over; null if impossible. */
    function modeTargets(layered, own) {
        const enc = (l) => encOf(layered, l);
        const first = mainLayer(layered, own);
        if (!first) return { range: null, line: null, points: null };
        const marks = layered.layer.find((l) => !isSeries(l) && !own.has(l)); // the first bars/points, maybe added
        // Range runs along x (numbers or categories); scatter plots get a box when y is numeric
        // too, and charts with only y as a data field (horizontal bars) use y.
        const { x, y } = enc(first);
        const scatter = SCATTER.includes(markType(first)) && continuous(x) && continuous(y);
        const rangeEnc = fieldDef(x) ? (scatter ? ['x', 'y'] : ['x']) : fieldDef(y) ? ['y'] : [];
        const lineEnc = GROUPS.filter((ch) => fieldDef(enc(first)[ch]) && enc(first)[ch].type !== 'quantitative');
        const pointEnc = marks ? POINT_CHANNELS.filter((ch) => fieldDef(enc(marks)[ch])) : [];
        return {
            range: rangeEnc.length ? { layer: first, encodings: rangeEnc } : null,
            line: { layer: first, encodings: lineEnc }, // layers share one event scope: clicks on the added points count too
            points: pointEnc.length ? { layer: marks, encodings: pointEnc } : null,
        };
    }

    /**
     * The modes a chart offers ("line" only when it draws lines or areas, which are what a click
     * selects a series by); null when the spec has its own selection or another layout.
     */
    function analyse(spec) {
        if (!asLayers(spec) || selectionTypes(spec).size) return null;
        const { layered, own } = withPoints(structuredClone(spec));
        const targets = modeTargets(layered, own);
        const hasSeries = layered.layer.some((l) => isSeries(l) && !own.has(l));
        const modes = MODES.filter((m) => targets[m] && (m !== 'line' || hasSeries));
        return modes.length ? modes : null;
    }

    /** The selection for each mode, with the gestures that make and clear it. */
    function selectionFor(mode, encodings) {
        if (mode === 'range') {
            // Only moves flagged as a drag draw; a plain click collapses the range, clearing it.
            return { type: 'interval', encodings, on: '[pointerdown, window:pointerup] > window:pointermove![event.dragged]', translate: false, zoom: false };
        }
        // A click on anything else, a double-click or a drag clears it.
        const clear = `dblclick, click[!(${HIT[mode]})], window:pointermove[event.dragged]`;
        return { type: 'point', ...(encodings.length ? { encodings } : { fields: [ONE_SERIES] }), on: `click[${HIT[mode]}]`, clear };
    }

    /** A copy of the spec with points over lines, the selections for "modes", and highlighting for them. */
    function decorate(base, modes, sample) {
        if (!modes) return base;
        const { layered: spec, added, own } = withPoints(structuredClone(base), sample);
        const targets = modeTargets(spec, own);
        for (const mode of modes) {
            const t = targets[mode];
            // "line" on a chart with one series selects it by a constant field.
            if (!t.encodings.length) spec.transform = [...(spec.transform ?? []), { calculate: "'all'", as: ONE_SERIES }];
            t.layer.params = [...(t.layer.params ?? []), { name: PARAM[mode], select: selectionFor(mode, t.encodings) }];
        }
        // The server's selection, by source row: no gesture makes it, and any gesture clears it.
        const main = mainLayer(spec, own);
        main.params = [
            ...(main.params ?? []),
            { name: PARAM.rows, select: { type: 'point', fields: [ROW], on: 'click[false]', toggle: false, clear: 'dblclick, click, window:pointermove[event.dragged]' } },
        ];
        const all = [...modes, 'rows'];
        // A mark is faded when one of the selections that can cover it is set and it is outside it
        // (a parameter predicate is true for all marks while its selection is empty).
        const inside = (ms) => ({ and: ms.filter((m) => all.includes(m)).map((m) => ({ param: PARAM[m] })) });
        const fade = (ms) => (inside(ms).and.length ? { opacity: { condition: { test: inside(ms), value: 1 }, value: 0.25 } } : {});
        const twins = [];
        for (const l of spec.layer) {
            if (own.has(l)) continue;
            if (isSeries(l)) {
                l.encoding = { ...l.encoding, ...fade(['line']) }; // a range or points show through the points on it
                if (markType(l) === 'line' && modes.includes('line')) twins.push([l, hitLine(l)]);
            } else if (added.has(l)) {
                l.encoding = { ...l.encoding, ...fade(['range', 'line', 'rows']) };
                if (modes.includes('points')) {
                    l.encoding.size = { condition: { param: PARAM.points, value: 160, empty: false }, value: 30 };
                    l.encoding.stroke = { condition: { param: PARAM.points, value: dark ? 'white' : 'black', empty: false }, value: null };
                }
            } else {
                l.encoding = { ...l.encoding, ...fade(all) };
            }
        }
        // Each twin goes right above its line, so the points over the line still win clicks.
        for (const [l, twin] of twins) spec.layer.splice(spec.layer.indexOf(l) + 1, 0, twin);
        return spec;
    }

    /** An invisible, wide copy of a line layer: a thin line is hard to click. */
    function hitLine(l) {
        const { transform, mark, encoding = {} } = l;
        const { opacity, strokeWidth, size, ...enc } = encoding;
        const props = typeof mark === 'object' ? mark : { type: mark };
        // Vega-Lite makes layers without a selection or tooltip ignore the pointer: an empty tooltip keeps it.
        return { ...(transform && { transform }), mark: { ...props, opacity: 0, strokeWidth: 12 }, encoding: { ...enc, tooltip: { value: null } } };
    }

    /** name -> selection type ("point" or "interval") of every selection in the spec. */
    function selectionTypes(spec) {
        const types = new Map();
        (function walk(o) {
            if (Array.isArray(o)) return o.forEach(walk);
            if (!o || typeof o !== 'object') return;
            for (const p of Array.isArray(o.params) ? o.params : []) if (p?.select && p.name) types.set(p.name, p.select.type ?? p.select);
            for (const k of ['layer', 'hconcat', 'vconcat', 'concat', 'spec']) walk(o[k]);
        })(spec);
        return types;
    }

    /**
     * Indices of the source rows inside any of the chart's selections. A selection holds
     * values as Vega sees them (dates parsed, time units, fields from the spec's transforms),
     * so it is tested on Vega's datasets that carry the source row index and have the
     * selection's fields, not on the source rows.
     */
    function selectedIndices() {
        const tuples = c.selections.flatMap((name) => {
            try {
                return c.view.data(`${name}_store`);
            } catch {
                return [];
            }
        });
        if (!tuples.length) return [];
        const datasets = c.datasets.flatMap((name) => {
            try {
                const d = c.view.data(name);
                return d.length && ROW in d[0] ? [d] : [];
            } catch {
                return [];
            }
        });
        const hasField = new Map(); // dataset -> field -> whether any row has it
        const has = (d, field) => {
            if (!hasField.has(d)) hasField.set(d, new Map());
            const known = hasField.get(d);
            if (!known.has(field)) {
                const get = vega.field(field);
                known.set(field, d.some((r) => get(r) !== undefined));
            }
            return known.get(field);
        };
        if (c.derived) datasets.push(c.derived);
        const hit = new Set();
        for (const t of tuples) {
            // The constant single-series field matches every row.
            const parts = t.fields.flatMap((f, i) => (f.field === ONE_SERIES ? [] : [[f, t.values[i]]]));
            const tests = parts.map(([f, want]) => tester(f, want));
            for (const d of datasets) {
                if (!parts.every(([f]) => has(d, f.field))) continue;
                for (const r of d) if (tests.every((test) => test(r))) hit.add(r[ROW]);
            }
        }
        return [...hit].sort((a, b) => a - b);
    }

    /** The mode whose selection is set (the page keeps at most one), if any; "rows" for the server's. */
    function currentMode() {
        return [...c.modes, 'rows'].find((m) => {
            try {
                return c.view.data(`${PARAM[m]}_store`).length > 0;
            } catch {
                return false;
            }
        });
    }

    // A row test for one field of a Vega-Lite selection tuple: E equal (one value, or a list for
    // a range over categories), R range, R-RE / R-LE half-open ranges (bins).
    function tester({ field, type }, want) {
        const get = vega.field(field);
        if (type === 'E') {
            const set = new Set([want].flat().map(plain));
            return (r) => set.has(plain(get(r)));
        }
        const [lo, hi] = want.map(plain).sort((a, b) => a - b);
        const inside = type === 'R-RE' ? (v) => v >= lo && v < hi : type === 'R-LE' ? (v) => v > lo && v <= hi : (v) => v >= lo && v <= hi;
        return (r) => inside(plain(get(r)));
    }
    const plain = (v) => (v instanceof Date ? +v : v);

    // ---- the download links above the chart ----
    for (const a of document.querySelectorAll('.bar a')) {
        a.onclick = (e) => {
            e.preventDefault();
            download(a.dataset.type);
        };
    }

    // Selections change on every pointer move while dragging: update the status bar once per frame.
    let statusFrame = 0;
    function scheduleStatus() {
        cancelAnimationFrame(statusFrame);
        statusFrame = requestAnimationFrame(showStatus);
    }

    /**
     * The plotted value fields (c.sumFields) that the source rows lack because the spec's
     * transforms make them (e.g. a calculate), as field -> (source row index -> value). They are
     * read from Vega's datasets that keep the row index; an aggregated field has no row index,
     * so it stays missing. Cached per drawn view.
     */
    function derivedValues() {
        if (c.derivedFor?.view === c.view) return c.derivedFor.values;
        const values = new Map();
        const missing = c.sumFields.filter((f) => !c.rows.some((r) => r[f] !== undefined));
        if (missing.length) {
            const datasets = c.datasets.flatMap((name) => {
                try {
                    const d = c.view.data(name);
                    return d.length && ROW in d[0] ? [d] : [];
                } catch {
                    return [];
                }
            });
            if (c.derived) datasets.push(c.derived);
            for (const field of missing) {
                const get = vega.field(field);
                const byRow = new Map();
                for (const d of datasets) {
                    for (const r of d) {
                        const v = get(r);
                        if (typeof v === 'number' && Number.isFinite(v) && !byRow.has(r[ROW])) byRow.set(r[ROW], v);
                    }
                }
                if (byRow.size) values.set(field, byRow);
            }
        }
        c.derivedFor = { view: c.view, values };
        return values;
    }

    /** Source row i, with the plotted values the spec's transforms make for it. */
    function rowWithDerived(i) {
        const extra = {};
        for (const [field, byRow] of derivedValues()) if (byRow.has(i)) extra[field] = byRow.get(i);
        return { ...c.rows[i], ...extra };
    }

    function showStatus() {
        if (!c.view) return (status.textContent = 'Ready');
        const selected = selectedIndices().map(rowWithDerived);
        const n = selected.length;
        status.textContent = n ? `${n} of ${c.rows.length} rows selected. ${sums(selected)}` : `${c.rows.length} rows. ${c.hint ?? ''}`;
    }

    // The fields a chart plots as values (quantitative y, theta or size, or an aggregated x),
    // and the category field it colours by, for the status bar sums. Layered charts use
    // their first layer drawn from the source rows.
    function measures(spec) {
        const enc = encOf(spec, spec.layer?.find((l) => !l.data));
        const values = ['y', 'theta', 'size', 'x']
            .filter((ch) => enc[ch]?.type === 'quantitative' && typeof enc[ch].field === 'string' && (ch !== 'x' || enc.x.aggregate))
            .map((ch) => enc[ch].field);
        const color = enc.color;
        const groupBy = typeof color?.field === 'string' && ['nominal', 'ordinal'].includes(color.type) ? color.field : null;
        return { sumFields: [...new Set(values)], groupBy };
    }

    // "Sum of rate: 0.071" or, by colour category, "Sum of rate: incremental 0.012, cumulative 0.31".
    function sums(selected) {
        return c.sumFields
            .map((field) => {
                const groups = new Map();
                for (const r of selected) {
                    const v = r[field];
                    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
                    const g = c.groupBy ? String(r[c.groupBy]) : '';
                    groups.set(g, (groups.get(g) ?? 0) + v);
                }
                if (!groups.size) return '';
                const parts = groups.size > 6 ? [['', [...groups.values()].reduce((a, b) => a + b)]] : [...groups];
                return `Sum of ${field}: ${parts.map(([g, s]) => (g ? `${g} ${fmt(s)}` : fmt(s))).join(', ')}.`;
            })
            .join(' ');
    }

    /** Count, min, max, mean and sum of each numeric field (as numericStats in layers.js). */
    function numericStats(rows, fields) {
        const stats = new Map();
        for (const k of fields) {
            let s = null;
            for (const r of rows) {
                const v = r[k];
                if (typeof v !== 'number' || !Number.isFinite(v)) continue;
                s ??= { count: 0, min: Infinity, max: -Infinity, mean: 0, sum: 0 };
                s.count++;
                s.sum += v;
                if (v < s.min) s.min = v;
                if (v > s.max) s.max = v;
            }
            if (s) stats.set(k, { ...s, mean: s.sum / s.count });
        }
        return Object.fromEntries(stats);
    }

    function fmt(v) {
        const a = Math.abs(v);
        return a !== 0 && (a < 1e-3 || a >= 1e5) ? v.toExponential(3) : Number(v.toPrecision(4)).toString();
    }

    // ---- downloads (the source rows, before chart transforms) ----
    function download(type) {
        const text = type === 'json' ? JSON.stringify(c.rows, null, 1) : toCsv(c.rows);
        const url = URL.createObjectURL(new Blob([text], { type: type === 'json' ? 'application/json' : 'text/csv' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${c.id}.${type}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }

    function toCsv(rows) {
        const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const cell = (v) => {
            const s = v instanceof Date ? v.toISOString() : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        return [cols, ...rows.map((r) => cols.map((k) => r[k]))].map((line) => line.map(cell).join(',')).join('\n');
    }

    // ---- selections set by the server (chart_select) ----

    /**
     * Picks source rows by index and/or "where", combines them with the current selection
     * ("replace", "add" or "remove"), and shows the result as the "rows" selection, clearing
     * the gesture selections.
     */
    async function setSelection({ rows, where, mode = 'replace', clear }) {
        if (!c.view) throw new Error('No chart is shown.');
        if (!c.modes) throw new Error('This chart defines its own selections, or is a concat, facet or repeat chart: chart_select cannot set them.');
        const n = c.rows.length;
        const picked = [];
        if (!clear) {
            if (rows) for (const i of rows) if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`Row ${i} is out of range: the chart has ${n} rows.`);
            const keep = rows ? new Set(rows) : null;
            const test = where ? whereTest(where) : () => true;
            for (let i = 0; i < n; i++) if ((!keep || keep.has(i)) && test(rowWithDerived(i))) picked.push(i);
        }
        let next = picked;
        if (clear) next = [];
        else if (mode !== 'replace') {
            const current = selectedIndices();
            const pickedSet = new Set(picked);
            next = mode === 'remove' ? current.filter((i) => !pickedSet.has(i)) : [...new Set([...current, ...picked])];
        }
        await setRows(next.sort((a, b) => a - b));
        showStatus();
        return { matched: picked.length, selectedCount: next.length };
    }

    // Shows "indices" as the rows selection, and clears the gesture selections and the range brush.
    async function setRows(indices) {
        const removeAll = () => vega.changeset().remove(() => true);
        for (const m of c.modes) {
            if (m === 'range') {
                for (const ch of ['x', 'y']) {
                    try {
                        c.view.signal(`${PARAM.range}_${ch}`, []);
                    } catch {
                        // the range has no such channel
                    }
                }
            }
            try {
                c.view.change(`${PARAM[m]}_store`, removeAll());
            } catch {
                // no store for this mode
            }
        }
        const tuples = indices.map((i) => ({ unit: '', fields: [{ field: ROW, type: 'E' }], values: [i] }));
        c.view.change(`${PARAM.rows}_store`, removeAll().insert(tuples));
        await c.view.runAsync();
    }

    // A copy of whereTest in src/select.js. Dates compare by time.
    function whereTest(where) {
        const tests = Object.entries(where).map(([k, want]) => {
            if (Array.isArray(want)) {
                const set = new Set(want);
                return (r) => set.has(plain(r[k]));
            }
            if (want !== null && typeof want === 'object') {
                const { min = -Infinity, max = Infinity } = want;
                return (r) => typeof plain(r[k]) === 'number' && plain(r[k]) >= min && plain(r[k]) <= max;
            }
            return (r) => plain(r[k]) === want;
        });
        return (r) => tests.every((t) => t(r));
    }

    // ---- requests from the main process ----
    const handlers = {
        setChart,
        setSelection,
        notice: (params) => window.Notices.set(params),
        svg: () => {
            if (!c.view) throw new Error('No chart is shown.');
            return c.view.toSVG();
        },
        // A PNG data URL of the chart alone, at "scale" times its size.
        png: ({ scale = 2 } = {}) => {
            if (!c.view) throw new Error('No chart is shown.');
            return c.view.toImageURL('png', scale);
        },
        // Only the selected rows are sent, unless all rows are asked for: a chart may have many.
        getState({ fields, rows }) {
            if (!c.view) throw new Error('No chart is shown.');
            // Plotted values made by the spec's transforms are reported as fields too.
            const all = derivedValues().size ? c.rows.map((_, i) => rowWithDerived(i)) : c.rows;
            const names = [...new Set(all.flatMap((r) => Object.keys(r)))];
            return {
                selectMode: c.modes ? (currentMode() ?? 'none') : 'custom',
                rowCount: c.rows.length,
                fields: names,
                stats: numericStats(all, fields ?? names),
                selected: selectedIndices().map(rowWithDerived),
                ...(rows && { rows: all }),
            };
        },
        flush: () =>
            new Promise((resolve) =>
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        // The chart and the status bar below it (selection sums), without the
                        // bar of links and buttons above the chart.
                        const top = panes.querySelector('.bar').getBoundingClientRect().bottom;
                        const r = status.getBoundingClientRect();
                        resolve({ x: 0, y: Math.round(top), width: Math.round(r.width), height: Math.round(r.bottom - top) });
                    }),
                ),
            ),
    };

    window.host.onRequest((method, params) => {
        const h = handlers[method];
        if (!h) throw new Error(`Unknown chart method "${method}"`);
        return h(params);
    });
    window.host.ready();
})();
