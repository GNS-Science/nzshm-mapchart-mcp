import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { LayerStore, COLORMAPS, loadGeoJson, resolveStyle, areaGeometries } from '../src/layers.js';
import { numericStats } from '../src/shared.js';
import { combine, whereTest } from '../src/select.js';

const line = (x, rate, name = `s${x}`) => ({
    type: 'Feature',
    properties: { name, rate },
    geometry: { type: 'LineString', coordinates: [[x, -41], [x + 0.5, -41]] },
});
const fc = (...features) => ({ type: 'FeatureCollection', features });
const box = (w, s, e, n) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });

test('loadGeoJson wraps a geometry and a Feature into a FeatureCollection', () => {
    assert.equal(loadGeoJson({ geojson: { type: 'Point', coordinates: [174, -41] } }).features.length, 1);
    assert.equal(loadGeoJson({ geojson: line(170, 1) }).features[0].properties.rate, 1);
});

test('loadGeoJson parses JSON text and reads files', () => {
    assert.equal(loadGeoJson({ geojson: JSON.stringify(fc(line(170, 1))) }).features.length, 1);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'map-')), 'a.geojson');
    fs.writeFileSync(file, JSON.stringify(fc(line(170, 1), line(171, 2))));
    assert.equal(loadGeoJson({ path: file }).features.length, 2);
});

test('loadGeoJson rejects bad input', () => {
    assert.throws(() => loadGeoJson({}), /exactly one/);
    assert.throws(() => loadGeoJson({ geojson: '{nope' }), /Not valid JSON/);
    assert.throws(() => loadGeoJson({ geojson: { type: 'Nope' } }), /Unsupported/);
    assert.throws(() => loadGeoJson({ path: 'C:/does/not/exist.geojson' }), /File not found/);
    assert.throws(() => loadGeoJson({ geojson: { type: 'FeatureCollection', features: [{}] } }), /not a Feature/);
});

test('resolveStyle finds the numeric range, using positive values only for log scale', () => {
    const data = fc(line(170, 0), line(171, 0.01), line(172, 10));
    assert.deepEqual(
        (({ mode, min, max }) => ({ mode, min, max }))(resolveStyle(data, { colorBy: 'rate' })),
        { mode: 'numeric', min: 0, max: 10 },
    );
    const log = resolveStyle(data, { colorBy: 'rate', scale: 'log' });
    assert.equal(log.min, 0.01);
    assert.equal(log.max, 10);
    assert.equal(resolveStyle(data, { colorBy: 'rate', min: 1 }).min, 1);
    assert.throws(() => resolveStyle(data, { colorBy: 'rate', min: 50 }), /min \(50\) is above max \(10\)/);
});

test('resolveStyle treats text values as categories', () => {
    const s = resolveStyle(fc(line(170, 1, 'b'), line(171, 1, 'a'), line(172, 1, 'b')), { colorBy: 'name' });
    assert.equal(s.mode, 'categorical');
    assert.deepEqual(s.categories, ['a', 'b']);
});

test('resolveStyle rejects unknown properties, colormaps and impossible log scales', () => {
    assert.throws(() => resolveStyle(fc(line(170, 1)), { colorBy: 'nope' }), /No feature has a value/);
    assert.throws(() => resolveStyle(fc(line(170, 1)), { colormap: 'jet' }), /Unknown colormap/);
    assert.throws(() => resolveStyle(fc(line(170, 0)), { colorBy: 'rate', scale: 'log' }), /no positive values/);
});

test('areaGeometries accepts bounds, Features and FeatureCollections', () => {
    assert.deepEqual(areaGeometries([[-42, 170], [-40, 172]])[0].coordinates[0][0], [170, -42]);
    assert.equal(areaGeometries({ type: 'Feature', geometry: box(0, 0, 1, 1) }).length, 1);
    assert.equal(areaGeometries(fc({ type: 'Feature', geometry: box(0, 0, 1, 1) }, { type: 'Feature', geometry: null })).length, 1);
});

test('LayerStore.query returns intersecting features, limited, with stats over all matches', () => {
    const store = new LayerStore();
    store.set({ id: 'a', geojson: fc(line(170, 1), line(171, 2), line(172, 3), line(178, 4)) });
    const r = store.query('a', box(169.9, -42, 172.9, -40), { fields: ['rate'], limit: 2 });
    assert.equal(r.count, 3);
    assert.equal(r.returned, 2);
    assert.deepEqual(r.features[0], { index: 0, properties: { rate: 1 } });
    assert.deepEqual(r.stats.rate, { count: 3, min: 1, max: 3, mean: 2, sum: 6 });
    assert.equal(store.query('a', [[-42, 177.9], [-40, 179]]).count, 1);
    assert.throws(() => store.query('a', fc()), /area is empty/);
});

test('LayerStore keeps layers in order, replaces by id and reports unknown ids', () => {
    const store = new LayerStore();
    store.set({ id: 'a', geojson: fc(line(170, 1)) });
    store.set({ id: 'b', geojson: fc(line(170, 1)) });
    store.set({ id: 'a', name: 'A again', geojson: fc(line(170, 1), line(171, 1)) });
    assert.deepEqual(store.summaries().map((s) => [s.id, s.name, s.featureCount]), [['b', 'b', 1], ['a', 'A again', 2]]);
    assert.deepEqual(store.featureProperties('a', 1), { name: 's171', rate: 1 });
    assert.throws(() => store.get('zz'), /No layer "zz"/);
    store.remove('a');
    assert.deepEqual(store.summaries().map((s) => s.id), ['b']);
});

test('LayerStore summary shows the colour, or the colormap when colouring by a property', () => {
    const store = new LayerStore();
    store.set({ id: 'plain', geojson: fc(line(170, 1)), style: { color: '#e4572e', weight: 3, fillOpacity: 0.1 } });
    assert.deepEqual(store.summary('plain').style, { color: '#e4572e', weight: 3, opacity: 1, fillOpacity: 0.1, radius: 5 });
    store.set({ id: 'byRate', geojson: fc(line(170, 1), line(171, 2)), style: { colorBy: 'rate', color: '#e4572e' } });
    const s = store.summary('byRate').style;
    assert.equal(s.color, undefined);
    assert.equal(s.colormap, 'viridis');
    assert.equal(s.weight, 2);
});

test('numericStats ignores non-numeric values', () => {
    assert.deepEqual(numericStats([{ a: 1, b: 'x' }, { a: 3 }, { a: null }]), { a: { count: 2, min: 1, max: 3, mean: 2, sum: 4 } });
});

test('numericStats treats names like __proto__ as ordinary properties', () => {
    const stats = numericStats([JSON.parse('{"__proto__": 5, "constructor": 3}')]);
    assert.deepEqual(Object.keys(stats).sort(), ['__proto__', 'constructor']);
    assert.equal(stats.constructor.sum, 3);
    assert.equal({}.count, undefined);
});

test('the renderer falls back to viridis for an unknown colour map', () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync(new URL('../src/renderer/colormaps.js', import.meta.url), 'utf8'), { window });
    assert.equal(window.Colormaps.gradient('nope'), window.Colormaps.gradient('viridis'));
    const style = { colorBy: 'v', mode: 'numeric', colormap: 'nope', scale: 'linear', min: 0, max: 1 };
    assert.match(window.Colormaps.colorFor(style, 0.5), /^#[0-9a-f]{6}$/);
});

test('the renderer has a colour map for every name the server accepts', () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync(new URL('../src/renderer/colormaps.js', import.meta.url), 'utf8'), { window });
    for (const name of COLORMAPS) assert.match(window.Colormaps.gradient(name), /^linear-gradient/, name);
});

test('whereTest checks equality, one of a list, and inclusive numeric ranges', () => {
    const r = { name: 'Alpine', partition: 'CRUSTAL', rate: 0.01, flag: null };
    assert.equal(whereTest({ name: 'Alpine' })(r), true);
    assert.equal(whereTest({ name: 'alpine' })(r), false);
    assert.equal(whereTest({ partition: ['HIKURANGI', 'CRUSTAL'] })(r), true);
    assert.equal(whereTest({ rate: { min: 0.01, max: 0.01 } })(r), true);
    assert.equal(whereTest({ rate: { min: 0.02 } })(r), false);
    assert.equal(whereTest({ name: { max: 1 } })(r), false); // a range only matches numbers
    assert.equal(whereTest({ flag: null })(r), true);
    assert.equal(whereTest({ name: 'Alpine', rate: { max: 0.001 } })(r), false); // all tests must pass
    assert.equal(whereTest({ missing: 1 })(null), false);
});

test('combine replaces, adds without duplicates, or removes', () => {
    assert.deepEqual(combine([1, 2], [2, 3]), [2, 3]);
    assert.deepEqual(combine([1, 2], [2, 3], 'add'), [1, 2, 3]);
    assert.deepEqual(combine([1, 2], [2, 3], 'remove'), [1]);
    const key = (s) => s.id;
    assert.deepEqual(combine([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }], 'add', key), [{ id: 'a' }, { id: 'b' }]);
});

test('LayerStore.match picks features by index, properties and area; all given must pass', () => {
    const store = new LayerStore();
    store.set({ id: 's', geojson: fc(line(170, 1), line(172, 2), line(174, 3), { type: 'Feature', properties: { name: 'none', rate: 4 }, geometry: null }) });
    assert.deepEqual(store.match('s', { indices: [2, 0] }), [0, 2]);
    assert.deepEqual(store.match('s', { where: { rate: { min: 2 } } }), [1, 2, 3]);
    assert.deepEqual(store.match('s', { area: box(171, -42, 175, -40) }), [1, 2]);
    assert.deepEqual(store.match('s', { area: box(171, -42, 175, -40), where: { rate: 3 } }), [2]);
    assert.deepEqual(store.match('s', { indices: [0, 1], area: box(171, -42, 175, -40) }), [1]);
    assert.throws(() => store.match('s', { indices: [4] }), /out of range: layer "s" has 4 features/);
    assert.throws(() => store.match('nope', { indices: [0] }), /No layer "nope"/);
});
