import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'link-script.mjs');
const command = (mode) => [process.execPath, script, mode];
const DEBOUNCE = 30;

/** A map or chart window: records requests, answers getState with "state", and fires user changes. */
class FakeView {
    constructor(opts = {}) {
        Object.assign(this, opts);
        this.calls = [];
        this.exists = false;
        this.state = { view: { center: [-41, 174], zoom: 6, bounds: [[-42, 173], [-40, 175]] }, selected: [], drawn: { type: 'FeatureCollection', features: [] }, lastClick: null };
    }
    async ensure() {
        const fresh = !this.exists;
        this.exists = true;
        return { fresh };
    }
    isOpen() {
        return this.exists;
    }
    async request(method, params) {
        this.calls.push([method, params]);
        await null;
        if (method === 'getState') return this.state;
        if (method === 'setSelection') {
            if (params.selected) this.state.selected = params.selected; // a map
            return { matched: params.rows?.length ?? 0 };
        }
        if (method === 'setChart') return { id: params.id, rows: params.spec.data?.values?.length ?? 0 };
        return {};
    }
    setTitle() {}
    close() {
        this.exists = false;
    }
    /** The user selects something. */
    select(state) {
        Object.assign(this.state, state);
        this.onChange();
    }
}

const sections = {
    type: 'FeatureCollection',
    features: [0, 1, 2].map((i) => ({ type: 'Feature', properties: { name: `s${i}`, rate: i + 1 }, geometry: { type: 'LineString', coordinates: [[170 + i, -43], [171 + i, -42]] } })),
};

let maps; // id -> FakeView
let charts; // id -> FakeView
let client;

beforeEach(async () => {
    maps = new Map();
    charts = new Map();
    const mapView = (id) => maps.set(id, new FakeView()).get(id);
    const chartView = (opts) => charts.set(opts.id, new FakeView(opts)).get(opts.id);
    const server = createMcpServer({ mapView, chartView, linkOptions: { debounceMs: DEBOUNCE, timeoutMs: 3000 } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
});

afterEach(() => client.close());

async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content[0].text;
    return { isError: !!r.isError, text, value: r.isError ? null : JSON.parse(text) };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until every link has run "runs" times in total. */
async function until(runs) {
    for (let i = 0; i < 100; i++) {
        const { links } = (await call('link_list')).value;
        if (links.reduce((n, l) => n + l.runs, 0) >= runs) return links;
        await wait(20);
    }
    throw new Error(`links did not run ${runs} times`);
}

async function untilTrue(check) {
    for (let i = 0; i < 100; i++) {
        if (check()) return;
        await wait(20);
    }
    throw new Error('timed out waiting');
}

const setLayers =(view, id) => view.calls.filter(([m, p]) => m === 'setLayer' && p.id === id).map(([, p]) => p);
const mapToMap = (mode = 'map', extra = {}) => ({ id: 'l', source: { kind: 'map', id: 'main' }, target: { kind: 'map', id: 'main', layer: 'out' }, command: command(mode), ...extra });

test('lists the link tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('link_')).sort();
    assert.deepEqual(names, ['link_create', 'link_list', 'link_remove']);
});

test('link_create runs the command once and draws the target layer', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    maps.get('main').state.selected = [{ layerId: 's', index: 1 }];
    const r = await call('link_create', mapToMap());
    assert.equal(r.isError, false, r.text);
    assert.equal(r.value.result.featureCount, 1);
    assert.equal(r.value.link.runs, 1);
    const [layer] = setLayers(maps.get('main'), 'out');
    assert.equal(layer.fit, false);
    assert.equal(layer.geojson.features[0].properties.source, 'map');
});

test('the script gets the selected features with properties and geometry', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    maps.get('main').state.selected = [{ layerId: 's', index: 2 }];
    // A chart target with inline data shows exactly what the script was sent.
    await call('link_create', { id: 'c', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'mfd' }, command: command('chart') });
    const [, chart] = charts.get('mfd').calls.find(([m]) => m === 'setChart');
    assert.deepEqual(chart.spec.data.values, [{ layerId: 's', index: 2, properties: { name: 's2', rate: 3 }, geometry: sections.features[2].geometry }]);
});

test('the script gets the features of each layer inside the drawn shapes', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', { id: 'c', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'hits' }, command: command('indrawn') });
    const last = () => charts.get('hits').calls.filter(([m]) => m === 'setChart').at(-1)[1].spec.data.values[0];
    assert.deepEqual(last(), {}); // nothing drawn yet
    // A box around the first two sections only.
    const box = { type: 'Polygon', coordinates: [[[169.5, -43.5], [171.8, -43.5], [171.8, -41.5], [169.5, -41.5], [169.5, -43.5]]] };
    maps.get('main').select({ drawn: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: box }] } });
    await until(2);
    const hits = last().s;
    assert.equal(hits.count, 2);
    assert.deepEqual(hits.features.map((f) => f.index), [0, 1]);
    assert.equal(hits.stats.rate.sum, 3);
});

test('a failing command is not linked and its stderr comes back', async () => {
    const r = await call('link_create', mapToMap('fail'));
    assert.equal(r.isError, true);
    assert.match(r.text, /exited with code 3/);
    assert.match(r.text, /something broke/);
    assert.deepEqual((await call('link_list')).value.links, []);
});

test('output that is not a valid tool argument is an error', async () => {
    const r = await call('link_create', mapToMap('typo'));
    assert.equal(r.isError, true);
    assert.match(r.text, /invalid map arguments/);
});

test('a map layer target needs data the first time', async () => {
    const r = await call('link_create', mapToMap('style'));
    assert.equal(r.isError, true);
    assert.match(r.text, /must print "geojson" or "path"/);
});

test('output without data restyles the existing layer and keeps its data', async () => {
    await call('map_show_layer', { id: 'out', geojson: sections, name: 'Output' });
    await call('link_create', mapToMap('style'));
    const layer = setLayers(maps.get('main'), 'out').at(-1);
    assert.equal(layer.style.color, '#ff0000');
    assert.equal(layer.name, 'Output');
    assert.equal(layer.geojson.features.length, 3);
});

test('a user change reruns the link once the changes settle', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', mapToMap());
    const view = maps.get('main');
    // Several quick changes: one run with the last state.
    view.select({ selected: [{ layerId: 's', index: 0 }] });
    view.select({ selected: [{ layerId: 's', index: 0 }, { layerId: 's', index: 1 }] });
    view.select({ selected: [{ layerId: 's', index: 0 }, { layerId: 's', index: 1 }, { layerId: 's', index: 2 }] });
    await until(2);
    await wait(DEBOUNCE * 3);
    const runs = setLayers(view, 'out');
    assert.equal(runs.length, 2);
    assert.equal(runs[1].geojson.features.length, 3);
});

test('a change that leaves the state as it was does not run the command', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', mapToMap());
    const view = maps.get('main');
    view.onChange();
    await wait(DEBOUNCE * 4);
    // The run is counted, but the command did not run, so the target was not drawn again.
    assert.equal(setLayers(view, 'out').length, 1);
});

test('changes to other windows do not run the link', async () => {
    await call('map_show_layer', { map: 'other', id: 's', geojson: sections });
    await call('link_create', mapToMap());
    maps.get('other').select({ selected: [{ layerId: 's', index: 0 }] });
    await wait(DEBOUNCE * 4);
    assert.equal((await call('link_list')).value.links[0].runs, 1);
});

test('"{}" leaves the target as it is', async () => {
    await call('map_show_layer', { id: 'out', geojson: sections });
    const before = maps.get('main').calls.length;
    const r = await call('link_create', mapToMap('empty'));
    assert.deepEqual(r.value.result, { unchanged: true });
    assert.equal(maps.get('main').calls.length, before + 1); // just the getState
});

test('a chart source drives a map layer, and closing the chart removes the link', async () => {
    await call('chart_show', { id: 'mfd', spec: { mark: 'bar', data: { values: [{ m: 7 }, { m: 8 }] } } });
    const chart = charts.get('mfd');
    chart.state = { rowCount: 2, fields: ['m'], stats: {}, selected: [{ m: 8 }], selectMode: 'range' };
    const r = await call('link_create', { id: 'l', source: { kind: 'chart', id: 'mfd' }, target: { kind: 'map', id: 'main', layer: 'out' }, command: command('map') });
    assert.equal(r.isError, false, r.text);
    assert.equal(setLayers(maps.get('main'), 'out')[0].geojson.features[0].properties.source, 'chart');
    chart.select({ selected: [{ m: 7 }, { m: 8 }] });
    await until(2);
    chart.onClosed();
    assert.deepEqual((await call('link_list')).value.links, []);
});

test('a link redraw keeps the chart data and does not change the active chart', async () => {
    await call('chart_show', { id: 'a', spec: { mark: 'bar', data: { values: [{ m: 7 }] } } });
    await call('chart_show', { id: 'b', spec: { mark: 'bar', data: { values: [] } } });
    charts.get('a').state = { rowCount: 1, fields: ['m'], stats: {}, selected: [{ m: 7 }], selectMode: 'points' };
    await call('link_create', { id: 'l', source: { kind: 'chart', id: 'a' }, target: { kind: 'chart', id: 'b' }, command: command('chart') });
    const listed = (await call('get_state')).value.charts;
    assert.deepEqual(listed.map((c) => [c.id, c.links]), [
        ['a', [{ link: 'l', to: { kind: 'chart', id: 'b' } }]],
        ['b', [{ link: 'l', from: { kind: 'chart', id: 'a' } }]],
    ]);
    const activeChart = async () => (await call('get_state')).value.charts.find((c) => c.active)?.id;
    assert.equal(await activeChart(), 'b');
    await call('chart_show', { id: 'a', spec: { mark: 'bar', data: { values: [{ m: 7 }] } } });
    charts.get('a').select({ selected: [] });
    await until(2);
    assert.equal(await activeChart(), 'a');
    assert.deepEqual(charts.get('b').calls.filter(([m]) => m === 'setChart').at(-1)[1].spec.data.values, []);
});

test('link_remove stops the link', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', mapToMap());
    assert.deepEqual((await call('link_remove', { id: 'l' })).value, { removed: 'l', links: [] });
    maps.get('main').select({ selected: [{ layerId: 's', index: 0 }] });
    await wait(DEBOUNCE * 4);
    assert.equal(setLayers(maps.get('main'), 'out').length, 1);
    assert.equal((await call('link_remove', { id: 'l' })).isError, true);
});

test('a command that runs too long is stopped', async () => {
    const r = await call('link_create', mapToMap('sleep'));
    assert.equal(r.isError, true);
    assert.match(r.text, /longer than 3 s/);
});

test('a command whose child process holds its output open is stopped on time', async () => {
    const started = Date.now();
    const r = await call('link_create', mapToMap('grandchild'));
    assert.equal(r.isError, true);
    assert.match(r.text, /longer than 3 s/);
    assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
});

test('a relative path printed by the script is read from its working directory', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nzshm-link-'));
    try {
        const r = await call('link_create', mapToMap('relpath', { cwd: dir }));
        assert.equal(r.isError, false, r.text);
        assert.equal(r.value.result.featureCount, 1);
        assert.equal(r.value.result.source, path.join(dir, 'out.geojson'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a failed run shows a notice in the target window, cleared when the link works again', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', { ...mapToMap('fail-on-two'), target: { kind: 'map', id: 'other', layer: 'out' } });
    const target = maps.get('other');
    const notices = () => target.calls.filter(([m]) => m === 'notice').map(([, p]) => p);
    const source = maps.get('main');
    source.select({ selected: [{ layerId: 's', index: 0 }, { layerId: 's', index: 1 }] });
    await untilTrue(() => notices().length === 1);
    assert.equal(notices()[0].key, 'link:l');
    assert.match(notices()[0].text, /Link "l" failed: The command exited with code 1\.[\s\S]*too many/);
    // The user sees nothing in the source window.
    assert.equal(source.calls.filter(([m]) => m === 'notice').length, 0);
    source.select({ selected: [{ layerId: 's', index: 0 }] });
    await untilTrue(() => notices().length === 2);
    assert.deepEqual(notices()[1], { key: 'link:l', text: null });
    // A run that works after one that worked sends nothing.
    source.select({ selected: [] });
    await until(4);
    await wait(DEBOUNCE * 3);
    assert.equal(notices().length, 2);
});

test('removing a link clears its notice', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', mapToMap('fail-on-two'));
    const view = maps.get('main');
    view.select({ selected: [{ layerId: 's', index: 0 }, { layerId: 's', index: 1 }] });
    await untilTrue(() => view.calls.some(([m, p]) => m === 'notice' && p.text));
    await call('link_remove', { id: 'l' });
    await untilTrue(() => view.calls.some(([m, p]) => m === 'notice' && p.text === null));
});

test('a missing program is reported', async () => {
    const r = await call('link_create', mapToMap('map', { command: ['no-such-program-xyz'] }));
    assert.equal(r.isError, true);
    assert.match(r.text, /Could not run no-such-program-xyz/);
});

test('changing a map that links read or draw lists those links in the result', async () => {
    assert.equal((await call('map_show_layer', { id: 's', geojson: sections })).value.links, undefined); // no links yet
    await call('link_create', mapToMap()); // reads map "main", draws its layer "out"
    await call('link_create', { id: 'c', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'mfd' }, command: command('chart') });
    const shown = (await call('map_show_layer', { id: 's', geojson: sections })).value.links;
    assert.deepEqual(shown.readBy.map((l) => l.link), ['l', 'c']);
    assert.equal(shown.drawnBy, undefined); // layer "s" is no link's target
    assert.match(shown.note, /link_create/);
    const out = (await call('map_show_layer', { id: 'out', geojson: sections })).value.links;
    assert.deepEqual(out.drawnBy, [{ link: 'l', source: { kind: 'map', id: 'main' } }]);
    assert.match(out.note, /next run replaces it/);
    assert.deepEqual((await call('map_remove_layer', { id: 's' })).value.links.readBy.map((l) => l.link), ['l', 'c']);
    assert.deepEqual((await call('map_remove_layer', { all: true })).value.links.drawnBy.map((l) => l.link), ['l']);
});

test('changing or removing a chart that links use lists those links in the result', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', { id: 'c', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'mfd' }, command: command('chart') });
    const shown = (await call('chart_show', { id: 'mfd', spec: { mark: 'bar', data: { values: [] } } })).value.links;
    assert.deepEqual(shown.drawnBy, [{ link: 'c', source: { kind: 'map', id: 'main' } }]);
    assert.equal(shown.readBy, undefined);
    const removed = (await call('chart_remove', { id: 'mfd' })).value;
    assert.deepEqual(removed.removedLinks, [{ link: 'c', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'mfd' } }]);
    assert.deepEqual((await call('link_list')).value.links, []);
});

test('map_select runs the links that read the map, and lists them', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('link_create', mapToMap());
    const r = await call('map_select', { layerId: 's', indices: [0, 2] });
    assert.deepEqual(r.value.linksRun, ['l']);
    await until(2);
    assert.equal(setLayers(maps.get('main'), 'out').at(-1).geojson.features.length, 2); // one point per selected feature
});

test('chart_select runs the links that read the chart, and lists them', async () => {
    await call('chart_show', { id: 'src', spec: { mark: 'bar', data: { values: [{ a: 1 }, { a: 2 }] } } });
    await call('link_create', { id: 'c2m', source: { kind: 'chart', id: 'src' }, target: { kind: 'map', id: 'main', layer: 'out' }, command: command('map') });
    charts.get('src').state = { rowCount: 2, fields: ['a'], stats: {}, selected: [{ a: 2 }] };
    const r = await call('chart_select', { id: 'src', rows: [1] });
    assert.deepEqual(r.value.linksRun, ['c2m']);
    await until(2);
    assert.equal(setLayers(maps.get('main'), 'out').at(-1).geojson.features.length, 1);
});
