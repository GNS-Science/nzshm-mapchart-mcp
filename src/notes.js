// The notebook: a running document of snapshots (window screenshots with a description of
// how their data was made, and the user's notes), kept in one folder:
//   notes.json   the entries (the source of truth; easy to reuse)
//   notes.html   the document, rebuilt from notes.json on every change (print it for a PDF)
//   NNN-*.png    the screenshots, referenced by both
// Pure Node (no Electron), so it can be unit-tested.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { json } from './results.js';

/** The notes part of the server instructions, for the notebook in folder "dir". */
export const notesInstructions = (dir) => `Notes: each window's Snapshot button adds a screenshot and the user's optional note to this session's notebook, ${dir} (created by the first snapshot): notes.html (opened in the browser after the first snapshot), notes.json and the PNGs. Read notes.json when the user asks about their notes.
Snapshots are described with the "description" given to map_show_layer, map_show_model and chart_show, so always give one: how the data was made, in a line (inputs with paths, method, filters, cut-offs), e.g. "MFD of the joint solution C:/runs/x/solution.zip" or "PGA 2% in 50 years, and fault section participation rates cut off at 80%"; not what the window shows.
Use notes_add only when the user asks.`;

/** The "description" argument of map_show_layer, map_show_model and chart_show. */
export const describeArg = z.string().optional().describe('How the data was made, in a line: inputs with paths, method, filters, cut-offs. Describes snapshots in the notes');

const FORMAT = 'nzshm-mapchart-notes/1';
const FILE_JSON = 'notes.json';
const FILE_HTML = 'notes.html';

/**
 * Where notes go when no folder is given: a folder named by the date and time the server
 * started and its process id, so each server has its own notes, under NZSHM_NOTES_DIR or
 * Documents/nzshm-mapchart-notes.
 */
export function defaultNotesDir(env = process.env, now = new Date(), pid = process.pid) {
    const parent = env.NZSHM_NOTES_DIR || path.join(os.homedir(), 'Documents', 'nzshm-mapchart-notes');
    return path.join(parent, `${localDate(now)}_${localTime(now).replaceAll(':', '')}_${pid}`);
}

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/**
 * One notebook folder, for one server. Nothing is written until the first entry. An existing
 * notes.json in the folder is continued.
 */
export class Notebook {
    constructor({ dir = defaultNotesDir() } = {}) {
        this.dir = path.resolve(dir);
        this.loaded = null; // loaded on first use, so a broken notes.json fails a snapshot, not the startup
    }

    #data() {
        if (!this.loaded) {
            const data = readNotebook(this.dir);
            const now = new Date();
            this.loaded = { title: data?.title ?? `Notes ${localDate(now)} ${localTime(now).slice(0, 5)}`, entries: data?.entries ?? [] };
        }
        return this.loaded;
    }

    get title() {
        return this.#data().title;
    }

    get entries() {
        return this.#data().entries;
    }

    get documentPath() {
        return path.join(this.dir, FILE_HTML);
    }

    /**
     * Appends an entry and rewrites the files.
     * @param {{author: 'user'|'claude', window?: {kind: string, id: string, title?: string},
     *          png?: Buffer, svg?: string, facts?: object, description?: string, note?: string}} e
     * @returns {object} the entry
     */
    add({ author, window, png, svg, facts, description, note }) {
        const id = (this.entries.at(-1)?.id ?? 0) + 1;
        const entry = { id, time: new Date().toISOString(), author };
        if (window) entry.window = window;
        if (png) {
            fs.mkdirSync(this.dir, { recursive: true });
            entry.image = `${String(id).padStart(3, '0')}-${window ? `${window.kind}-${slug(window.id)}` : 'snapshot'}.png`;
            fs.writeFileSync(path.join(this.dir, entry.image), png);
            if (svg) {
                entry.svg = entry.image.replace(/\.png$/, '.svg');
                fs.writeFileSync(path.join(this.dir, entry.svg), svg);
            }
        }
        if (facts) {
            entry.facts = facts;
            entry.description = description ?? describe(facts);
            entry.descriptionBy = description ? author : 'server';
        } else if (description) {
            entry.description = description;
            entry.descriptionBy = author;
        }
        if (note) entry.note = note;
        this.entries.push(entry);
        this.write();
        return entry;
    }

    /** Sets the note of entry "id". */
    setNote(id, note) {
        const entry = this.entries.find((e) => e.id === id);
        if (!entry) throw new Error(`No snapshot ${id}.`);
        entry.note = note;
        this.write();
        return entry;
    }

    write() {
        fs.mkdirSync(this.dir, { recursive: true });
        writeAtomic(path.join(this.dir, FILE_JSON), JSON.stringify({ format: FORMAT, title: this.title, entries: this.entries }, null, 2));
        writeAtomic(this.documentPath, renderHtml(this.title, this.entries));
    }
}

function readNotebook(dir) {
    const file = path.join(dir, FILE_JSON);
    if (!fs.existsSync(file)) return null;
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        throw new Error(`${file} is not valid JSON (${e.message}); fix or move it before adding notes there.`);
    }
    if (data?.format !== FORMAT || !Array.isArray(data.entries)) throw new Error(`${file} is not a notebook (format "${FORMAT}").`);
    return data;
}

// Written to a temporary file first, so a reader never sees half a file.
function writeAtomic(file, text) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text);
    try {
        fs.renameSync(tmp, file);
    } catch {
        fs.writeFileSync(file, text);
        fs.rmSync(tmp, { force: true });
    }
}

const slug = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'x';

// ---- descriptions ----

/**
 * How the data in a window was made (see capture in mcp.js for the facts): the description
 * Claude gave each layer, point cloud or chart, else its source file, and the links that
 * redraw it. What the window itself shows (view, values, selection) is left to the screenshot.
 */
export function describe(facts) {
    const lines = facts.kind === 'chart' ? [facts.description ?? fallback(facts.chart.title, facts.file)] : mapLines(facts);
    for (const l of facts.links ?? []) lines.push(`${l.layer ? `${l.layer}: r` : 'R'}edrawn from the selection in ${l.source.kind} "${l.source.id}" by link "${l.id}" (${l.command.join(' ')}).`);
    return lines.join('\n');
}

function mapLines(f) {
    const items = [...f.layers.map((l) => ({ ...l, file: l.source === 'inline' ? null : l.source })), ...(f.models ?? []).map((m) => ({ ...m, file: m.path }))];
    if (!items.length) return [`Map "${f.map}" with no data layers.`];
    if (items.length === 1) return [items[0].description ?? fallback(items[0].name, items[0].file)];
    return items.map((x) => `${x.name}: ${x.description ?? fallback(null, x.file)}`);
}

const fallback = (name, file) => `${name ? `${name}, ` : ''}${file ? `from ${file}` : 'inline data'}.`;

// ---- the HTML document ----

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A small Markdown subset, enough for Claude's descriptions: paragraphs, "- " lists, **bold**, `code`.
function textHtml(text) {
    const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
    return text
        .trim()
        .split(/\n\s*\n/)
        .map((block) => {
            const lines = block.split('\n');
            if (lines.every((l) => /^\s*[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`;
            return `<p>${lines.map(inline).join('<br>')}</p>`;
        })
        .join('');
}

// What an entry shows, as its heading says: "Chart <title>", "Map <id>" or "Note".
const windowName = (w) => (w ? `${w.kind === 'chart' ? 'Chart' : 'Map'} ${w.title ?? w.id}` : 'Note');

function entryHtml(e) {
    const time = new Date(e.time).toLocaleString('en-NZ', { dateStyle: 'medium', timeStyle: 'short' });
    const what = windowName(e.window);
    const by = e.author === 'claude' ? ' · added by Claude' : '';
    return `<section class="entry" id="n${e.id}">
<h2><a href="#n${e.id}">${e.id}</a> ${esc(what)} <span class="meta">${esc(time)}${by}</span></h2>
${e.note ? `<div class="note">${textHtml(e.note)}</div>` : ''}
${e.image ? `<figure><img src="${encodeURI(e.image)}" alt="${esc(what)}">${e.svg ? `<figcaption><a href="${encodeURI(e.svg)}">SVG</a></figcaption>` : ''}</figure>` : ''}
${e.description ? `<div class="description">${textHtml(e.description)}</div>` : ''}
</section>`;
}

export function renderHtml(title, entries) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="nzshm-mapchart-mcp">
<title>${esc(title)}</title>
<style>
:root { --bg: #fff; --fg: #1f2328; --muted: #59636e; --border: #d1d9e0; --note: #f6f8fa; }
@media (prefers-color-scheme: dark) { :root { --bg: #16181d; --fg: #e6e8eb; --muted: #9aa3ad; --border: #30363d; --note: #1f232a; } }
body { margin: 0 auto; max-width: 960px; padding: 24px 16px; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); }
h1 { font-size: 24px; margin: 0 0 4px; }
.sub { color: var(--muted); margin: 0 0 24px; }
.entry { border-top: 1px solid var(--border); padding: 16px 0; break-inside: avoid; }
.entry h2 { font-size: 16px; margin: 0 0 8px; }
.entry h2 a { color: var(--muted); text-decoration: none; margin-right: 4px; }
.meta { color: var(--muted); font-weight: normal; font-size: 13px; margin-left: 6px; }
.note { background: var(--note); border-left: 3px solid #3388ff; padding: 6px 12px; margin: 0 0 10px; }
.note p, .description p { margin: 4px 0; }
figure { margin: 0 0 10px; }
img { max-width: 100%; border: 1px solid var(--border); }
.description { color: var(--muted); font-size: 14px; }
code { font: 12px ui-monospace, Consolas, monospace; }
@media print { body { max-width: none; padding: 0; } .entry { page-break-inside: avoid; } }
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<p class="sub">${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}. Screenshots and <code>notes.json</code> are in this folder.</p>
${entries.map(entryHtml).join('\n')}
</body>
</html>
`;
}

// ---- the button in the windows ----

/**
 * Handles the Snapshot button of a window: returns fn(target, {action, ...}) for the window
 * "target" ({kind, id}). A snapshot is two steps: "snapshot" (screenshot and describe the
 * window), then "note" ({id, text}) when the user has added a note to it or skipped that. The
 * first "note" also opens the document, after the user's note box has closed, so the browser
 * does not take the focus from it.
 * @param {Notebook} notebook
 * @param {{capture: Function, openPath?: (file: string) => Promise<string>|void}} deps
 */
export function windowNotes(notebook, { capture, openPath }) {
    let opened = false;
    return async (target, { action, text, id }) => {
        switch (action) {
            case 'snapshot': {
                const entry = notebook.add({ author: 'user', ...(await capture(target)) });
                return { id: entry.id, description: entry.description, document: notebook.documentPath };
            }
            case 'note': {
                if (id == null) throw new Error('A note goes on a snapshot: give its id.');
                const note = String(text ?? '').trim();
                if (note) notebook.setNote(id, note);
                const document = notebook.documentPath;
                if (opened) return { id, document, opened: false };
                // Only marked opened once it worked, so a failed open is tried again next time.
                const error = await openPath?.(document);
                if (error) throw new Error(`Saved, but could not open ${document}: ${error}`);
                opened = true;
                return { id, document, opened: true };
            }
            default:
                throw new Error(`Unknown notes action "${action}".`);
        }
    };
}

// ---- the tool ----

/**
 * Registers notes_add.
 * @param {object} server
 * @param {Notebook} notebook
 * @param {{capture: (target: {kind?: 'map'|'chart', id?: string}) => Promise<{png: Buffer, window: object, facts: object}>}} deps
 *   capture screenshots a window (the last one used when no kind is given) and describes it.
 */
export function registerNotesTool(server, notebook, { capture }) {
    server.registerTool(
        'notes_add',
        {
            description:
                'Add a snapshot of map "map", chart "chart" or the current window to the notes, with an optional note. ' +
                'It is described with its data\'s descriptions unless "description" is given. Only when the user asks.',
            inputSchema: {
                map: z.string().optional().describe('Map id'),
                chart: z.string().optional().describe('Chart id'),
                text: z.string().optional().describe('Note (Markdown: paragraphs, "- " lists, **bold**)'),
                description: z.string().optional().describe('Replaces the automatic description'),
            },
        },
        async ({ map, chart, text, description }) => {
            if (map !== undefined && chart !== undefined) throw new Error('Give "map" or "chart", not both.');
            const shot = await capture(chart !== undefined ? { kind: 'chart', id: chart } : map !== undefined ? { kind: 'map', id: map } : {});
            const { facts: _, image, svg, ...entry } = notebook.add({ author: 'claude', ...shot, description, note: text });
            return json({ added: { ...entry, image: path.join(notebook.dir, image), ...(svg && { svg: path.join(notebook.dir, svg) }) }, document: notebook.documentPath });
        },
    );
}

// ---- exporting a window, for documents ----

const EXPORT_EXT = /\.(png|svg|md)$/i;

/**
 * The text of an export (Markdown): the window as headed in the notes document, the note, the
 * image (by its file name, so the .md works next to the .png) and the description.
 */
export function exportMarkdown({ window, note, description, image }) {
    const what = windowName(window);
    return [`## ${what}`, note, image && `![${what}](${encodeURI(image)})`, description]
        .filter(Boolean)
        .map((s) => s.trim())
        .join('\n\n')
        .concat('\n');
}

/**
 * Writes the files of an export: "files" maps an extension ("png", "svg", "md") to its content,
 * or a function of the stem's base name giving it. "target" is a folder (an existing one, or a
 * path ending in a separator), where the files are named "name", or a file stem (a .png, .svg
 * or .md extension is dropped). When any of the files exists, "-1", "-2", … is added to the
 * stem, so they all keep one stem and nothing is overwritten.
 * @returns {{[ext: string]: string}} the paths written
 */
export function writeExport(target, name, files) {
    if (!path.isAbsolute(target)) throw new Error(`"path" must be absolute: ${target}`);
    const isDir = /[\\/]$/.test(target) || (fs.existsSync(target) && fs.statSync(target).isDirectory());
    const stem = isDir ? path.join(target, name) : target.replace(EXPORT_EXT, '');
    fs.mkdirSync(path.dirname(stem), { recursive: true });
    const exts = Object.keys(files);
    for (let n = 0; n < 1000; n++) {
        const base = n ? `${stem}-${n}` : stem;
        const paths = Object.fromEntries(exts.map((x) => [x, `${base}.${x}`]));
        if (exts.some((x) => fs.existsSync(paths[x]))) continue;
        const written = [];
        try {
            for (const x of exts) {
                const content = typeof files[x] === 'function' ? files[x](path.basename(base)) : files[x];
                fs.writeFileSync(paths[x], content, { flag: 'wx' }); // fails rather than overwrite a file made meanwhile
                written.push(paths[x]);
            }
            return paths;
        } catch (e) {
            for (const f of written) fs.rmSync(f, { force: true });
            if (e.code !== 'EEXIST') throw e;
        }
    }
    throw new Error(`Too many files named like ${stem}.`);
}

/**
 * Registers export.
 * @param {object} server
 * @param {{capture: (target: {kind?: 'map'|'chart', id?: string}, opts: {hires: boolean}) => Promise<{png: Buffer, svg?: string, window: object, facts: object}>}} deps
 */
export function registerExportTool(server, { capture }) {
    server.registerTool(
        'export',
        {
            description:
                'Write map "map", chart "chart" or the current window to files for a document: a high-resolution PNG, an SVG (charts only) ' +
                'and Markdown with the text the notes would show (heading, note, image, description). "path" is a folder (end it with "/" unless it exists) or a file stem; ' +
                '"-1", "-2", … is added when a file exists. Returns the paths and the text.',
            inputSchema: {
                path: z.string().describe('Absolute path: a folder ending in "/", such as C:/docs/figs/, or a file stem such as C:/docs/figs/mfd'),
                map: z.string().optional().describe('Map id'),
                chart: z.string().optional().describe('Chart id'),
                text: z.string().optional().describe('Note (Markdown)'),
                description: z.string().optional().describe('Replaces the automatic description'),
            },
        },
        async ({ path: target, map, chart, text, description }) => {
            if (map !== undefined && chart !== undefined) throw new Error('Give "map" or "chart", not both.');
            const shot = await capture(chart !== undefined ? { kind: 'chart', id: chart } : map !== undefined ? { kind: 'map', id: map } : {}, { hires: true });
            const desc = description ?? describe(shot.facts);
            const md = (base) => exportMarkdown({ window: shot.window, note: text, description: desc, image: `${base}.png` });
            const paths = writeExport(target, `${shot.window.kind}-${slug(shot.window.id)}`, { png: shot.png, ...(shot.svg && { svg: shot.svg }), md });
            return json({ window: shot.window, files: paths, text: fs.readFileSync(paths.md, 'utf8') });
        },
    );
}
