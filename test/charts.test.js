import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';
import { summarise } from '../src/charts.js';

/** Stands in for one chart's window: records requests and answers getState with canned rows. */
class FakeView {
    constructor({ id, title, onClosed, onFocus }) {
        Object.assign(this, { id, title, onClosed, onFocus });
        this.calls = [];
        this.exists = false;
        this.closed = false;
        this.state = { id, title, rowCount: 0, fields: [], stats: {}, selected: [] };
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
        if (fails.get(method)) {
            fails.set(method, fails.get(method) - 1);
            throw Object.assign(new Error('Unrecognized mark type'), { fromPage: true });
        }
        if (this.timeoutNext === method) {
            this.timeoutNext = null;
            throw new Error(`The chart window did not answer "${method}" within 10 s.`);
        }
        if (method === 'setSelection') return { matched: 2, selectedCount: 2 };
        return method === 'getState' ? this.state : { id: params.id };
    }
    async screenshot() {
        this.calls.push(['screenshot']);
        return Buffer.from('png');
    }
    setTitle(title) {
        this.title = title;
    }
    close() {
        this.exists = false;
        this.closed = true;
    }
}

const spec = { mark: 'bar', encoding: { x: { field: 'fault' }, y: { field: 'rate', aggregate: 'sum' } } };
let views; // every chart window made, in order
let fails; // method -> how many of the next requests for it the page rejects
let client;
const view = (id) => views.findLast((v) => v.id === id);

beforeEach(async () => {
    views = [];
    fails = new Map();
    const chartView = (opts) => views[views.push(new FakeView(opts)) - 1];
    const server = createMcpServer({ mapView: () => ({ isOpen: () => false }), chartView });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
});

afterEach(() => client.close());

async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: r.content[0].text, value: r.isError || r.content[0].type !== 'text' ? r.content[0] : JSON.parse(r.content[0].text) };
}

test('lists the chart tools next to the map tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('chart_')).sort();
    assert.deepEqual(names, ['chart_get_state', 'chart_remove', 'chart_select', 'chart_show']);
});

test('chart_show opens a window for the chart and sends the spec with the data file text', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'charts-')), 'rates.csv');
    fs.writeFileSync(file, 'fault,rate\nAlpine,0.01\n');
    await call('chart_show', { id: 'c', title: 'Rates', spec, path: file });
    assert.equal(views.length, 1);
    assert.equal(view('c').title, 'Rates');
    assert.deepEqual(view('c').calls, [['setChart', { id: 'c', title: 'Rates', spec, data: { text: 'fault,rate\nAlpine,0.01\n', type: 'csv' } }]]);
});

test('each chart gets its own window; replacing one reuses it', async () => {
    await call('chart_show', { id: 'a', spec });
    await call('chart_show', { id: 'b', spec });
    await call('chart_show', { id: 'a', title: 'A2', spec });
    assert.deepEqual(views.map((v) => v.id), ['a', 'b']);
    assert.deepEqual(view('a').calls.map(([m]) => m), ['setChart', 'setChart']);
    assert.equal(view('a').title, 'A2');
});

test('chart_show rejects unsupported data files', async () => {
    const r = await call('chart_show', { id: 'c', spec, path: 'C:/data/rates.xlsx' });
    assert.equal(r.isError, true);
    assert.match(r.text, /use \.csv, \.tsv or \.json/);
});

test('a new chart the page rejects is not kept, and its window closes', async () => {
    fails.set('setChart', 1);
    assert.equal((await call('chart_show', { id: 'c', spec })).isError, true);
    assert.equal(view('c').closed, true);
    assert.deepEqual((await call('get_state')).value.charts, []);
});

test('a replacement the page rejects keeps the previous chart, and no redraw', async () => {
    await call('chart_show', { id: 'a', title: 'A', spec });
    fails.set('setChart', 1);
    assert.equal((await call('chart_show', { id: 'a', title: 'Bad', spec: { mark: 'nope' } })).isError, true);
    assert.deepEqual((await call('get_state')).value.charts.map((c) => [c.id, c.title]), [['a', 'A']]);
    assert.equal((await call('chart_get_state')).value.chart.title, 'A');
    view('a').calls = [];
    await call('screenshot', { chart: 'a' });
    assert.deepEqual(view('a').calls.map(([m]) => m), ['screenshot']);
});

test('a reopened window gets its chart again', async () => {
    await call('chart_show', { id: 'a', spec });
    view('a').exists = false;
    view('a').calls = [];
    await call('chart_get_state', { id: 'a' });
    assert.deepEqual(view('a').calls.map(([m]) => m), ['setChart', 'getState']);
});

test('a request the window does not answer makes it redraw on the next call', async () => {
    await call('chart_show', { id: 'a', spec });
    view('a').timeoutNext = 'getState';
    assert.equal((await call('chart_get_state')).isError, true);
    view('a').calls = [];
    await call('chart_get_state');
    assert.deepEqual(view('a').calls.map(([m]) => m), ['setChart', 'getState']);
});

test('closing a chart window removes the chart', async () => {
    await call('chart_show', { id: 'a', spec });
    await call('chart_show', { id: 'b', spec });
    view('b').onClosed();
    assert.deepEqual((await call('get_state')).value.charts, [{ id: 'a', title: 'a', active: true, hidden: false, links: [] }]);
});

test('chart_remove forgets the chart and closes its window', async () => {
    await call('chart_show', { id: 'a', spec });
    const r = await call('chart_remove', { id: 'a' });
    assert.deepEqual(r.value, { removed: 'a', charts: [] });
    assert.equal(view('a').closed, true);
    assert.equal((await call('chart_remove', { id: 'a' })).isError, true);
});

test('the active chart is the one last shown or brought forward', async () => {
    await call('chart_show', { id: 'a', spec });
    await call('chart_show', { id: 'b', spec });
    assert.equal((await call('chart_get_state')).value.chart.id, 'b');
    view('a').onFocus();
    assert.equal((await call('chart_get_state')).value.chart.id, 'a');
});

test('chart_get_state returns the selected source rows and their sums', async () => {
    await call('chart_show', { id: 'c', spec });
    Object.assign(view('c').state, {
        rowCount: 3,
        fields: ['fault', 'rate'],
        stats: { rate: { count: 3, min: 1, max: 4, mean: 7 / 3, sum: 7 } },
        selected: [
            { fault: 'Alpine', rate: 1 },
            { fault: 'Alpine', rate: 2 },
        ],
    });
    const { value } = await call('chart_get_state');
    assert.deepEqual(view('c').calls.at(-1), ['getState', { fields: undefined, rows: false }]);
    assert.equal(value.active, undefined);
    assert.equal(value.charts, undefined);
    assert.equal(value.selectedCount, 2);
    assert.equal(value.selectedStats.rate.sum, 3);
    assert.equal(value.stats.rate.sum, 7);
    assert.equal(value.chart.rowCount, 3);
    assert.deepEqual(value.chart.fields, ['fault', 'rate']);
    assert.equal(value.rows, undefined);
});

test('chart_get_state asks for all rows only when "rows" is set', async () => {
    await call('chart_show', { id: 'c', spec });
    view('c').state.rows = [{ a: 1 }, { a: 2 }, { a: 3 }];
    const { value } = await call('chart_get_state', { rows: true, fields: ['a'], limit: 2 });
    assert.deepEqual(view('c').calls.at(-1), ['getState', { fields: ['a'], rows: true }]);
    assert.deepEqual(value.rows, [{ a: 1 }, { a: 2 }]);
});

test('chart_get_state with no charts says so without opening a window', async () => {
    const r = await call('chart_get_state');
    assert.equal(r.isError, true);
    assert.match(r.text, /No chart is shown/);
    assert.equal(views.length, 0);
});

test('summarise picks fields and limits the rows returned', () => {
    const selected = [{ a: 1, b: 'x' }, { a: 3, b: 'z' }];
    const s = summarise({ id: 'c', title: 'C', rowCount: 3, fields: ['a', 'b'], stats: {}, selected }, ['a'], 1);
    assert.deepEqual(s.selected, [{ a: 1 }]);
    assert.equal(s.selectedCount, 2);
    assert.equal(s.selectedStats.a.sum, 4);
});

test('screenshot captures the requested chart window', async () => {
    await call('chart_show', { id: 'a', spec });
    await call('chart_show', { id: 'b', spec });
    const r = await call('screenshot', { chart: 'a' });
    assert.equal(r.value.type, 'image');
    assert.deepEqual(view('a').calls.at(-1), ['screenshot']);
    // Without an id: the window last drawn on or brought forward, here chart "b".
    assert.deepEqual(JSON.parse((await client.callTool({ name: 'screenshot', arguments: {} })).content[1].text), { chart: 'b' });
    view('a').onFocus();
    assert.deepEqual(JSON.parse((await client.callTool({ name: 'screenshot', arguments: {} })).content[1].text), { chart: 'a' });
    assert.match((await call('screenshot', { chart: 'nope' })).text, /No chart "nope"/);
    assert.match((await call('screenshot', { map: 'main', chart: 'a' })).text, /not both/);
});

test('chart_show has no starting selection mode: the gesture picks it', async () => {
    await call('chart_show', { id: 'c', spec, select: 'line' });
    assert.equal('select' in view('c').calls[0][1], false);
});

test('chart_select sends the pick to the chart and returns its new selection', async () => {
    await call('chart_show', { id: 'a', spec });
    await call('chart_show', { id: 'c', spec });
    Object.assign(view('c').state, { rowCount: 3, fields: ['fault', 'rate'], selectMode: 'rows', selected: [{ fault: 'Alpine', rate: 1 }, { fault: 'Alpine', rate: 2 }] });
    const r = await call('chart_select', { where: { fault: 'Alpine' }, mode: 'add', limit: 1 });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(view('c').calls.at(-2), ['setSelection', { rows: undefined, where: { fault: 'Alpine' }, mode: 'add', clear: false }]);
    assert.equal(r.value.matched, 2);
    assert.equal(r.value.chart.id, 'c'); // the active chart
    assert.equal(r.value.chart.selectMode, 'rows');
    assert.equal(r.value.selectedCount, 2);
    assert.equal(r.value.selected.length, 1);
    assert.equal(r.value.selectedStats.rate.sum, 3);
    await call('chart_select', { id: 'a', rows: [0, 2] });
    assert.deepEqual(view('a').calls.at(-2)[1].rows, [0, 2]);
    await call('chart_select', { id: 'a', clear: true });
    assert.equal(view('a').calls.at(-2)[1].clear, true);
});

test('chart_select needs something to pick, and a chart', async () => {
    assert.match((await call('chart_select', { rows: [0] })).text, /No chart is shown/);
    await call('chart_show', { id: 'c', spec });
    assert.match((await call('chart_select', {})).text, /Give "rows" or "where"/);
    assert.match((await call('chart_select', { clear: true, rows: [0] })).text, /"clear" takes no/);
    assert.equal(view('c').calls.some(([m]) => m === 'setSelection'), false);
});

test('a chart that rejects the pick returns its error', async () => {
    await call('chart_show', { id: 'c', spec });
    fails.set('setSelection', 1);
    assert.match((await call('chart_select', { rows: [0] })).text, /Unrecognized mark type/);
});
