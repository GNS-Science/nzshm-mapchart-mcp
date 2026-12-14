// Smoke test: starts the real Electron app as an MCP server, calls every tool once and
// saves a map and a chart screenshot. Usage: node scripts/smoke.mjs [screenshot.png]
// Set NZSHM_MAPCHART_BIN to the binary of a packaged build to test that build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const electron = createRequire(import.meta.url)('electron'); // path to the Electron binary
const shotPath = process.argv[2] ?? path.join(os.tmpdir(), 'nzshm-mapchart-smoke.png');

const client = new Client({ name: 'smoke', version: '1' });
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
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${c.type === 'text' ? c.text.slice(0, 120) : `${c.type} (${c.data.length} chars)`}`);
    return r;
}

const sections = {
    type: 'FeatureCollection',
    features: Array.from({ length: 20 }, (_, i) => ({
        type: 'Feature',
        properties: { name: `section ${i}`, rate: 10 ** (-5 + i / 6) },
        geometry: { type: 'LineString', coordinates: [[167 + i * 0.5, -46 + i * 0.5], [167.6 + i * 0.5, -45.5 + i * 0.5]] },
    })),
};
const box = { type: 'Polygon', coordinates: [[[170, -44], [176, -44], [176, -38], [170, -38], [170, -44]]] };

await call('map_show_layer', { id: 'sects', name: 'Test sections', geojson: sections, style: { colorBy: 'rate', scale: 'log', weight: 4 } });
await call('map_show_layer', {
    id: 'pts',
    geojson: { type: 'Feature', properties: { kind: 'city' }, geometry: { type: 'Point', coordinates: [174.78, -41.29] } },
    style: { colorBy: 'kind', radius: 7 },
    fit: false,
});
await call('map_get_state');
await call('map_select', { layerId: 'sects', within: box, fields: ['name', 'rate'], limit: 2 });
await call('map_select', { layerId: 'sects', within: 'view', limit: 1 });
await call('map_set_view', { center: [-41.3, 174.8], zoom: 7 });
await call('map_set_view', { layerId: 'sects' });
await call('map_show_layer', { id: 'bad', geojson: '{not json' }, true);
await call('map_remove_layer', { id: 'pts' });
// map_select: the window shows the selection, and map_get_state reports it.
await call('map_select', { layerId: 'sects', where: { rate: { min: 0.01 } } });
const mapSel = JSON.parse((await call('map_get_state', { fields: ['rate'] })).content[0].text);
if (mapSel.selectedCount !== 2 || mapSel.selected.some((f) => f.properties.rate < 0.01)) {
    failed++;
    console.log(`FAIL map_select: expected the 2 sections with rate >= 0.01, got ${JSON.stringify(mapSel.selected)}`);
}
await call('map_select', { layerId: 'sects', indices: [0], mode: 'add' });
await call('map_select', { layerId: 'nope', indices: [0] }, true);
const shot = await call('screenshot');
fs.writeFileSync(shotPath, Buffer.from(shot.content[0].data, 'base64'));
await call('map_remove_layer', { all: true });

// A second map window, with its own layers.
await call('map_show_layer', { map: 'second', id: 'pts', geojson: { type: 'Point', coordinates: [174.78, -41.29] } });
const second = JSON.parse((await call('map_get_state', { map: 'second' })).content[0].text);
const mapIds = JSON.parse((await call('get_state')).content[0].text).maps.map((m) => m.id);
if (second.layers.length !== 1 || String(mapIds) !== 'main,second') {
    failed++;
    console.log(`FAIL second map: got layers ${JSON.stringify(second.layers)}, maps ${mapIds}`);
}

// Charts: a file-backed bar chart with the page's default selection, and an inline pie
// chart whose own selection starts on one slice, which must map back to two source rows.
const csv = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nzshm-charts-')), 'rates.csv');
fs.writeFileSync(csv, 'fault,rate\nAlpine,0.5\nAlpine,0.25\nHope,0.125\nWellington,1\n');
const bars = { mark: 'bar', encoding: { x: { field: 'fault', type: 'nominal' }, y: { field: 'rate', aggregate: 'sum', type: 'quantitative' } } };
await call('chart_show', { id: 'bars', title: 'Rates by fault', spec: bars, path: csv });
await call('chart_show', {
    id: 'pie',
    spec: {
        data: { values: 'fault,rate\nAlpine,0.5\nAlpine,0.25\nHope,0.125', format: { type: 'csv' } },
        params: [{ name: 'pick', select: { type: 'point', fields: ['fault'] }, value: [{ fault: 'Alpine' }] }],
        mark: 'arc',
        encoding: { theta: { field: 'rate', aggregate: 'sum', type: 'quantitative' }, color: { field: 'fault', type: 'nominal' } },
    },
});
const state = JSON.parse((await call('chart_get_state')).content[0].text);
if (state.selectedCount !== 2 || state.selectedStats.rate?.sum !== 0.75) {
    failed++;
    console.log(`FAIL pie selection: expected 2 rows summing to 0.75, got ${JSON.stringify(state.selectedStats)}`);
}
// A line chart offers all three selections; a preset range must select the rows inside it.
const line = JSON.parse((await call('chart_show', { id: 'line', spec: { data: { values: [1, 2, 3, 4].map((m) => ({ m, r: m })) }, mark: 'line', encoding: { x: { field: 'm', type: 'quantitative' }, y: { field: 'r', type: 'quantitative' } } } })).content[0].text);
if (String(line.shown.selectModes) !== 'range,line,points') {
    failed++;
    console.log(`FAIL line chart modes: got ${JSON.stringify(line.shown.selectModes)}`);
}
await call('chart_show', {
    id: 'line',
    spec: {
        data: { values: [1, 2, 3, 4].map((m) => ({ m, r: m })) },
        params: [{ name: 'range', select: { type: 'interval', encodings: ['x'] }, value: { x: [1.5, 3.5] } }],
        mark: 'line',
        encoding: { x: { field: 'm', type: 'quantitative' }, y: { field: 'r', type: 'quantitative' } },
    },
});
const ranged = JSON.parse((await call('chart_get_state', { id: 'line' })).content[0].text);
if (ranged.selectedStats.r?.sum !== 5) {
    failed++;
    console.log(`FAIL range selection: expected rows 2 and 3 (sum 5), got ${JSON.stringify(ranged.selectedStats)}`);
}
// Each check: a chart, and the rowCount, selected sum of "v" or selection modes it must give.
async function check(what, args, want) {
    const shown = JSON.parse((await call('chart_show', args)).content[0].text).shown;
    const s = JSON.parse((await call('chart_get_state', { id: args.id })).content[0].text);
    const got = { rows: s.chart.rowCount, sum: s.selectedStats.v?.sum, modes: String(shown.selectModes) };
    const bad = Object.keys(want).filter((k) => got[k] !== want[k]);
    if (bad.length) {
        failed++;
        console.log(`FAIL ${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    }
    return s;
}
const months = [1, 2, 3].map((m) => ({ date: `2020-0${m}-15`, v: 2 ** (m - 1) }));
await check(
    'range over dates given as strings',
    {
        id: 'dates',
        spec: {
            data: { values: months },
            params: [{ name: 'r', select: { type: 'interval', encodings: ['x'] }, value: { x: [{ year: 2020, month: 'Feb', date: 1 }, { year: 2020, month: 'Mar', date: 1 }] } }],
            mark: 'line',
            encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'v', type: 'quantitative' } },
        },
    },
    { rows: 3, sum: 2 },
);
await check(
    'points on a time unit',
    {
        id: 'months',
        spec: {
            data: { values: months },
            params: [{ name: 'p', select: { type: 'point', encodings: ['x'] }, value: [{ x: { year: 2020, month: 'Mar', date: 1 } }] }],
            mark: 'bar',
            encoding: { x: { field: 'date', timeUnit: 'yearmonth', type: 'ordinal' }, y: { field: 'v', aggregate: 'sum', type: 'quantitative' } },
        },
    },
    { rows: 3, sum: 4 },
);
const xy = { mark: 'point', encoding: { x: { field: 'v', type: 'quantitative' }, y: { field: 'v', type: 'quantitative' } } };
await check('sequence data', { id: 'seq', spec: { data: { sequence: { start: 0, stop: 4, as: 'v' } }, ...xy } }, { rows: 4 });
await check('a named dataset', { id: 'named', spec: { data: { name: 'd' }, datasets: { d: [{ v: 1 }, { v: 2 }] }, ...xy } }, { rows: 2 });
await check('values in an object', { id: 'obj', spec: { data: { values: { rows: [{ v: 1 }] }, format: { property: 'rows' } }, ...xy } }, { rows: 1 });
const stackedArea = {
    data: { values: [1, 2, 3].flatMap((m) => ['a', 'b'].map((k) => ({ m, k, v: m }))) },
    mark: 'area',
    encoding: { x: { field: 'm', type: 'quantitative' }, y: { field: 'v', type: 'quantitative' }, color: { field: 'k', type: 'nominal' } },
};
await check('a stacked area chart', { id: 'area', spec: stackedArea }, { rows: 6, modes: 'range,line,points' });
await check(
    'a reference rule as the first layer',
    {
        id: 'ref',
        spec: {
            data: { values: [1, 2, 3].map((m) => ({ m, v: m })) },
            layer: [
                { data: { values: [{ r: 2 }] }, mark: 'rule', encoding: { y: { field: 'r', type: 'quantitative' } } },
                { mark: 'line', encoding: { x: { field: 'm', type: 'quantitative' }, y: { field: 'v', type: 'quantitative' } } },
            ],
        },
    },
    { rows: 3, modes: 'range,line,points' },
);
const all = JSON.parse((await call('chart_get_state', { id: 'ref', rows: true })).content[0].text);
if (all.rows?.length !== 3) {
    failed++;
    console.log(`FAIL chart_get_state rows: expected 3 rows, got ${JSON.stringify(all.rows)}`);
}
// Links: the "line" chart's preset range (2 rows) drives a map layer with one point per row,
// and the main map's (empty) selection drives a chart.
const linkScript = path.join(root, 'test', 'fixtures', 'link-script.mjs');
const linked = JSON.parse(
    (await call('link_create', { id: 'to-map', source: { kind: 'chart', id: 'line' }, target: { kind: 'map', id: 'second', layer: 'linked' }, command: [process.execPath, linkScript, 'map'] })).content[0].text,
);
if (linked.result?.featureCount !== 2) {
    failed++;
    console.log(`FAIL chart -> map link: expected 2 features, got ${JSON.stringify(linked.result)}`);
}
await call('link_create', { id: 'to-chart', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'linked' }, command: [process.execPath, linkScript, 'chart'] });
await call('link_create', { id: 'broken', source: { kind: 'map', id: 'main' }, target: { kind: 'chart', id: 'linked' }, command: [process.execPath, linkScript, 'fail'] }, true);
await call('link_list');
await call('link_remove', { id: 'to-chart' });
await call('chart_show', { id: 'bad', spec: { mark: 'nope' } }, true);
await call('chart_show', { id: 'ref', title: 'Renamed', spec: { mark: 'nope' } }, true);
// chart_select: picks rows on a chart without its own selections, and the page reports them.
const selSpec = { data: { values: [1, 2, 3, 4].map((m) => ({ m, v: m })) }, mark: 'bar', encoding: { x: { field: 'm', type: 'ordinal' }, y: { field: 'v', type: 'quantitative' } } };
await call('chart_show', { id: 'sel', spec: selSpec });
async function checkSelect(what, args, want) {
    const r = JSON.parse((await call('chart_select', { id: 'sel', ...args })).content[0].text);
    const got = { count: r.selectedCount, sum: r.selectedStats.v?.sum, mode: r.chart.selectMode };
    if (Object.keys(want).some((k) => got[k] !== want[k])) {
        failed++;
        console.log(`FAIL chart_select ${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    }
}
await checkSelect('where', { where: { v: { min: 3 } } }, { count: 2, sum: 7, mode: 'rows' });
await checkSelect('add', { rows: [0], mode: 'add' }, { count: 3, sum: 8 });
const selShot = await call('screenshot', { chart: 'sel' });
await checkSelect('remove', { where: { v: 4 }, mode: 'remove' }, { count: 2, sum: 4 });
await checkSelect('clear', { clear: true }, { count: 0, mode: 'none' });
await call('chart_select', { id: 'sel', rows: [9] }, true);
await call('chart_select', { id: 'pie', rows: [0] }, true); // the pie defines its own selection
const chartShot = await call('screenshot', { chart: 'bars' });
const chartShotPath = shotPath.replace(/(\.png)?$/, '-chart.png');
fs.writeFileSync(chartShotPath, Buffer.from(chartShot.content[0].data, 'base64'));
const selShotPath = shotPath.replace(/(\.png)?$/, '-select.png');
fs.writeFileSync(selShotPath, Buffer.from(selShot.content[0].data, 'base64'));
// export: a chart (PNG, SVG, Markdown) and a map (PNG, Markdown), twice to check the -1 names.
const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nzshm-mapchart-export-'));
for (const args of [{ chart: 'bars' }, { chart: 'bars' }, { map: 'main' }]) {
    const r = await call('export', { path: exportDir, ...args });
    const { files } = JSON.parse(r.content[0].text);
    const png = fs.readFileSync(files.png);
    if (png.readUInt32BE(0) !== 0x89504e47 || (args.chart && !fs.readFileSync(files.svg, 'utf8').includes('<svg'))) {
        failed++;
        console.log(`FAIL export ${JSON.stringify(args)}: bad files ${JSON.stringify(files)}`);
    } else console.log(`     ${Object.values(files).map((f) => path.basename(f)).join(', ')}; PNG ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
}
await call('chart_remove', { id: 'pie' });
await client.close();
console.log(`screenshots: ${shotPath}, ${chartShotPath}, ${selShotPath}; exports: ${exportDir}`);
process.exit(failed ? 1 : 0);
