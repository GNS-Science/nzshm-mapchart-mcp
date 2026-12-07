// Links: when the user changes the selection or drawn shapes in one window (the source),
// a command (usually a script Claude wrote) is run with the source's state as JSON on stdin.
// It prints JSON on stdout: the arguments for redrawing another window (the target).
// One process per change; changes are debounced, and only the latest one is run.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { z } from 'zod';
import { json } from './results.js';

export const LINK_INSTRUCTIONS = `Links: for a map layer or chart that should follow the selection or drawn shapes in another window ("plot the MFD of the ruptures in my selection"), make a link so it redraws by itself:
1. Write a script that reads the source state as JSON on stdin and prints one JSON object on stdout (log to stderr).
Map source: {source, view, layers, selectedCount, selected: [{layerId, index, properties, geometry}] (all), selectedStats, drawn: FeatureCollection, inDrawn: {layerId: {count, features: [{index, properties}], stats}} (features intersecting the drawn shapes; {} when none), lastClick}.
Chart source: {source, chart: {id, title, selectMode, rowCount, fields}, stats, selectedCount, selected: [source rows] (all), selectedStats}.
2. It prints the target's new arguments, merged over its current ones: for a map layer, map_show_layer's (geojson or path, name, description, style, tooltipFields, fit; fit defaults to false); for a chart, spec and/or path, title, description. Relative paths are relative to the script's working directory. {} leaves the target unchanged. Handle an empty selection (e.g. an empty FeatureCollection, or all data).
3. Test it from the shell with a sample state, then call link_create. Each run is a new process (60 s limit): cache slow loads (e.g. a solution zip) in a file next to the script.
4. Results of tools that change a linked window list the links under "links": check whether they need rewriting.`;

const DEBOUNCE_MS = 300;
const TIMEOUT_MS = 60_000;
const STDERR_TAIL = 2000;

const sourceSchema = z.object({ kind: z.enum(['map', 'chart']), id: z.string().describe('Map id (e.g. "main") or chart id') });
const targetSchema = z.object({
    kind: z.enum(['map', 'chart']),
    id: z.string().describe('Map id or chart id'),
    layer: z.string().optional().describe('Layer id, for a map target'),
});

/**
 * The links between windows.
 * @param {{state: (source: object) => Promise<object>, apply: (target: object, out: object) => Promise<any>,
 *          notify?: (target: object, linkId: string, message: string|null) => Promise<any>}} deps
 *   state gets a source window's state; apply redraws a target from a script's output; notify
 *   shows the user why a run failed in the target window (null clears it).
 */
export class Links {
    constructor({ state, apply, notify, debounceMs = DEBOUNCE_MS, timeoutMs = TIMEOUT_MS }) {
        Object.assign(this, { state, apply, notify, debounceMs, timeoutMs });
        this.links = new Map();
    }

    /** Runs the link once on the current state; registers it only if that works. */
    async create({ id, source, target, command, cwd }) {
        if (target.kind === 'map' && !target.layer) throw new Error('A map target needs a "layer" id.');
        if (!command.length) throw new Error('"command" is empty.');
        const link = { id, source, target, command, cwd: cwd ?? scriptDir(command), runs: 0, lastRun: null, durationMs: null, lastError: null };
        const result = await this.run(link, true);
        this.remove(id);
        this.links.set(id, link);
        return { link: describe(link), result };
    }

    remove(id) {
        const link = this.links.get(id);
        if (!link) return false;
        clearTimeout(link.timer);
        link.removed = true;
        this.links.delete(id);
        this.report(link, null);
        return true;
    }

    /** Removes the links that read or draw this window, and returns them ({link, source, target}). */
    removeWindow(kind, id) {
        const removed = [];
        for (const l of [...this.links.values()]) {
            if ((l.source.kind === kind && l.source.id === id) || (l.target.kind === kind && l.target.id === id)) {
                this.remove(l.id);
                removed.push({ link: l.id, source: l.source, target: l.target });
            }
        }
        return removed;
    }

    /**
     * The links a change to a window touches, for tool results: {links: {readBy, drawnBy, note}},
     * or {} when there are none. readBy: links whose source is the window (their script may no
     * longer fit it). drawnBy: links that redraw it, or only "layer" (an id or a list) of a map when given (their
     * next run replaces the change).
     */
    usage(kind, id, layer) {
        const readBy = [];
        const drawnBy = [];
        for (const l of this.links.values()) {
            if (l.source.kind === kind && l.source.id === id) readBy.push({ link: l.id, target: l.target });
            if (l.target.kind === kind && l.target.id === id && (layer === undefined || [].concat(layer).includes(l.target.layer))) drawnBy.push({ link: l.id, source: l.source });
        }
        if (!readBy.length && !drawnBy.length) return {};
        const note = [
            readBy.length && 'Links in readBy read this window: check their scripts still fit the change (layer ids, property or field names) and rewrite them with link_create if not.',
            drawnBy.length && 'Links in drawnBy redraw what you changed: their next run replaces it, so rewrite or remove them if the change should stay.',
        ].filter(Boolean);
        return { links: { ...(readBy.length && { readBy }), ...(drawnBy.length && { drawnBy }), note: note.join(' ') } };
    }

    list() {
        return [...this.links.values()].map(describe);
    }

    /** Ids of the links whose source is this window. */
    readers(kind, id) {
        return [...this.links.values()].filter((l) => l.source.kind === kind && l.source.id === id).map((l) => l.id);
    }

    /** The user changed a window: runs its links once the changes settle. */
    changed(kind, id) {
        for (const link of this.links.values()) {
            if (link.source.kind !== kind || link.source.id !== id) continue;
            clearTimeout(link.timer);
            link.timer = setTimeout(() => this.kick(link), this.debounceMs);
        }
    }

    // Runs the link, or once more after the run in progress, with the latest state.
    kick(link) {
        if (link.running) {
            link.dirty = true;
            return;
        }
        link.running = this.run(link)
            .then(
                () => this.report(link, null),
                (e) => {
                    console.error(`link ${link.id}: ${e.message}`);
                    if (!link.removed) return this.report(link, e.message);
                },
            )
            .finally(() => {
                link.running = null;
                if (link.dirty && !link.removed) {
                    link.dirty = false;
                    this.kick(link);
                }
            });
    }

    // Runs the command on the source's state and redraws the target. Skips the run when the
    // selection and drawn shapes are as last run (the rest, e.g. the layer list, may change
    // because of the link's own output).
    async run(link, force = false) {
        let started = null;
        try {
            const state = await this.state(link.source);
            const key = JSON.stringify([state.selected, state.drawn]);
            if (!force && key === link.lastKey) {
                return { skipped: true };
            }
            started = Date.now();
            const out = await runCommand(link.command, link.cwd, JSON.stringify(state), this.timeoutMs);
            if (link.removed) return { skipped: true };
            // A relative data file is where the script wrote it: in its working directory.
            if (typeof out.path === 'string' && !path.isAbsolute(out.path)) out.path = path.resolve(link.cwd ?? process.cwd(), out.path);
            const shown = Object.keys(out).length ? await this.apply(link.target, out) : { unchanged: true };
            Object.assign(link, { lastKey: key, lastError: null });
            return shown;
        } catch (e) {
            link.lastError = e.message;
            throw e;
        } finally {
            if (started) Object.assign(link, { runs: link.runs + 1, lastRun: new Date(started).toISOString(), durationMs: Date.now() - started });
        }
    }

    // Shows a failed run in the target window, or clears what an earlier failure showed there.
    async report(link, message) {
        if (!message && !link.reported) return;
        link.reported = !!message;
        try {
            await this.notify?.(link.target, link.id, message);
        } catch (e) {
            console.error(`link ${link.id}: could not show the error in the ${link.target.kind} window: ${e.message}`);
        }
    }
}

function describe({ id, source, target, command, cwd, runs, lastRun, durationMs, lastError }) {
    return { id, source, target, command, cwd, runs, lastRun, durationMs, lastError };
}

// The directory of the first argument that looks like a script file, else the server's.
function scriptDir(command) {
    const script = command.find((a) => /\.(py|js|mjs|cjs|r|jl|sh|ps1)$/i.test(a) && path.isAbsolute(a));
    return script ? path.dirname(script) : undefined;
}

const WINDOWS = process.platform === 'win32';

/**
 * Runs a command with "input" on stdin and parses its stdout as one JSON object.
 * Fails on a non-zero exit, a timeout or output that is not a JSON object, with the end of stderr.
 */
export function runCommand(command, cwd, input, timeoutMs = TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        // Elsewhere than Windows the command gets its own process group, so a timeout can stop
        // the processes it started too.
        const child = spawn(command[0], command.slice(1), { cwd, windowsHide: true, detached: !WINDOWS });
        const out = [];
        let err = '';
        let settled = false;
        const tail = () => (err.trim() ? `\nstderr:\n${err.trim()}` : '');
        const fail = (message) => {
            clearTimeout(timer);
            if (!settled) reject(new Error(message));
            settled = true;
        };
        // On a timeout, fail at once rather than wait for "close": on Linux and macOS, processes
        // the command started may hold its output open after it is killed.
        const timer = setTimeout(() => {
            fail(`The command took longer than ${timeoutMs / 1000} s and was stopped.${tail()}`);
            killTree(child);
            child.stdout.destroy();
            child.stderr.destroy();
        }, timeoutMs);
        child.stdout.on('data', (d) => out.push(d));
        child.stderr.on('data', (d) => (err = (err + d).slice(-STDERR_TAIL)));
        child.stdin.on('error', () => {}); // the script need not read its input
        child.on('error', (e) => fail(`Could not run ${command[0]}: ${e.message}`));
        child.on('close', (code) => {
            if (settled) return;
            if (code !== 0) return fail(`The command exited with code ${code}.${tail()}`);
            const text = Buffer.concat(out).toString('utf8').trim();
            let value;
            try {
                value = text ? JSON.parse(text) : undefined;
            } catch (e) {
                return fail(`The command's output is not JSON (${e.message}): ${text.slice(0, 200)}${tail()}`);
            }
            if (value === null) value = {};
            if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(`The command must print one JSON object, not ${text ? text.slice(0, 200) : 'nothing'}.${tail()}`);
            clearTimeout(timer);
            settled = true;
            resolve(value);
        });
        child.stdin.end(input);
    });
}

/** Stops a command and the processes it started. */
function killTree(child) {
    if (child.pid == null) return;
    try {
        if (WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
        else process.kill(-child.pid, 'SIGKILL');
    } catch {
        child.kill('SIGKILL'); // the group is gone already
    }
}

/** Registers link_create, link_list and link_remove. */
export function registerLinkTools(server, links) {
    server.registerTool(
        'link_create',
        {
            description:
                'Link two windows (formats in the server instructions): when the source\'s selection or drawn shapes change (by the user, map_select or chart_select), ' +
                'run "command" with the source state on stdin and redraw the target (a map layer or a chart) from the JSON it prints. ' +
                'Runs once now; if that fails, no link is made and the error (with stderr) is returned. Reusing an id replaces the link.',
            inputSchema: {
                id: z.string().describe('Link id'),
                source: sourceSchema,
                target: targetSchema,
                command: z.array(z.string()).describe('Program and arguments, e.g. ["python", "C:/work/link_mfd.py"]'),
                cwd: z.string().optional().describe("Working directory (default: the script's directory)"),
            },
        },
        async (args) => json(await links.create(args)),
    );

    server.registerTool('link_list', { description: 'The links: source, target, command, runs, last run and its duration, and the last error.', inputSchema: {} }, async () =>
        json({ links: links.list() }),
    );

    server.registerTool('link_remove', { description: 'Remove a link.', inputSchema: { id: z.string() } }, async ({ id }) => {
        if (!links.remove(id)) throw new Error(`No link "${id}". Links: ${links.list().map((l) => l.id).join(', ') || '(none)'}`);
        return json({ removed: id, links: links.list().map((l) => l.id) });
    });
}
