import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';
import { exportMarkdown, writeExport } from '../src/export.js';
import { defaultNotesDir, describe, Notebook } from '../src/notes.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
const readJson = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'));
const readHtml = (dir) => fs.readFileSync(path.join(dir, 'notes.html'), 'utf8');

const mapFacts = {
    kind: 'map',
    map: 'main',
    layers: [{ id: 's', name: 'Sections', description: 'Participation rates of the joint solution C:/runs/x/solution.zip', source: 'inline', featureCount: 2 }],
    models: [],
    links: [],
    view: { center: [-41.3, 174.8], zoom: 7, bounds: [[-42, 173], [-40, 176]] },
    selectedCount: 1,
    selectedStats: { s: { rate: { count: 1, sum: 0.01, min: 0.01, max: 0.01, mean: 0.01 } } },
    drawn: { count: 0 },
};

// ---- the notebook ----

test('nothing is written until the first entry', () => {
    const dir = path.join(tmp(), 'nb');
    const nb = new Notebook({ dir });
    assert.equal(nb.entries.length, 0);
    assert.equal(fs.existsSync(dir), false);
});

test('a snapshot writes its PNG, notes.json and notes.html, described by how its data was made', () => {
    const dir = tmp();
    const nb = new Notebook({ dir });
    const e = nb.add({ author: 'user', window: { kind: 'map', id: 'main' }, png: Buffer.from('png'), facts: mapFacts });
    assert.equal(e.id, 1);
    assert.equal(e.image, '001-map-main.png');
    assert.equal(fs.readFileSync(path.join(dir, e.image), 'utf8'), 'png');
    assert.equal(e.descriptionBy, 'server');
    assert.equal(e.description, 'Participation rates of the joint solution C:/runs/x/solution.zip');
    assert.deepEqual(readJson(dir).entries[0].facts, mapFacts);
    const html = readHtml(dir);
    assert.match(html, /<img src="001-map-main\.png"/);
    assert.match(html, /class="description"><p>Participation rates/);
});

test('notes are escaped and keep simple Markdown', () => {
    const dir = tmp();
    const nb = new Notebook({ dir });
    const shot = nb.add({ author: 'user', window: { kind: 'map', id: 'main' }, png: Buffer.from('png'), facts: mapFacts });
    nb.setNote(shot.id, 'Check <this> **later**\n\n- one\n- two');
    const html = readHtml(dir);
    assert.match(html, /Check &lt;this&gt; <strong>later<\/strong>/);
    assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
    assert.throws(() => nb.setNote(7, 'x'), /No snapshot 7/);
});

test('an existing notebook is continued, and ids keep counting', () => {
    const dir = tmp();
    new Notebook({ dir }).add({ author: 'user', note: 'first' });
    const nb = new Notebook({ dir });
    assert.equal(nb.add({ author: 'user', note: 'second' }).id, 2);
    assert.deepEqual(readJson(dir).entries.map((e) => e.note), ['first', 'second']);
});

test('a broken notes.json is reported, not overwritten', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'notes.json'), '{oops');
    const nb = new Notebook({ dir });
    assert.throws(() => nb.add({ author: 'user', note: 'x' }), /not valid JSON/);
    assert.equal(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'), '{oops');
});

test('descriptions say how the data was made: descriptions, else source files, and links', () => {
    const chart = { id: 'mfd', title: 'MFD', selectMode: 'range', rowCount: 120, fields: ['mag', 'rate'] };
    assert.equal(describe({ kind: 'chart', chart, description: 'MFD of the joint solution C:/s.zip', file: 'C:/mfd.csv' }), 'MFD of the joint solution C:/s.zip');
    assert.equal(describe({ kind: 'chart', chart, description: null, file: 'C:/mfd.csv' }), 'MFD, from C:/mfd.csv.');
    const link = { id: 'l', source: { kind: 'map', id: 'main' }, command: ['python', 'C:/link_mfd.py'] };
    assert.equal(
        describe({ kind: 'chart', chart, description: null, file: null, links: [link] }),
        'MFD, inline data.\nRedrawn from the selection in map "main" by link "l" (python C:/link_mfd.py).',
    );
    const layers = [
        { id: 'pga', name: 'PGA', description: 'PGA 2% in 50 years', source: 'C:/pga.geojson' },
        { id: 's', name: 'Sections', description: null, source: 'C:/sections.geojson' },
    ];
    const models = [{ id: 'lidar', name: 'Lidar', description: null, path: 'C:/tile.laz' }];
    assert.equal(
        describe({ kind: 'map', map: 'main', layers, models, links: [{ ...link, source: { kind: 'chart', id: 'mfd' }, layer: 's' }] }),
        'PGA: PGA 2% in 50 years\nSections: from C:/sections.geojson.\nLidar: from C:/tile.laz.\ns: redrawn from the selection in chart "mfd" by link "l" (python C:/link_mfd.py).',
    );
    assert.equal(describe({ kind: 'map', map: 'main', layers: [], models: [] }), 'Map "main" with no data layers.');
});

test('the default folder is named by the start time and process id, under NZSHM_NOTES_DIR or Documents', () => {
    const now = new Date(2026, 10, 3, 9, 5, 7);
    assert.equal(defaultNotesDir({ NZSHM_NOTES_DIR: 'D:/notes' }, now, 42), path.join('D:/notes', '2026-11-03_090507_42'));
    assert.equal(defaultNotesDir({}, now, 42), path.join(os.homedir(), 'Documents', 'nzshm-mapchart-notes', '2026-11-03_090507_42'));
});

// ---- through the server ----

class FakeMap {
    constructor() {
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
        if (method === 'setSelection') this.state.selected = params.selected;
        return method === 'getState' ? this.state : {};
    }
    async screenshot(opts) {
        this.shotOpts = opts;
        return Buffer.from('map-png');
    }
    close() {}
}

class FakeChart extends FakeMap {
    constructor(opts) {
        super();
        Object.assign(this, opts);
        this.state = { selectMode: 'points', rowCount: 2, fields: ['fault', 'rate'], stats: {}, selected: [{ fault: 'Alpine', rate: 0.01 }] };
    }
    async screenshot() {
        return Buffer.from('chart-png');
    }
    async request(method, params) {
        if (method === 'png') return `data:image/png;base64,${Buffer.from(`chart-png-x${params.scale}`).toString('base64')}`;
        return method === 'svg' ? '<svg>chart</svg>' : super.request(method, params);
    }
    setTitle() {}
}

const sections = {
    type: 'FeatureCollection',
    features: [
        { type: 'Feature', properties: { name: 'Alpine', rate: 0.01 }, geometry: { type: 'LineString', coordinates: [[170, -43.5], [171, -43]] } },
        { type: 'Feature', properties: { name: 'Wellington', rate: 0.002 }, geometry: { type: 'LineString', coordinates: [[174.7, -41.3], [175, -41]] } },
    ],
};

let dir;
let mainMap;
let charts;
let opened;
let openError; // what openPath returns: "" for success
let client;

beforeEach(async () => {
    dir = tmp();
    mainMap = new FakeMap();
    charts = [];
    opened = [];
    openError = '';
    const server = createMcpServer({
        mapView: () => mainMap,
        chartView: (opts) => charts[charts.push(new FakeChart(opts)) - 1],
        openPath: async (file) => (opened.push(file), openError),
        notesOptions: { dir },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
});

afterEach(() => client.close());

async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: r.content[0].text, value: r.isError ? null : JSON.parse(r.content[0].text) };
}

test("the server instructions name this session's notebook folder", () => {
    assert.match(client.getInstructions(), new RegExp(`notebook, ${dir.replace(/[\\.]/g, '\\$&')} `));
});

test('get_state lists the maps and charts, which are active and hidden, the current window and the notes folder', async () => {
    let state = (await call('get_state')).value;
    assert.deepEqual(state.maps, [{ id: 'main', title: 'main', view: '2d', active: true, hidden: true, layers: [], links: [] }]);
    assert.deepEqual(state.charts, []);
    assert.deepEqual(state.current, { kind: 'map', id: 'main' });
    assert.deepEqual(state.notes, { dir, document: path.join(dir, 'notes.html') });
    await call('map_show_layer', { id: 's', geojson: sections });
    await call('chart_show', { id: 'rates', title: 'Rates', spec: { mark: 'bar' } });
    charts[0].isVisible = () => false; // minimised
    state = (await call('get_state')).value;
    assert.deepEqual(state.maps.map((m) => [m.id, m.active, m.hidden, m.layers]), [['main', true, false, ['s']]]);
    assert.deepEqual(state.charts, [{ id: 'rates', title: 'Rates', active: true, hidden: true, links: [] }]);
    assert.deepEqual(state.current, { kind: 'chart', id: 'rates' });
});

test('notes_add is the only notes tool', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('notes_'));
    assert.deepEqual(names, ['notes_add']);
});

test("a map window's Snapshot button saves its screenshot, described by its layers' descriptions", async () => {
    await call('map_show_layer', { id: 's', name: 'Sections', description: 'Participation rates of C:/s.zip', geojson: sections, style: { colorBy: 'rate' } });
    await call('map_select', { layerId: 's', indices: [0] });
    const r = await mainMap.onNotes({ action: 'snapshot' });
    assert.equal(r.id, 1);
    assert.equal(r.description, 'Participation rates of C:/s.zip');
    assert.equal(fs.readFileSync(path.join(dir, '001-map-main.png'), 'utf8'), 'map-png');
    // The selection is kept with the facts, not in the description.
    assert.equal(readJson(dir).entries[0].facts.selectedCount, 1);
    // The note the user adds after the snapshot goes on the same entry.
    await mainMap.onNotes({ action: 'note', id: 1, text: '  Alpine stands out  ' });
    const entry = readJson(dir).entries[0];
    assert.equal(entry.author, 'user');
    assert.equal(entry.note, 'Alpine stands out');
});

test("a chart window's Snapshot button adds snapshots, and opens the document after the first", async () => {
    await call('chart_show', { id: 'rates', title: 'Rates', description: 'MFD of the joint solution C:/s.zip', spec: { mark: 'bar' } });
    const shot = await charts[0].onNotes({ action: 'snapshot' });
    assert.equal(shot.description, 'MFD of the joint solution C:/s.zip');
    assert.equal(fs.readFileSync(path.join(dir, '001-chart-rates.png'), 'utf8'), 'chart-png');
    assert.equal(fs.readFileSync(path.join(dir, '001-chart-rates.svg'), 'utf8'), '<svg>chart</svg>');
    assert.match(fs.readFileSync(path.join(dir, 'notes.html'), 'utf8'), /<a href="001-chart-rates.svg">SVG<\/a>/);
    // There are no notes on their own: a note goes on a snapshot.
    await assert.rejects(charts[0].onNotes({ action: 'note', text: 'Plain note' }), /A note goes on a snapshot/);
    assert.deepEqual(opened, []);
    // The document opens once the first snapshot is done (here without a note), not again.
    assert.equal((await charts[0].onNotes({ action: 'note', id: 1, text: null })).opened, true);
    assert.equal(readJson(dir).entries[0].note, undefined);
    await charts[0].onNotes({ action: 'snapshot' });
    assert.equal((await charts[0].onNotes({ action: 'note', id: 2, text: 'second' })).opened, false);
    assert.deepEqual(opened, [path.join(dir, 'notes.html')]);
});

test('a failed open of the document is tried again on the next snapshot', async () => {
    await call('chart_show', { id: 'c', spec: { mark: 'bar' } });
    await charts[0].onNotes({ action: 'snapshot' });
    openError = 'no browser';
    await assert.rejects(charts[0].onNotes({ action: 'note', id: 1, text: null }), /could not open .*no browser/);
    openError = '';
    await charts[0].onNotes({ action: 'snapshot' });
    assert.equal((await charts[0].onNotes({ action: 'note', id: 2, text: null })).opened, true);
    assert.equal(opened.length, 2);
});

test('a chart drawn without a description is described by its data file', async () => {
    const file = path.join(dir, 'rates.csv');
    fs.writeFileSync(file, 'fault,rate\nAlpine,0.01\n');
    await call('chart_show', { id: 'rates', description: 'MFD of C:/s.zip', spec: { mark: 'bar' }, path: file });
    await call('chart_show', { id: 'rates', spec: { mark: 'bar' }, path: file });
    assert.equal((await charts[0].onNotes({ action: 'snapshot' })).description, 'rates, from ' + file + '.');
});

test('notes_add snapshots a window on request, with a note', async () => {
    await call('map_show_layer', { id: 's', geojson: sections });
    const added = (await call('notes_add', { text: 'Two faults' })).value.added;
    assert.equal(added.author, 'claude');
    assert.equal(added.note, 'Two faults');
    assert.equal(added.image, path.join(dir, '001-map-main.png'));
    assert.equal(added.description, 's, inline data.');
    assert.equal(added.facts, undefined);
    assert.equal(readJson(dir).entries[0].facts.layers[0].featureCount, 2);
    const own = (await call('notes_add', { map: 'main', description: 'Two NZ faults, by hand' })).value.added;
    assert.equal(own.description, 'Two NZ faults, by hand');
    assert.equal((await call('notes_add', { map: 'main', chart: 'x' })).isError, true);
});

// ---- export ----

test('writeExport writes all files under one stem, adding -1, -2, … when any exists', () => {
    const d = tmp();
    const md = (base) => `![x](${base}.png)`;
    assert.deepEqual(writeExport(path.join(d, 'fig.png'), 'x', { png: 'a' }, md), { png: path.join(d, 'fig.png'), md: path.join(d, 'fig.md') });
    // Only the .md of the next stem exists: that stem is skipped as a whole.
    fs.writeFileSync(path.join(d, 'fig-1.md'), 'mine');
    const second = writeExport(path.join(d, 'fig'), 'x', { png: 'b' }, md);
    assert.deepEqual(second, { png: path.join(d, 'fig-2.png'), md: path.join(d, 'fig-2.md') });
    assert.equal(fs.readFileSync(second.md, 'utf8'), '![x](fig-2.png)');
    assert.equal(fs.readFileSync(path.join(d, 'fig-1.md'), 'utf8'), 'mine');
    // A folder (existing, or ending in a separator, made if needed) gets the default name.
    assert.equal(writeExport(d, 'chart-mfd', { png: 'c' }).png, path.join(d, 'chart-mfd.png'));
    assert.equal(writeExport(path.join(d, 'new', 'sub') + path.sep, 'map-main', { png: 'd' }).png, path.join(d, 'new', 'sub', 'map-main.png'));
    // Other dots stay in the name.
    assert.equal(writeExport(path.join(d, 'fig.v2'), 'x', { png: 'e' }).png, path.join(d, 'fig.v2.png'));
    assert.throws(() => writeExport('figs/fig', 'x', { png: 'f' }), /must be absolute/);
});

test('exportMarkdown has the heading, note, image and description of the notes entry', () => {
    assert.equal(
        exportMarkdown({ window: { kind: 'chart', id: 'mfd', title: 'MFD' }, note: 'Steep **tail**', description: 'MFD of C:/s.zip', image: 'my fig.png' }),
        '## Chart MFD\n\nSteep **tail**\n\n![Chart MFD](my%20fig.png)\n\nMFD of C:/s.zip\n',
    );
    assert.equal(exportMarkdown({ window: { kind: 'map', id: 'main' }, description: 'd', image: 'm.png' }), '## Map main\n\n![Map main](m.png)\n\nd\n');
});

test('export writes a chart as a 2x PNG, its SVG and its notes text', async () => {
    await call('chart_show', { id: 'rates', title: 'Rates', description: 'MFD of C:/s.zip', spec: { mark: 'bar' } });
    const out = tmp();
    const r = (await call('export', { path: out, text: 'Note' })).value;
    assert.deepEqual(r.files, { png: path.join(out, 'chart-rates.png'), svg: path.join(out, 'chart-rates.svg'), md: path.join(out, 'chart-rates.md') });
    assert.equal(fs.readFileSync(r.files.png, 'utf8'), 'chart-png-x2');
    assert.equal(fs.readFileSync(r.files.svg, 'utf8'), '<svg>chart</svg>');
    assert.equal(r.text, '## Chart Rates\n\nNote\n\n![Chart Rates](chart-rates.png)\n\nMFD of C:/s.zip\n');
    assert.equal(fs.readFileSync(r.files.md, 'utf8'), r.text);
    // Again: new names, and the notebook is untouched.
    assert.equal((await call('export', { path: out, chart: 'rates' })).value.files.png, path.join(out, 'chart-rates-1.png'));
    assert.equal(fs.existsSync(path.join(dir, 'notes.json')), false);
});

test('export writes a map at full resolution, without an SVG', async () => {
    await call('map_show_layer', { id: 's', geojson: sections, description: 'Two faults' });
    const out = tmp();
    const r = (await call('export', { path: path.join(out, 'faults.md'), map: 'main', description: 'By hand' })).value;
    assert.deepEqual(r.files, { png: path.join(out, 'faults.png'), md: path.join(out, 'faults.md') });
    assert.deepEqual(mainMap.shotOpts, { full: true });
    assert.equal(r.text, '## Map main\n\n![Map main](faults.png)\n\nBy hand\n');
    assert.match((await call('export', { path: out, map: 'main', chart: 'x' })).text, /not both/);
    assert.match((await call('export', { path: 'rel' })).text, /must be absolute/);
});
