import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModel, modelToRenderer, summariseModel } from '../src/models.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

test('loadModel places a local point cloud by position, scale and rotation', async () => {
    const las = path.join(fixtures, 'square.las');
    const m = await loadModel({ id: 'p', path: las, position: [1, 2, 3], scale: 2, rotation: [0, 45, 0] });
    assert.equal(m.name, 'p');
    assert.equal(m.crs, 'local');
    assert.deepEqual(m.scale, [2, 2, 2]);
    assert.deepEqual(m.rotation, [0, 45, 0]);
    const s = summariseModel(m);
    assert.deepEqual(s.rotation, [0, 45, 0]);
    assert.equal(s.bytes, fs.statSync(las).size);
});

test('loadModel rejects mesh and other files, and missing files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-'));
    for (const ext of ['.obj', '.ply', '.glb', '.gltf', '.stl']) {
        const file = path.join(dir, `m${ext}`);
        fs.writeFileSync(file, '');
        await assert.rejects(loadModel({ id: 'x', path: file }), /Unsupported file .* Only point clouds/);
    }
    await assert.rejects(loadModel({ id: 'x', path: path.join(fixtures, 'link-script.mjs') }), /Unsupported file/);
    await assert.rejects(loadModel({ id: 'x', path: path.join(fixtures, 'nope.laz') }), /File not found/);
});

test('loadModel decodes a LAS point cloud, dropping noise points', async () => {
    // square.las: four points on a 10 m NZTM square, and one noise point (class 7) at -80 m.
    const m = await loadModel({ id: 'p', path: path.join(fixtures, 'square.las'), crs: 'nztm' });
    assert.deepEqual(m.rotation, [0, 0, 0]);
    const s = summariseModel(m);
    assert.equal(s.points, 4);
    assert.equal(s.noiseDropped, 1);
    assert.deepEqual(s.bounds, [[1749000, 5430000, 10], [1749010, 5430010, 13]]);
    assert.equal(s.crs, 'nztm');
    const sent = modelToRenderer(m, true).cloud;
    assert.deepEqual(sent.center, [1749005, 5430005]);
    assert.deepEqual(Array.from(sent.positions), [-5, -5, 10, 5, -5, 11, -5, 5, 12, 5, 5, 13]);
    assert.equal(sent.colors, null);
    // The points are classified (ground), so they are coloured by class.
    assert.deepEqual(Array.from(sent.classes), [2, 2, 2, 2]);
    assert.equal(s.colorBy, 'class');
    assert.equal(modelToRenderer(m, true).colorBy, 'class');
});

test('loadModel keeps only the point classes asked for, and passes on height bands', async () => {
    const las = path.join(fixtures, 'square.las');
    const m = await loadModel({ id: 'p', path: las, classes: [2], bands: { step: 1 } });
    const s = summariseModel(m);
    assert.equal(s.points, 4);
    assert.deepEqual(s.classes, [2]);
    assert.equal(s.otherClassesDropped, 0);
    assert.deepEqual(modelToRenderer(m, true).bands, { step: 1, count: 10 });
    await assert.rejects(loadModel({ id: 'p', path: las, classes: [6] }), /no points of classes 6/);
});

test('loadModel checks colorBy against what the point cloud has', async () => {
    const las = path.join(fixtures, 'square.las');
    assert.equal((await loadModel({ id: 'p', path: las, colorBy: 'height' })).colorBy, 'height');
    assert.equal(summariseModel(await loadModel({ id: 'p', path: las, color: '#fff' })).colorBy, 'color');
    await assert.rejects(loadModel({ id: 'p', path: las, colorBy: 'rgb' }), /no point colours/);
});

test('loadModel reuses the points of the model it replaces when only the style changes', async () => {
    const las = path.join(fixtures, 'square.las');
    const first = await loadModel({ id: 'p', path: las });
    assert.equal((await loadModel({ id: 'p', path: las, pointSize: 5, colorBy: 'height' }, first)).cloud, first.cloud);
    assert.notEqual((await loadModel({ id: 'p', path: las, skip: 2 }, first)).cloud, first.cloud);
    assert.notEqual((await loadModel({ id: 'p', path: las, classes: [2] }, first)).cloud, first.cloud);
});
