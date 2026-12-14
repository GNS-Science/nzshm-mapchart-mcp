// The export tool: writes a window to files for a document (a high-resolution PNG, an SVG for
// charts, and Markdown with the text the notes would show). Pure Node (no Electron).
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { describe, windowName, windowStem } from './notes.js';
import { json, windowArgs, windowTarget } from './shared.js';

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
 * Writes the files of an export: "files" maps an extension ("png", "svg") to its content, and
 * "md", if given, makes the Markdown from the base name the files get. "target" is a folder (an
 * existing one, or a path ending in a separator), where the files are named "name", or a file
 * stem (a .png, .svg or .md extension is dropped). When any of the files exists, "-1", "-2", …
 * is added to the stem, so they all keep one stem and nothing is overwritten.
 * @param {string} target
 * @param {string} name
 * @param {{[ext: string]: Buffer|string}} files
 * @param {(base: string) => string} [md]
 * @returns {{[ext: string]: string}} the paths written
 */
export function writeExport(target, name, files, md) {
    if (!path.isAbsolute(target)) throw new Error(`"path" must be absolute: ${target}`);
    const isDir = /[\\/]$/.test(target) || (fs.existsSync(target) && fs.statSync(target).isDirectory());
    const stem = isDir ? path.join(target, name) : target.replace(EXPORT_EXT, '');
    fs.mkdirSync(path.dirname(stem), { recursive: true });
    const exts = [...Object.keys(files), ...(md ? ['md'] : [])];
    for (let n = 0; n < 1000; n++) {
        const base = n ? `${stem}-${n}` : stem;
        const paths = Object.fromEntries(exts.map((x) => [x, `${base}.${x}`]));
        if (exts.some((x) => fs.existsSync(paths[x]))) continue;
        const written = [];
        try {
            for (const x of exts) {
                const content = x === 'md' && md ? md(path.basename(base)) : files[x];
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
                ...windowArgs,
                text: z.string().optional().describe('Note (Markdown)'),
                description: z.string().optional().describe('Replaces the automatic description'),
            },
        },
        async ({ path: target, map, chart, text, description }) => {
            const shot = await capture(windowTarget({ map, chart }), { hires: true });
            const desc = description ?? describe(shot.facts);
            let md;
            const files = writeExport(target, windowStem(shot.window), { png: shot.png, ...(shot.svg && { svg: shot.svg }) }, (base) =>
                (md = exportMarkdown({ window: shot.window, note: text, description: desc, image: `${base}.png` })),
            );
            return json({ window: shot.window, files, text: md });
        },
    );
}
