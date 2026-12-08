// Smoke test for the 3D map: starts the real Electron app, shows dipping fault surfaces
// (polygons with depth), selects one and saves a screenshot.
// Usage: node scripts/smoke3d.mjs [screenshot.png]
// Set NZSHM_MAPCHART_BIN to the binary of a packaged build to test that build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const electron = createRequire(import.meta.url)('electron');
const shotPath = process.argv[2] ?? path.join(os.tmpdir(), 'nzshm-mapchart-smoke3d.png');

const client = new Client({ name: 'smoke3d', version: '1' });
// NZSHM_MAPCHART_BIN tests a packaged build (e.g. release/linux-unpacked/nzshm-mapchart) instead.
// On Linux it gets --no-sandbox, as the installer registers it: an unpacked build's chrome-sandbox
// is not setuid root.
const bin = process.env.NZSHM_MAPCHART_BIN;
const command = bin ? path.resolve(bin) : electron;
await client.connect(new StdioClientTransport({ command, args: bin ? (process.platform === 'linux' ? ['--no-sandbox'] : []) : [root], env: process.env, stderr: 'inherit' }));
let failed = 0;
async function call(name, args = {}, expectError = false) {
    const r = await client.callTool({ name, arguments: args });
    const ok = !!r.isError === expectError;
    if (!ok) failed++;
    const c = r.content[0];
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${c.type === 'text' ? c.text.slice(0, 160) : `${c.type} (${c.data.length} chars)`}`);
    return r;
}

// Fault sections along a line, each a surface from the trace down to 20 km, dipping to the
// south-east. z is depth in km (positive down), so zScale is -1000.
const KM_PER_DEG_LAT = 111;
function surface(lon, lat, dipDeg, i) {
    const along = [0.25, 0.2]; // section length in degrees (lon, lat)
    const down = 20 / Math.tan((dipDeg * Math.PI) / 180) / KM_PER_DEG_LAT; // horizontal reach in degrees
    const t0 = [lon, lat, 0];
    const t1 = [lon + along[0], lat + along[1], 0];
    const b1 = [t1[0] + down, t1[1] - down * 0.8, 20];
    const b0 = [t0[0] + down, t0[1] - down * 0.8, 20];
    return {
        type: 'Feature',
        properties: { name: `section ${i}`, DipDeg: dipDeg, SlipRate: 2 + i * 1.5 },
        geometry: { type: 'Polygon', coordinates: [[t0, t1, b1, b0, t0]] },
    };
}
const faults = { type: 'FeatureCollection', features: Array.from({ length: 12 }, (_, i) => surface(169.5 + i * 0.25, -44 + i * 0.2, 45 + i * 3, i)) };
const traces = {
    type: 'FeatureCollection',
    features: faults.features.map((f) => ({ type: 'Feature', properties: f.properties, geometry: { type: 'LineString', coordinates: f.geometry.coordinates[0].slice(0, 2) } })),
};
const quakes = {
    type: 'FeatureCollection',
    features: Array.from({ length: 30 }, (_, i) => ({
        type: 'Feature',
        properties: { depth: 5 + (i % 6) * 3, mag: 3 + (i % 5) * 0.4 },
        geometry: { type: 'Point', coordinates: [170 + (i % 10) * 0.25, -43.8 + Math.floor(i / 10) * 0.5, 5 + (i % 6) * 3] },
    })),
};

await call('map_show_layer', { map: 'deep', view: '3d-map', id: 'surfaces', name: 'Fault surfaces', geojson: faults, style: { colorBy: 'SlipRate', colormap: 'magma', zScale: -1000, fillOpacity: 0.7 } });
await call('map_show_layer', { map: 'deep', id: 'traces', name: 'Traces', geojson: traces, style: { color: '#e11d48', weight: 3 }, fit: false });
await call('map_show_layer', { map: 'deep', id: 'quakes', name: 'Hypocentres', geojson: quakes, style: { colorBy: 'depth', zScale: -1000, radius: 4 }, fit: false });
await call('map_show_layer', { map: 'main', view: '3d-map', id: 'x', geojson: traces }, true);
await call('map_select', { map: 'deep', layerId: 'surfaces', where: { SlipRate: { min: 15 } } });
const state = JSON.parse((await call('map_get_state', { map: 'deep' })).content[0].text);
if (state.selectedCount !== 3 || state.mapView !== '3d-map') {
    failed++;
    console.log(`FAIL map_get_state: expected 3 selected on a 3D map, got ${state.selectedCount}, ${state.mapView}`);
}
// A plain 3D scene: a unit cube's faces in x/y/z, no map.
const cube = { type: 'FeatureCollection', features: [
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
    [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
].map((ring, i) => ({ type: 'Feature', properties: { face: i }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } })) };
await call('map_show_layer', { map: 'plain', view: '3d-plain', id: 'cube', geojson: cube, style: { colorBy: 'face', fillOpacity: 0.8 } });
const plain = JSON.parse((await call('map_set_view', { map: 'plain', pitch: 60, bearing: 30 })).content[0].text);
if (Math.abs(plain.view.center[0] - 0.5) > 1e-6 || Math.abs(plain.view.center[1] - 0.5) > 1e-6) {
    failed++;
    console.log(`FAIL plain view: expected the cube's centre [0.5, 0.5], got ${plain.view.center}`);
}
// A point cloud in the plain scene, beside the cube (the fixture is a 10 m square, scaled to 0.1).
const fixtures = path.join(root, 'test', 'fixtures');
await call('map_show_model', { map: 'plain', id: 'local', name: 'Local cloud', path: path.join(fixtures, 'square.las'), position: [2, 0, 0], scale: 0.1, color: '#e15759', pointSize: 8, fit: false });
await call('map_show_model', { map: 'main', id: 'x', path: path.join(fixtures, 'square.las') }, true);
// Mesh files are not supported.
const objPath = path.join(os.tmpdir(), 'nzshm-mapchart-smoke.obj');
fs.writeFileSync(objPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
await call('map_show_model', { map: 'plain', id: 'obj', path: objPath }, true);
await call('map_set_view', { map: 'plain', center: [0.8, 0.5], zoom: 6.3, pitch: 55, bearing: 20 });
const models = JSON.parse((await call('map_get_state', { map: 'plain' })).content[0].text).models ?? [];
if (models.length !== 1) {
    failed++;
    console.log(`FAIL map_show_model: expected 1 cloud, got ${JSON.stringify(models)}`);
}
// A LAS point cloud in NZTM, placed on the map near Wellington (set SMOKE_LAZ to a real lidar tile to see one).
await call('map_show_model', { map: 'lidar', view: '3d-map', id: 'pc', path: process.env.SMOKE_LAZ ?? path.join(fixtures, 'square.las'), crs: 'nztm', skip: process.env.SMOKE_LAZ ? 10 : 1, pointSize: 6 });
// A GeoJSON layer added after the cloud must not move the map's origin under it.
await call('map_show_layer', { map: 'lidar', id: 'far', geojson: { type: 'Point', coordinates: [172, -43] }, fit: false });
const lidar = JSON.parse((await call('map_set_view', { map: 'lidar', layerId: 'pc' })).content[0].text);
const [lat, lon] = lidar.view.center;
if (Math.abs(lat + 41.27) > 0.05 || Math.abs(lon - 174.78) > 0.05) {
    failed++;
    console.log(`FAIL point cloud: expected it near Wellington (-41.27, 174.78), got ${lidar.view.center}`);
}
const plainShot = await call('screenshot', { map: 'plain' });
if (plainShot.content[0].type === 'image') fs.writeFileSync(shotPath.replace(/\.png$/, '-plain.png'), Buffer.from(plainShot.content[0].data, 'base64'));
// Let the OpenStreetMap tiles load before the screenshot.
await new Promise((r) => setTimeout(r, 4000));
const shot = await call('screenshot', { map: 'deep' });
if (shot.content[0].type === 'image') {
    fs.writeFileSync(shotPath, Buffer.from(shot.content[0].data, 'base64'));
    console.log(`screenshot: ${shotPath}`);
}
await client.close();

console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
