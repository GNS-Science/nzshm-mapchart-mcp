import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';

/** Stands in for the Electron window: records requests and returns canned state. */
class FakeView {
    constructor() {
        this.calls = [];
        this.exists = false;
        this.state = {
            view: { center: [-41, 174], zoom: 6, bounds: [[-42, 173], [-40, 175]] },
            selected: [],
            drawn: { type: 'FeatureCollection', features: [] },
            lastClick: null,
        };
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
        // A test can make the next request for a method fail once.
        if (this.failNext === method) {
            this.failNext = null;
            throw new Error(`${method} timed out`);
        }
        await null; // answer asynchronously, like the real window
        if (method === 'setSelection') this.state.selected = params.selected;
        return method === 'getState' ? this.state : method === 'setView' ? this.state.view : {};
    }
    async screenshot() {
        return Buffer.from('png');
    }
    close() {
        this.exists = false;
    }
}

const sections = {
    type: 'FeatureCollection',
    features: [
        { type: 'Feature', properties: { name: 'Alpine', rate: 0.01 }, geometry: { type: 'LineString', coordinates: [[170, -43.5], [171, -43]] } },
        { type: 'Feature', properties: { name: 'Wellington', rate: 0.002 }, geometry: { type: 'LineString', coordinates: [[174.7, -41.3], [175, -41]] } },
    ],
};

let view; // the "main" map window
let others; // id -> window, for the other maps
let client;

beforeEach(async () => {
    view = new FakeView();
    others = new Map();
    const mapView = (id) => (id === 'main' ? view : others.set(id, new FakeView()).get(id));
    const server = createMcpServer({ mapView, chartView: () => ({}) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
});

afterEach(() => client.close());

async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content[0].text;
    return { isError: !!r.isError, text, value: r.isError ? null : r.content[0].type === 'text' ? JSON.parse(text) : r.content[0] };
}

test('lists the map tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names.filter((n) => n.startsWith('map_')), ['map_get_state', 'map_remove_layer', 'map_select', 'map_set_view', 'map_show_layer', 'map_show_model']);
    assert.ok(names.includes('screenshot'));
});

test('map_show_layer stores the layer and sends it to the window with the resolved style', async () => {
    const r = await call('map_show_layer', { id: 's', geojson: sections, style: { colorBy: 'rate', scale: 'log' } });
    assert.equal(r.value.shown.featureCount, 2);
    assert.deepEqual(view.calls.map(([m]) => m), ['setLayer', 'setView']);
    const [, params] = view.calls[0];
    assert.equal(params.style.min, 0.002);
    assert.deepEqual(view.calls[1][1], { layerId: 's' });
});

test('the first map_show_layer sends the layer once', async () => {
    await call('map_show_layer', { id: 's', geojson: sections, fit: false });
    assert.deepEqual(view.calls.map(([m]) => m), ['setLayer']);
});

test('map_show_layer on an open window sends the layer with its fit flag', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    view.calls = [];
    await call('map_show_layer', { id: 'b', geojson: sections });
    assert.deepEqual(view.calls.map(([m, p]) => [m, p.id, p.fit]), [['setLayer', 'b', true]]);
});

test('invalid input comes back as a tool error and nothing is sent', async () => {
    const r = await call('map_show_layer', { id: 's', geojson: { type: 'Nope' } });
    assert.equal(r.isError, true);
    assert.match(r.text, /Unsupported GeoJSON type/);
    assert.equal(view.calls.length, 0);
});

test('a reopened window gets every layer again', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    await call('map_show_layer', { id: 'b', geojson: sections, fit: false });
    view.close();
    view.calls = [];
    await call('map_set_view', { center: [-41, 174], zoom: 8 });
    assert.deepEqual(view.calls.map(([m, p]) => [m, p.id ?? null]), [['setLayer', 'a'], ['setLayer', 'b'], ['setView', null]]);
    assert.equal(view.calls[0][1].fit, false);
});

test('map_get_state adds the properties of selected features', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    view.state.selected = [{ layerId: 's', index: 1 }];
    const r = await call('map_get_state');
    assert.equal(r.value.selectedCount, 1);
    assert.deepEqual(r.value.selected[0].properties, { name: 'Wellington', rate: 0.002 });
    assert.equal(r.value.layers[0].id, 's');
});

test('map_get_state gives stats per layer over all selected features, and honours fields and limit', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    view.state.selected = [
        { layerId: 's', index: 0 },
        { layerId: 's', index: 1 },
    ];
    const r = await call('map_get_state', { fields: ['rate'], limit: 1 });
    assert.equal(r.value.selectedCount, 2);
    assert.equal(r.value.selected.length, 1);
    assert.deepEqual(Object.keys(r.value.selected[0].properties), ['rate']);
    const s = r.value.selectedStats.s.rate;
    assert.equal(s.count, 2);
    assert.equal(s.max, Math.max(...sections.features.map((f) => f.properties.rate)));
    assert.deepEqual(Object.keys(r.value.selectedStats.s), ['rate']);
});

test('map_get_state summarises layers and drawn shapes unless "details" is set', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    const polygon = { type: 'Polygon', coordinates: [[[170, -44], [172, -44], [172, -42], [170, -44]]] };
    view.state.drawn = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: polygon }] };
    const brief = (await call('map_get_state')).value;
    assert.deepEqual(brief.layers, [{ id: 's', name: 's', featureCount: 2 }]);
    assert.deepEqual(brief.drawn, { count: 1, types: ['Polygon'], bbox: [170, -44, 172, -42] });
    const full = (await call('map_get_state', { details: true })).value;
    assert.deepEqual(full.layers[0].propertyNames, ['name', 'rate']);
    assert.deepEqual(full.drawn, view.state.drawn);
});

test('map_get_state returns 20 selected features by default', async () => {
    const many = { type: 'FeatureCollection', features: Array.from({ length: 30 }, (_, i) => ({ type: 'Feature', properties: { i }, geometry: { type: 'Point', coordinates: [170, -43] } })) };
    await call('map_show_layer', { id: 'p', geojson: many });
    view.state.selected = many.features.map((_, index) => ({ layerId: 'p', index }));
    const r = (await call('map_get_state')).value;
    assert.equal(r.selectedCount, 30);
    assert.equal(r.selected.length, 20);
});

test('results send non-integer numbers with 8 significant digits', async () => {
    const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { rate: 0.000123456789012345, n: 123456789 }, geometry: { type: 'Point', coordinates: [170, -43] } }] };
    await call('map_show_layer', { id: 'r', geojson: fc });
    view.state.selected = [{ layerId: 'r', index: 0 }];
    const { text } = await call('map_get_state');
    assert.match(text, /"rate":0\.00012345679[,}]/);
    assert.match(text, /"n":123456789[,}]/);
});

test('map_remove_layer removes one layer, a list, or all, and updates the window', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await call('map_show_layer', { id, geojson: sections });
    assert.deepEqual((await call('map_remove_layer', { id: 'a' })).value.layers, ['b', 'c', 'd']);
    assert.match((await call('map_remove_layer', { id: 'a' })).text, /No layer "a"/);
    // A list with an unknown id removes nothing.
    assert.match((await call('map_remove_layer', { id: ['b', 'nope'] })).text, /No layer "nope"/);
    view.calls = [];
    const two = (await call('map_remove_layer', { id: ['b', 'c'] })).value;
    assert.deepEqual(two.removed, ['b', 'c']);
    assert.deepEqual(two.layers, ['d']);
    assert.deepEqual(view.calls, [['removeLayers', { ids: ['b', 'c'] }]]);
    assert.match((await call('map_remove_layer', {})).text, /Give either "id" or "all"/);
    assert.match((await call('map_remove_layer', { id: 'd', all: true })).text, /Give either "id" or "all"/);
    assert.equal((await call('map_remove_layer', { all: true })).value.cleared, true);
    assert.deepEqual(view.calls.at(-1), ['clear', {}]);
    assert.deepEqual((await call('map_get_state')).value.layers, []);
});

test('map_set_view needs a target and a known layer', async () => {
    assert.match((await call('map_set_view', {})).text, /Give center, bounds or layerId/);
    assert.match((await call('map_set_view', { layerId: 'nope' })).text, /No layer "nope"/);
});

test('screenshot returns a PNG image', async () => {
    const r = await call('screenshot');
    assert.equal(r.value.type, 'image');
    assert.equal(r.value.mimeType, 'image/png');
    assert.equal(Buffer.from(r.value.data, 'base64').toString(), 'png');
});

test('calls made while a reopened window is redrawn wait for the redraw', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    view.close();
    view.calls = [];
    await Promise.all([call('map_set_view', { layerId: 'a' }), call('screenshot')]);
    const methods = view.calls.map(([m]) => m);
    assert.equal(methods.filter((m) => m === 'setLayer').length, 1);
    assert.ok(methods.indexOf('setLayer') < methods.indexOf('setView'));
});

test('a redraw that fails is tried again in full on the next call', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections, fit: false });
    await call('map_show_layer', { id: 'b', geojson: sections, fit: false });
    view.close();
    view.failNext = 'setLayer';
    assert.equal((await call('map_get_state')).isError, true);
    view.calls = [];
    await call('map_get_state');
    assert.deepEqual(view.calls.map(([m, p]) => [m, p.id ?? null]), [['clear', null], ['setLayer', 'a'], ['setLayer', 'b'], ['getState', null]]);
});

test('a failed map_show_layer leaves the store as it was', async () => {
    await call('map_show_layer', { id: 's', geojson: sections, fit: false });
    view.failNext = 'setLayer';
    const one = { type: 'FeatureCollection', features: [sections.features[0]] };
    assert.equal((await call('map_show_layer', { id: 's', geojson: one })).isError, true);
    assert.equal((await call('map_get_state')).value.layers[0].featureCount, 2);
    view.failNext = 'setLayer';
    await call('map_show_layer', { id: 'new', geojson: sections });
    assert.deepEqual((await call('map_get_state')).value.layers.map((l) => l.id), ['s']);
});

test('map_get_state skips selections on layers that are gone', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    view.state.selected = [{ layerId: 'gone', index: 0 }, { layerId: 's', index: 0 }];
    const r = await call('map_get_state');
    assert.equal(r.value.selectedCount, 1);
    assert.equal(r.value.selected[0].layerId, 's');
});

test('map_remove_layer does not open a closed window', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    view.close();
    view.calls = [];
    await call('map_remove_layer', { id: 'a' });
    await call('map_remove_layer', { all: true });
    assert.equal(view.exists, false);
    assert.deepEqual(view.calls, []);
});

test('a failed removal still removes the layer and warns', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    await call('map_show_layer', { id: 'b', geojson: sections });
    view.failNext = 'removeLayers';
    const r = await call('map_remove_layer', { id: 'a' });
    assert.deepEqual(r.value.layers, ['b']);
    assert.match(r.value.warning, /redrawn on the next call/);
    view.calls = [];
    await call('map_get_state');
    assert.deepEqual(view.calls.map(([m, p]) => [m, p.id ?? null]), [['clear', null], ['setLayer', 'b'], ['getState', null]]);
});

test('a new map id opens another map window with its own layers', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    await call('map_show_layer', { map: 'second', id: 'b', geojson: sections });
    assert.deepEqual(others.get('second').calls.map(([m, p]) => [m, p.id ?? null]), [['setLayer', 'b'], ['setView', null]]);
    const second = (await call('map_get_state', { map: 'second' })).value;
    assert.deepEqual(second.layers.map((l) => l.id), ['b']);
    assert.equal(second.maps, undefined);
    assert.deepEqual((await call('get_state')).value.maps.map((m) => m.id), ['main', 'second']);
    assert.deepEqual((await call('map_get_state', { map: 'main' })).value.layers.map((l) => l.id), ['a']);
});

test('map tools without a map id use the active map, and say which', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    await call('map_show_layer', { map: 'second', id: 'b', geojson: sections });
    // The map last drawn on is active.
    let state = (await call('map_get_state')).value;
    assert.equal(state.map, 'second');
    assert.deepEqual((await call('get_state')).value.maps.filter((m) => m.active).map((m) => m.id), ['second']);
    assert.deepEqual(state.layers.map((l) => l.id), ['b']);
    assert.equal((await call('map_show_layer', { id: 'c', geojson: sections })).value.map, 'second');
    // A map the user brings forward becomes active.
    view.onFocus();
    state = (await call('map_get_state')).value;
    assert.equal(state.map, 'main');
    assert.deepEqual(state.layers.map((l) => l.id), ['a']);
    assert.equal((await call('map_remove_layer', { id: 'a' })).value.map, 'main');
    assert.equal((await call('map_remove_layer', { all: true })).value.map, 'main');
    assert.equal((await call('map_set_view', { center: [-41, 174] })).value.map, 'main');
    // Reading or changing another map by id leaves the active map as it is.
    await call('map_get_state', { map: 'second' });
    assert.equal((await call('map_get_state')).value.map, 'main');
});

test('map_show_layer that fails does not change the active map', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    await call('map_show_layer', { map: 'second', id: 'bad', geojson: { type: 'Nope' } });
    assert.equal((await call('map_get_state')).value.map, 'main');
});

test('screenshot says which map it shows', async () => {
    await call('map_show_layer', { map: 'second', id: 'b', geojson: sections });
    const r = await client.callTool({ name: 'screenshot', arguments: {} });
    assert.equal(r.content[0].type, 'image');
    assert.deepEqual(JSON.parse(r.content[1].text), { map: 'second' });
});

test('only map_show_layer opens a new map', async () => {
    const r = await call('map_get_state', { map: 'nope' });
    assert.equal(r.isError, true);
    assert.match(r.text, /No map "nope". Maps: main/);
    assert.equal(others.size, 0);
});

test('map_select sets the selection by index, properties or area, and reports it', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    const r = await call('map_select', { layerId: 's', where: { name: 'Wellington' } });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(view.calls.findLast(([m]) => m === 'setSelection'), ['setSelection', { selected: [{ layerId: 's', index: 1 }] }]);
    assert.equal(r.value.matched, 1);
    assert.equal(r.value.selectedCount, 1);
    assert.equal(r.value.selected[0].properties.name, 'Wellington');
    assert.equal(r.value.selectedStats.s.rate.sum, 0.002);
    assert.equal(r.value.linksRun, undefined);
    // "view" is the visible map: only Wellington is inside it.
    assert.deepEqual((await call('map_select', { layerId: 's', within: 'view' })).value.selected.map((s) => s.index), [1]);
    assert.deepEqual((await call('map_select', { layerId: 's', indices: [0] })).value.selected.map((s) => s.index), [0]);
});

test('map_select adds to, removes from and clears the selection', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('map_show_layer', { id: 't', geojson: sections, fit: false });
    await call('map_select', { layerId: 's', indices: [0] });
    let r = await call('map_select', { layerId: 't', indices: [0, 1], mode: 'add', fields: ['rate'] });
    assert.deepEqual(r.value.selected.map((s) => [s.layerId, s.index]), [['s', 0], ['t', 0], ['t', 1]]);
    assert.deepEqual(Object.keys(r.value.selected[0].properties), ['rate']);
    assert.deepEqual(Object.keys(r.value.selectedStats).sort(), ['s', 't']);
    r = await call('map_select', { layerId: 't', where: { name: 'Alpine' }, mode: 'remove' });
    assert.deepEqual(r.value.selected.map((s) => [s.layerId, s.index]), [['s', 0], ['t', 1]]);
    r = await call('map_select', { clear: true });
    assert.equal(r.value.selectedCount, 0);
    assert.deepEqual(view.calls.at(-2), ['setSelection', { selected: [] }]);
});

test('map_select picks by drawn shapes, and limits the features returned', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    view.state.drawn = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[160, -50], [180, -50], [180, -30], [160, -30], [160, -50]]] } }] };
    const r = await call('map_select', { layerId: 's', within: 'drawn', limit: 1 });
    assert.equal(r.value.matched, 2);
    assert.equal(r.value.selectedCount, 2);
    assert.equal(r.value.selected.length, 1);
});

test('map_select needs a layer and something to pick, and checks indices', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    assert.match((await call('map_select', { indices: [0] })).text, /Give "layerId"/);
    assert.match((await call('map_select', { layerId: 's' })).text, /Give "indices", "where" or "within"/);
    assert.match((await call('map_select', { clear: true, layerId: 's' })).text, /"clear" takes no/);
    assert.match((await call('map_select', { layerId: 's', indices: [5] })).text, /out of range/);
    assert.match((await call('map_select', { layerId: 'nope', indices: [0] })).text, /No layer "nope"/);
    assert.match((await call('map_select', { layerId: 's', within: 'drawn' })).text, /area is empty/);
    assert.equal(view.calls.some(([m]) => m === 'setSelection'), false); // nothing was sent
});

test('map_show_layer with a 3D view opens a 3D map, and an existing map keeps its view', async () => {
    const kinds = new Map();
    const server = createMcpServer({ mapView: (id, opts) => (kinds.set(id, opts?.view), new FakeView()), chartView: () => ({}) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: 'test', version: '1' });
    await c.connect(b);
    const show = (args) => c.callTool({ name: 'map_show_layer', arguments: { id: 's', geojson: sections, ...args } });
    try {
        assert.ok(!(await show({ map: 'deep', view: '3d-map', style: { zScale: -1000 } })).isError);
        assert.ok(!(await show({ map: 'shapes', view: '3d-plain' })).isError);
        assert.equal(kinds.get('deep'), '3d-map');
        assert.equal(kinds.get('shapes'), '3d-plain');
        assert.equal(kinds.get('main'), '2d');
        const state = JSON.parse((await c.callTool({ name: 'map_get_state', arguments: { map: 'deep', details: true } })).content[0].text);
        assert.equal(state.mapView, '3d-map');
        assert.equal(state.layers[0].style.zScale, -1000);
        // Later calls without "view" use the map as it is; asking for the other view fails.
        assert.ok(!(await show({ map: 'deep' })).isError);
        const wrong = await show({ map: 'main', view: '3d-map' });
        assert.ok(wrong.isError);
        assert.match(wrong.content[0].text, /"main" has view "2d"/);
        assert.ok((await show({ map: 'deep', view: '3d-plain' })).isError);
    } finally {
        await c.close();
    }
});

test('map_set_view takes pitch and bearing on 3D maps only', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    const r = await call('map_set_view', { pitch: 30 });
    assert.ok(r.isError);
    assert.match(r.text, /3D maps only/);
});

const squareLas = new URL('./fixtures/square.las', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

test('map_show_model needs a 3D map and its own id, and map_remove_layer removes it', async () => {
    // A new map id opens a plain 3D window.
    const shown = await call('map_show_model', { map: 'shapes', id: 'pc', path: squareLas, scale: 2 });
    assert.ok(!shown.isError, shown.text);
    assert.equal(shown.value.shown.points, 4);
    const sent = others.get('shapes').calls.find(([m]) => m === 'setModel')[1];
    assert.deepEqual(sent.scale, [2, 2, 2]);
    assert.equal((await call('map_get_state', { map: 'shapes' })).value.models[0].id, 'pc');
    // Not on the 2D main map.
    assert.match((await call('map_show_model', { map: 'main', id: 'pc', path: squareLas })).text, /"main" has view "2d"|is a 2D map/);
    await call('map_show_layer', { map: 'shapes', id: 's', geojson: sections });
    const removed = await call('map_remove_layer', { map: 'shapes', id: 'pc' });
    assert.equal(removed.value.removed, 'pc');
    assert.deepEqual(removed.value.layers, ['s']);
    assert.equal((await call('map_get_state', { map: 'shapes' })).value.models, undefined);
});

test('layers and point clouds share ids: reusing one replaces whatever has it', async () => {
    await call('map_show_layer', { map: 'shapes', view: '3d-plain', id: 's', geojson: sections });
    await call('map_show_layer', { map: 'shapes', id: 't', geojson: sections });
    const model = await call('map_show_model', { map: 'shapes', id: 's', path: squareLas });
    assert.ok(!model.isError, model.text);
    assert.equal(model.value.id, 's');
    let state = (await call('map_get_state', { map: 'shapes' })).value;
    assert.deepEqual(state.layers.map((l) => l.id), ['t']);
    assert.deepEqual(state.models.map((m) => m.id), ['s']);
    // Feature tools name the point cloud rather than treating it as a layer.
    assert.match((await call('map_select', { map: 'shapes', layerId: 's', indices: [0] })).text, /"s" is a point cloud/);
    // And back: a layer replaces the cloud.
    await call('map_show_layer', { map: 'shapes', id: 's', geojson: sections });
    state = (await call('map_get_state', { map: 'shapes' })).value;
    assert.deepEqual(state.layers.map((l) => l.id), ['t', 's']);
    assert.equal(state.models, undefined);
});

test('a failed show puts back the point cloud a layer was replacing', async () => {
    await call('map_show_model', { map: 'shapes', id: 'pc', path: squareLas });
    others.get('shapes').failNext = 'setLayer';
    assert.ok((await call('map_show_layer', { map: 'shapes', id: 'pc', geojson: sections })).isError);
    const state = (await call('map_get_state', { map: 'shapes' })).value;
    assert.deepEqual(state.layers, []);
    assert.deepEqual(state.models.map((m) => m.id), ['pc']);
});

test('a failed call on a new map id leaves no map behind', async () => {
    assert.ok((await call('map_show_model', { map: 'x', id: 'pc', path: 'C:/nope/missing.las' })).isError);
    assert.ok((await call('map_show_layer', { map: 'y', view: '3d-map', id: 'bad', geojson: { type: 'Nope' } })).isError);
    assert.deepEqual((await call('get_state')).value.maps.map((m) => m.id), ['main']);
    // The id is free for a map of another view.
    assert.ok(!(await call('map_show_model', { map: 'x', view: '3d-map', id: 'pc', path: squareLas })).isError);
});

test('map_remove_layer takes the same id twice in a list', async () => {
    await call('map_show_layer', { id: 'a', geojson: sections });
    await call('map_show_layer', { id: 'b', geojson: sections });
    const r = await call('map_remove_layer', { id: ['a', 'a'] });
    assert.ok(!r.isError, r.text);
    assert.deepEqual(r.value.layers, ['b']);
});

test('a "local" point cloud in a 3d-map view goes to the middle of New Zealand by default', async () => {
    const r = await call('map_show_model', { map: 'geo', view: '3d-map', id: 'pc', path: squareLas });
    assert.deepEqual(r.value.shown.position, [172.5, -41, 0]);
    const plain = await call('map_show_model', { map: 'flat', id: 'pc', path: squareLas });
    assert.deepEqual(plain.value.shown.position, [0, 0, 0]);
    assert.ok((await call('map_show_model', { map: 'flat', id: 'pc', path: squareLas, classes: [] })).isError);
});

test('map_show_model zooms to the cloud in a new window, after the first redraw sent it', async () => {
    await call('map_show_model', { map: 'fresh', id: 'pc', path: squareLas });
    const calls = others.get('fresh').calls;
    assert.equal(calls.find(([m]) => m === 'setModel')[1].fit, false); // sent by the redraw
    assert.deepEqual(calls.at(-1), ['setView', { layerId: 'pc' }]);
    others.get('fresh').calls.length = 0;
    await call('map_show_model', { map: 'fresh', id: 'pc', path: squareLas, fit: false });
    assert.deepEqual(others.get('fresh').calls.map(([m, p]) => [m, p.fit]), [['setModel', false]]);
});

test('map_show_model places a LAS point cloud by NZTM and sends its points', async () => {
    const las = squareLas;
    const shown = await call('map_show_model', { map: 'lidar', view: '3d-map', id: 'pc', path: las, crs: 'nztm', pointSize: 3 });
    assert.ok(!shown.isError, shown.text);
    assert.equal(shown.value.shown.points, 4);
    const sent = others.get('lidar').calls.find(([m]) => m === 'setModel')[1];
    assert.equal(sent.crs, 'nztm');
    assert.equal(sent.pointSize, 3);
    assert.ok(sent.cloud.positions instanceof Float32Array);
});
