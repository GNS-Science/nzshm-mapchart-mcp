// MCP tool definitions. Talks to the map windows (and the chart windows, see charts.js)
// through "view" objects, so tests can fake them:
//   view.ensure()          -> Promise<{ fresh: boolean }>  shows the window, creating it if needed
//   view.isOpen()          -> boolean                      whether the window exists (shown or hidden)
//   view.request(m, p)     -> Promise<any>                 calls the renderer
//   view.screenshot(o)     -> Promise<Buffer>              PNG of the map area (o.full: at the display's full resolution)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import bbox from '@turf/bbox';
import { z } from 'zod';
import { CHART_INSTRUCTIONS, registerChartTools } from './charts.js';
import { areaGeometries, COLORMAPS, LayerStore, numericStats, pickFields, SCALES } from './layers.js';
import { LINK_INSTRUCTIONS, Links, registerLinkTools } from './links.js';
import { loadModel, modelToRenderer, summariseModel } from './models.js';
import { describeArg, Notebook, notesInstructions, registerExportTool, registerNotesTool, windowNotes } from './notes.js';
import { image, json } from './results.js';
import { combine, modeSchema, whereSchema } from './select.js';

const INSTRUCTIONS = `Map and chart windows on the user's machine. Use them when the user asks to map, plot or show data.
Maps (Leaflet, NZ coastline): every map tool takes a "map" id; a new id opens a new window. Without one, tools use the active map (last drawn on or brought forward; "main" at first), and results say which ("map").
get_state lists the windows (active, hidden, links) and the notes folder; map_get_state and chart_get_state describe one window.
The user can click features (shift-click adds) and, in 2D, draw polygons, rectangles and markers. When they say "selected", "this area", "here" or "what I drew", call map_get_state first. map_select selects features for them (e.g. "highlight the Alpine fault", or those within a drawn area).
Pass data over ~1 MB as a file "path", not inline.
Take a screenshot only when asked or to check how something looks (~1,000 tokens each).
To put a map or chart in a document you write (e.g. a summary of the session), export it: a high-resolution PNG, an SVG for charts, and its description as Markdown.
3D: a new map with view "3d-map" or "3d-plain" opens a 3D window (deck.gl, orbit camera); all map tools work there.
- "3d-map": lon/lat with z in metres up (style.zScale scales z, e.g. -1000 for depth in km), on OpenStreetMap tiles and the coastline.
- "3d-plain": x, y, z in any one unit, no map. map_set_view's center is then [y, x], bounds [[ymin, xmin], [ymax, xmax]], and zoom log2 of pixels per unit.
Polygons extrude by style.extrudeBy. map_show_model adds LAS/LAZ point clouds (crs "nztm" for NZTM lidar, e.g. LINZ, OpenTopography).`;

const MAIN = 'main';
// Where a "local" point cloud goes in a 3d-map view when no position is given: [lon, lat, metres up].
const NZ_CENTRE = [172.5, -41, 0];
const mapArg = z.string().optional().describe('Map id (default: the active map)');

const styleSchema = z
    .object({
        color: z.string().optional().describe('Colour without colorBy, e.g. "#3388ff"'),
        weight: z.number().optional().describe('Line width, pixels'),
        opacity: z.number().optional().describe('Line opacity, 0-1'),
        fillOpacity: z.number().optional().describe('Fill opacity, 0-1'),
        radius: z.number().optional().describe('Point radius, pixels'),
        colorBy: z.string().optional().describe('Property to colour by: numbers use the colormap, text gets categories'),
        colormap: z.enum(COLORMAPS).optional().describe('Default viridis; rdbu is diverging'),
        scale: z.enum(SCALES).optional().describe('Colour scale (default linear)'),
        min: z.number().optional().describe('Colour scale minimum (default: data minimum)'),
        max: z.number().optional().describe('Colour scale maximum (default: data maximum)'),
        legendTitle: z.string().optional(),
        zScale: z.number().optional().describe('3D: multiplies z and extrusion heights (default 1); on a 3d-map the result is metres up'),
        extrudeBy: z.string().optional().describe('3D: numeric property to extrude polygons by (height = value × zScale)'),
    })
    .optional();

const layerArgs = {
    name: z.string().optional().describe('Shown in the layer list and legend'),
    description: describeArg,
    geojson: z
        .union([z.string(), z.record(z.string(), z.unknown())])
        .optional()
        .describe('GeoJSON object or text: FeatureCollection, Feature or geometry'),
    path: z.string().optional().describe('Absolute path to a GeoJSON file'),
    style: styleSchema,
    tooltipFields: z.array(z.string()).optional().describe('Properties shown on hover (default: the first 6)'),
    fit: z.boolean().optional().describe('Zoom to the layer (default true)'),
};

// What a link's command may print, for each kind of target. Unknown keys are mistakes.
const linkOutput = {
    map: z.object(layerArgs).strict(),
    chart: z
        .object({
            title: z.string().optional(),
            description: describeArg,
            spec: z.record(z.string(), z.unknown()).optional(),
            path: z.string().optional(),
        })
        .strict(),
};

const bounds = z
    .tuple([z.tuple([z.number(), z.number()]), z.tuple([z.number(), z.number()])])
    .describe('[[south, west], [north, east]] in degrees');

/**
 * Creates the MCP server with the map and chart tools.
 * @param {{mapView: (id: string) => object, chartView: (opts: object) => object,
 *          openPath?: (file: string) => Promise<string>, notesOptions?: object, linkOptions?: object}} deps
 *   mapView makes the window of map "id"; chartView makes a chart's window (see charts.js).
 *   openPath opens a file in its default app (the notes document) and resolves to an error
 *   message, or "" on success. notesOptions ({dir}) sets the notebook folder. linkOptions
 *   ({debounceMs, timeoutMs}) is for tests.
 * @returns {McpServer}
 */
export function createMcpServer({ mapView, chartView, openPath, notesOptions = {}, linkOptions = {} }) {
    // The notebook: snapshots from the windows' Snapshot buttons and notes_add. Its folder is
    // fixed for the server's life, so the instructions can name it.
    const notebook = new Notebook(notesOptions);
    const server = new McpServer(
        { name: 'nzshm-mapchart', version: '0.1.0' },
        { instructions: `${INSTRUCTIONS}\n\n${CHART_INSTRUCTIONS}\n\n${LINK_INSTRUCTIONS}\n\n${notesInstructions(notebook.dir)}` },
    );
    const links = new Links({
        ...linkOptions,
        state: async ({ kind, id }) => ({ source: { kind, id }, ...(kind === 'map' ? withInDrawn(id, await mapState(id, { geometry: true })) : await chartLinks.state(id)) }),
        apply: async (target, printed) => {
            const parsed = linkOutput[target.kind].safeParse(printed);
            if (!parsed.success) throw new Error(`The command printed invalid ${target.kind} arguments: ${z.prettifyError(parsed.error)}`);
            const out = parsed.data;
            if (target.kind === 'chart') return chartLinks.update(target.id, out);
            // The new output over the layer's current inputs, and its data if none is given.
            const old = maps.get(target.id)?.store.findLayer(target.layer);
            const hasData = out.geojson != null || out.path != null;
            if (!old && !hasData) throw new Error(`No layer "${target.layer}" yet: the script must print "geojson" or "path" to create it.`);
            return showLayer(target.id, { id: target.layer, ...old?.input, ...(!hasData && { geojson: old.geojson }), ...out, fit: out.fit ?? false });
        },
        // A notice over the target window, one per link; text null removes it.
        notify: async (target, linkId, message) => {
            const notice = { key: `link:${linkId}`, text: message && `Link "${linkId}" failed: ${message}` };
            if (target.kind === 'chart') return chartLinks.notice(target.id, notice);
            const m = maps.get(target.id);
            // Clearing needs no window; the window is not reopened for it.
            if (m && (message || m.view.isOpen())) await m.request('notice', notice);
        },
    });
    const chartLinks = registerChartTools(server, chartView, {
        onChange: (id) => links.changed('chart', id),
        onActive: (id) => (lastWindow = { kind: 'chart', id }),
        onRemoved: (id) => {
            if (lastWindow.kind === 'chart' && lastWindow.id === id) lastWindow = { kind: 'map', id: activeMap };
            return links.removeWindow('chart', id);
        },
        usage: (id) => links.usage('chart', id),
        readers: (id) => links.readers('chart', id),
        onNotes: (id, msg) => notesFromWindow({ kind: 'chart', id }, msg),
    });
    registerLinkTools(server, links);
    registerNotesTool(server, notebook, { capture });
    registerExportTool(server, { capture });
    const notesFromWindow = windowNotes(notebook, { capture, openPath });

    // Each map window has its own layers. map_show_layer opens new ones. A window is only
    // created when a tool first uses it.
    function newMap(id, kind = '2d') {
        const view = mapView(id, { view: kind });
        view.onChange = () => links.changed('map', id);
        view.onFocus = () => activateMap(id); // the user brought it forward
        view.onNotes = (msg) => notesFromWindow({ kind: 'map', id }, msg);
        return new MapWindow(view, kind);
    }
    const maps = new Map([[MAIN, newMap(MAIN)]]);
    // The map that tools without a "map" id use: the one last drawn on with map_show_layer, or
    // brought forward by the user. Link redraws leave it as it is.
    let activeMap = MAIN;
    // The window last drawn on or brought forward ({kind: "map" or "chart", id}): what screenshot shows by default.
    let lastWindow = { kind: 'map', id: MAIN };
    function activateMap(id) {
        activeMap = id;
        lastWindow = { kind: 'map', id };
    }
    const idOf = (map) => map ?? activeMap;
    // kind ("2d", "3d-map" or "3d-plain") is the view a new map gets; an existing map must already have it.
    function getMap(map, create = false, kind) {
        const id = idOf(map);
        if (create && !maps.has(id)) maps.set(id, newMap(id, kind));
        const m = maps.get(id);
        if (!m) throw new Error(`No map "${id}". Maps: ${[...maps.keys()].join(', ')}.`);
        if (kind && m.kind !== kind) throw new Error(`Map "${id}" has view "${m.kind}". Use a new map id for a "${kind}" view.`);
        return m;
    }

    // Runs fn on map "id", creating it (with view "kind") if needed. A map created here is
    // dropped again when fn fails and leaves it empty, so a failed call leaves no map behind.
    async function onMap(id, kind, fn) {
        const isNew = !maps.has(id);
        const m = getMap(id, true, kind);
        try {
            return await fn(m);
        } catch (e) {
            if (isNew && maps.get(id) === m && !m.store.ids().length) {
                maps.delete(id);
                m.view.close();
            }
            throw e;
        }
    }

    server.registerTool(
        'map_show_layer',
        {
            description:
                'Add a GeoJSON layer ("geojson" or "path") to a map, or replace the layer or point cloud with this id. A new "map" id opens a new window. ' +
                'Result "links" lists links that read this map or redraw this layer: check whether they need rewriting.',
            inputSchema: {
                map: mapArg,
                view: z
                    .enum(['2d', '3d-map', '3d-plain'])
                    .optional()
                    .describe('View of a new map (default "2d"); asking an existing map for another view is an error'),
                id: z.string().describe('Layer id'),
                ...layerArgs,
            },
        },
        async ({ map, view, ...args }) => {
            const id = idOf(map);
            const shown = await onMap(id, view, () => showLayer(id, args));
            activateMap(id);
            return json({ map: id, id: shown.id, shown, ...links.usage('map', id, shown.id) });
        },
    );

    // Adds or replaces a layer (or the point cloud with its id) and draws it; on failure the map
    // keeps what it had.
    async function showLayer(map, args) {
        const m = getMap(map, true);
        const previous = m.store.find(args.id);
        const layer = m.store.set(args);
        const fit = args.fit ?? true;
        await m.send(layer, fit, () => m.store.restore(args.id, previous));
        return m.store.summary(layer.id);
    }

    server.registerTool(
        'map_remove_layer',
        {
            description:
                'Remove layers and point clouds from a map: "id" (one or a list) or "all": true (the coastline stays). Result "links" as for map_show_layer.',
            inputSchema: {
                map: mapArg,
                id: z.union([z.string(), z.array(z.string())]).optional().describe('Layer or point cloud id, or a list'),
                all: z.boolean().optional().describe('Remove all instead'),
            },
        },
        async ({ map, id, all }) => {
            if (!all === (id === undefined)) throw new Error('Give either "id" or "all": true.');
            const m = getMap(map);
            const mapId = idOf(map);
            if (all) {
                m.store.clear();
                const sent = await m.sendRemoval('clear', {});
                return json({ map: mapId, cleared: true, ...sent, ...links.usage('map', mapId) });
            }
            const ids = [...new Set([].concat(id))];
            for (const x of ids) m.store.get(x); // unknown ids fail before anything is removed
            for (const x of ids) m.store.remove(x);
            const { warning } = await m.sendRemoval('removeLayers', { ids });
            return json({
                map: mapId,
                removed: id,
                layers: m.store.layerIds(),
                ...(m.store.models().length && { models: m.store.models().map((x) => x.id) }),
                ...(warning && { warning }),
                ...links.usage('map', mapId, ids),
            });
        },
    );

    server.registerTool(
        'map_show_model',
        {
            description:
                'Show a LAS/LAZ point cloud (e.g. lidar) in a 3D map, or replace the point cloud or layer with this id. A new "map" id opens a 3D window. ' +
                'Mesh files (glTF, OBJ, PLY, STL) are not supported.',
            inputSchema: {
                map: mapArg,
                view: z.enum(['3d-plain', '3d-map']).optional().describe('View of a new map (default "3d-plain")'),
                id: z.string().describe('Point cloud id'),
                name: z.string().optional().describe('Shown in the layer list and tooltip'),
                description: describeArg,
                path: z.string().describe('Absolute path to a .las or .laz file'),
                position: z
                    .tuple([z.number(), z.number(), z.number()])
                    .optional()
                    .describe('Where the centre of a "local" cloud goes: [x, y, z] in a 3d-plain view (default [0, 0, 0]), [lon, lat, metres up] in a 3d-map view (default [172.5, -41, 0], the middle of New Zealand); z is added to the points\u2019 own z'),
                scale: z
                    .union([z.number(), z.tuple([z.number(), z.number(), z.number()])])
                    .optional()
                    .describe('"local" clouds: file units to scene units (metres in 3d-map), one number or [x, y, z] (default 1)'),
                rotation: z
                    .tuple([z.number(), z.number(), z.number()])
                    .optional()
                    .describe('"local" clouds: [pitch, yaw, roll] in degrees; yaw turns about the vertical (default [0, 0, 0])'),
                color: z.string().optional().describe('One colour for all points (overrides colorBy)'),
                colorBy: z
                    .enum(['class', 'height', 'rgb'])
                    .optional()
                    .describe(
                        '"class" colours by lidar class (ground by elevation in a rainbow, low/medium/high vegetation in light/mid/dark green, buildings and bridges red, water blue, the rest grey); ' +
                            '"height" by elevation; "rgb" by the file’s own colours. Default: rgb if the file has colours, else class if it is classified, else height',
                    ),
                crs: z
                    .enum(['local', 'nztm'])
                    .optional()
                    .describe('"nztm": points are NZTM2000 (EPSG:2193) metres, placed on the map (position, scale, rotation unused); "local" (default): centred on "position"'),
                skip: z.number().int().min(1).optional().describe('Keep every Nth point (default 1), e.g. 10 for tiles of millions of points. Noise (classes 7, 18) is always dropped'),
                pointSize: z.number().positive().optional().describe('Pixels (default 2)'),
                classes: z
                    .array(z.number().int().min(0).max(255))
                    .min(1)
                    .optional()
                    .describe('Keep only these ASPRS classes, e.g. [2] for bare ground (2 ground, 3-5 vegetation, 6 building, 9 water, 17 bridge deck)'),
                bands: z
                    .object({
                        step: z.number().positive().describe('Band thickness, z units'),
                        count: z.number().int().min(2).optional().describe('Colours before the rainbow repeats (default 10)'),
                    })
                    .optional()
                    .describe('Colour elevation (colorBy "height", and ground for "class") in contour-like bands of a repeating rainbow'),
                fit: z.boolean().optional().describe('Zoom to the cloud once drawn (default true)'),
            },
        },
        async ({ map, view, fit = true, description, ...args }) => {
            const id = idOf(map);
            const model = await onMap(id, maps.has(id) ? view : (view ?? '3d-plain'), async (m) => {
                if (m.kind === '2d') throw new Error(`Map "${id}" is a 2D map. Models need a 3D map: use a new map id.`);
                const position = args.position ?? (m.kind === '3d-map' ? NZ_CENTRE : undefined);
                const previous = m.store.find(args.id);
                const model = m.store.put({ ...(await loadModel({ ...args, position }, previous?.kind === 'pointcloud' ? previous : undefined)), description: description ?? null });
                await m.send(model, fit, () => m.store.restore(args.id, previous));
                return model;
            });
            activateMap(id);
            return json({ map: id, id: model.id, shown: summariseModel(model) });
        },
    );

    server.registerTool(
        'map_set_view',
        {
            description: 'Move a map to "center" (and "zoom"), "bounds", or a layer or point cloud ("layerId"). On a 3D map, pitch and bearing turn the camera, alone or with these.',
            inputSchema: {
                map: mapArg,
                center: z.tuple([z.number(), z.number()]).optional().describe('[lat, lon]'),
                zoom: z.number().optional().describe('Default: the current zoom'),
                bounds: bounds.optional(),
                layerId: z.string().optional(),
                pitch: z.number().min(0).max(180).optional().describe('3D: 0 looks straight down, 90 level, 180 straight up from below'),
                bearing: z.number().optional().describe('3D: compass direction the camera faces, degrees'),
            },
        },
        async ({ map, ...args }) => {
            const m = getMap(map);
            if (args.layerId) m.store.get(args.layerId);
            const turn = args.pitch != null || args.bearing != null;
            if (turn && m.kind === '2d') throw new Error('pitch and bearing are for 3D maps only.');
            if (!args.center && !args.bounds && !args.layerId && !turn) throw new Error('Give center, bounds or layerId (or pitch/bearing on a 3D map).');
            return json({ map: idOf(map), view: await m.request('setView', args) });
        },
    );

    server.registerTool(
        'map_get_state',
        {
            description:
                'One map: its view, layers, selected features with their properties, stats per layer over all selected (count, sum, min, max, mean of numeric properties), ' +
                'the shapes the user drew, and the last click. Layers and drawn shapes are summarised unless "details".',
            inputSchema: {
                map: mapArg,
                fields: z.array(z.string()).optional().describe('Only return and summarise these properties'),
                limit: z.number().int().nonnegative().optional().describe('Max selected features returned (default 20)'),
                details: z.boolean().optional().describe('Full layer summaries (property names, style) and the drawn GeoJSON'),
            },
        },
        async ({ map, fields, limit = 20, details = false }) => {
            const state = await mapState(map, { fields, limit });
            if (!details) {
                state.layers = state.layers.map(({ id, name, featureCount }) => ({ id, name, featureCount }));
                state.drawn = summariseDrawn(state.drawn);
            }
            const m = getMap(map);
            const models = m.store.models().map((x) => (details ? summariseModel(x) : { id: x.id, name: x.name }));
            return json({ map: idOf(map), ...(m.kind !== '2d' && { mapView: m.kind }), ...state, ...(models.length && { models }) });
        },
    );

    server.registerTool(
        'get_state',
        {
            description:
                'All windows. "maps": id, title, view, layer ids, "active" (the map tools\' default) and "hidden" (closed, minimised or not opened yet). ' +
                '"charts": id, title, "active" (the chart tools\' default) and "hidden" (minimised). Each lists its links: "to" windows it redraws, "from" those that redraw it. ' +
                'Also "current" (the window last drawn on or brought forward: the default for screenshot and notes_add) and "notes" (the notebook folder and document).',
            inputSchema: {},
        },
        async () => {
            const all = links.list();
            const linksOf = (kind, id) => [
                ...all.filter((l) => l.source.kind === kind && l.source.id === id).map((l) => ({ link: l.id, to: l.target })),
                ...all.filter((l) => l.target.kind === kind && l.target.id === id).map((l) => ({ link: l.id, from: l.source })),
            ];
            const mapList = [...maps].map(([id, m]) => ({
                id,
                title: m.view.title ?? id,
                view: m.kind,
                active: id === activeMap,
                hidden: !m.view.isOpen() || m.view.isVisible?.() === false,
                layers: m.store.ids(),
                links: linksOf('map', id),
            }));
            const chartList = chartLinks.list().map(({ id, title, hidden, active }) => ({ id, title, active, hidden, links: linksOf('chart', id) }));
            return json({ maps: mapList, charts: chartList, current: lastWindow, notes: { dir: notebook.dir, document: notebook.documentPath } });
        },
    );

    // A map's view, layers, selected features (the first "limit", with geometry if asked) with
    // stats per layer over all of them, drawn shapes and last click.
    async function mapState(map, { fields, limit = Infinity, geometry = false } = {}) {
        const m = getMap(map);
        const state = await m.request('getState', {});
        // The window may briefly hold a selection on a layer that was just removed.
        const known = state.selected.filter((s) => m.store.findLayer(s.layerId));
        const byLayer = new Map();
        for (const s of known) {
            if (!byLayer.has(s.layerId)) byLayer.set(s.layerId, []);
            byLayer.get(s.layerId).push(m.store.featureProperties(s.layerId, s.index));
        }
        const selectedStats = Object.fromEntries([...byLayer].map(([id, rows]) => [id, numericStats(rows, fields)]));
        const selected = known.slice(0, limit).map((s) => ({
            ...s,
            properties: pickFields(m.store.featureProperties(s.layerId, s.index), fields),
            ...(geometry && { geometry: m.store.featureGeometry(s.layerId, s.index) }),
        }));
        return { view: state.view, layers: m.store.summaries(), selectedCount: known.length, selected, selectedStats, drawn: state.drawn, lastClick: state.lastClick };
    }

    // For link scripts: the features of each layer inside the drawn shapes, as map_select's
    // "within" finds them (layerId -> {count, features: [{index, properties}], stats}); {} when nothing is drawn.
    function withInDrawn(map, state) {
        const m = getMap(map);
        const inDrawn = {};
        if (areaGeometries(state.drawn).length) {
            for (const id of m.store.layerIds()) {
                const { returned: _, ...hits } = m.store.query(id, state.drawn, { limit: Infinity });
                inDrawn[id] = hits;
            }
        }
        return { ...state, inDrawn };
    }

    server.registerTool(
        'map_select',
        {
            description:
                'Select features on a map as if the user had clicked them: features of one layer by "indices", "where" and/or "within" (all given must match), or "clear": true. ' +
                'Links that read the map run ("linksRun"). Returns the match count and the selection as map_get_state does.',
            inputSchema: {
                map: mapArg,
                layerId: z.string().optional().describe('Layer to pick from (needed unless "clear")'),
                indices: z.array(z.number().int()).optional().describe('Feature indices in the layer'),
                where: whereSchema.optional(),
                within: z
                    .union([z.enum(['drawn', 'view']), z.record(z.string(), z.unknown())])
                    .optional()
                    .describe('"drawn" (the user\'s shapes), "view" (the visible area), or a GeoJSON geometry, Feature or FeatureCollection'),
                mode: modeSchema,
                clear: z.boolean().optional().describe('Clear the selection instead'),
                fields: z.array(z.string()).optional().describe('Only return and summarise these properties'),
                limit: z.number().int().nonnegative().optional().describe('Max selected features returned (default 20)'),
            },
        },
        async ({ map, layerId, indices, where, within, mode, clear, fields, limit = 20 }) => {
            const m = getMap(map);
            const picks = indices || where || within;
            if (clear && (layerId || picks)) throw new Error('"clear" takes no layerId, indices, where or within.');
            let matched = 0;
            let next = [];
            if (!clear) {
                if (!layerId) throw new Error('Give "layerId", or "clear": true.');
                if (!picks) throw new Error('Give "indices", "where" or "within" to pick features.');
                const state = await m.request('getState', {});
                const area = within === 'drawn' ? state.drawn : within === 'view' ? state.view.bounds : within;
                const hits = m.store.match(layerId, { indices, where, area });
                matched = hits.length;
                const current = state.selected.filter((s) => m.store.findLayer(s.layerId)).map(({ layerId: l, index }) => ({ layerId: l, index }));
                next = combine(current, hits.map((index) => ({ layerId, index })), mode, (s) => `${s.layerId}\u0000${s.index}`);
            }
            await m.request('setSelection', { selected: next });
            const id = idOf(map);
            links.changed('map', id);
            const { selectedCount, selected, selectedStats } = await mapState(map, { fields, limit });
            const linksRun = links.readers('map', id);
            return json({ map: id, matched, selectedCount, selected, selectedStats, ...(linksRun.length && { linksRun }) });
        },
    );

    server.registerTool(
        'screenshot',
        {
            description:
                'PNG of map "map" (the map area, without the side panel) or chart "chart" (with its status bar of selection sums); ' +
                'by default the window last drawn on or brought forward. The result says which.',
            inputSchema: {
                map: z.string().optional().describe('Map id'),
                chart: z.string().optional().describe('Chart id'),
            },
        },
        async ({ map, chart }) => {
            if (map !== undefined && chart !== undefined) throw new Error('Give "map" or "chart", not both.');
            const [kind, id] = chart !== undefined ? ['chart', chart] : map !== undefined ? ['map', map] : [lastWindow.kind, lastWindow.id];
            if (kind === 'chart') {
                const shot = await chartLinks.screenshot(id);
                return image(shot.png, { chart: shot.id });
            }
            const m = getMap(id);
            await m.ready();
            return image(await m.view.screenshot(), { map: id });
        },
    );

    // A screenshot of a window (the one last drawn on or brought forward when no kind is
    // given) and the facts about what it shows, for the notebook and export. hires: for
    // documents, a chart alone at twice its size and a map at the display's full resolution.
    async function capture({ kind, id } = {}, { hires = false } = {}) {
        if (!kind) ({ kind, id } = lastWindow);
        if (kind === 'chart') {
            const shot = hires ? await chartLinks.png(id) : await chartLinks.screenshot(id);
            const svg = await chartLinks.svg(shot.id);
            const { chart, selectedCount, selectedStats } = await chartLinks.state(shot.id);
            const facts = { kind, chart, ...chartLinks.about(shot.id), links: drawnBy('chart', shot.id), selectedCount, selectedStats };
            return { png: shot.png, svg, window: { kind, id: shot.id, title: chart.title }, facts };
        }
        const mapId = idOf(id);
        const m = getMap(mapId);
        await m.ready();
        const png = await m.view.screenshot(hires ? { full: true } : undefined);
        return { png, window: { kind: 'map', id: mapId, ...(m.kind !== '2d' && { view: m.kind }) }, facts: await mapFacts(mapId) };
    }

    // The links that redraw a window: {id, source, layer?, command}.
    const drawnBy = (kind, id) =>
        links
            .list()
            .filter((l) => l.target.kind === kind && l.target.id === id)
            .map((l) => ({ id: l.id, source: l.source, ...(l.target.layer && { layer: l.target.layer }), command: l.command }));

    // What map "id" shows and how its data was made, for a snapshot: the layers and point
    // clouds with their descriptions and sources, the links that redraw them, the view, the
    // selection (count and stats) and the drawn shapes.
    async function mapFacts(id) {
        const m = getMap(id);
        const state = await mapState(id, { limit: 0 });
        return {
            kind: 'map',
            map: id,
            ...(m.kind !== '2d' && { view3d: m.kind }),
            layers: m.store.layers().map((l) => ({ id: l.id, name: l.name, description: l.description, source: l.source, featureCount: l.geojson.features.length })),
            models: m.store.models().map((x) => ({ id: x.id, name: x.name, description: x.description, path: x.path, points: x.cloud.count })),
            links: drawnBy('map', id),
            view: state.view,
            selectedCount: state.selectedCount,
            selectedStats: state.selectedStats,
            drawn: summariseDrawn(state.drawn),
        };
    }

    return server;
}

/** The request that draws a layer or point cloud in a map window: [method, params]. */
function rendererMessage(item, fit) {
    return item.kind === 'pointcloud' ? ['setModel', modelToRenderer(item, fit)] : ['setLayer', toRenderer(item, fit)];
}

/** One map window and its layers. */
class MapWindow {
    constructor(view, kind = '2d') {
        this.view = view;
        this.kind = kind; // "2d" (Leaflet), "3d-map" or "3d-plain" (deck.gl)
        this.store = new LayerStore(); // GeoJSON layers, and point clouds on 3D maps
        // The store is the source of truth. The window is "stale" when it may not match it:
        // it is new, or a change sent to it failed. A stale window is redrawn before the next
        // request. Marks are counted so a failure during a redraw is not lost when it ends.
        this.staleMark = 0;
        this.syncedMark = 0;
        this.syncing = null; // the redraw in progress; parallel calls share it
    }

    markStale() {
        this.staleMark++;
    }

    // Sends a layer or model just put in the store, or only zooms to it (if fit) when a redraw
    // already sent it. On failure, restore() puts the store back as it was, and the window is
    // redrawn from it on the next call.
    async send(item, fit, restore) {
        try {
            if (!(await this.ready()).includes(item)) await this.view.request(...rendererMessage(item, fit));
            else if (fit) await this.view.request('setView', { layerId: item.id });
        } catch (e) {
            restore();
            this.markStale();
            throw e;
        }
    }

    // Shows the window, redrawing it first if it is stale.
    // Returns the layers that were sent (empty when no redraw was needed).
    async ready() {
        // Marked before waiting, so calls made while the window loads also wait for the redraw.
        if (!this.view.isOpen()) this.markStale();
        const { fresh } = await this.view.ensure();
        if (this.staleMark === this.syncedMark) return [];
        this.syncing ??= this.redraw(fresh).finally(() => (this.syncing = null));
        return this.syncing;
    }

    // Sends every stored layer, one at a time so each gets the full request timeout.
    // A window that is not new may hold anything, so it is cleared first.
    async redraw(fresh) {
        const mark = this.staleMark;
        const items = this.store.all();
        if (!fresh) await this.view.request('clear', {});
        for (const item of items) await this.view.request(...rendererMessage(item, false));
        this.syncedMark = mark;
        return items;
    }

    // Calls the renderer, opening the window first.
    async request(method, params) {
        await this.ready();
        return this.view.request(method, params);
    }

    // Sends a removal to the window. A closed window needs nothing (it is drawn from the
    // store when it opens). If it fails, the window is redrawn on the next call; the store
    // change stands, so the result carries a warning instead of an error.
    async sendRemoval(method, params) {
        if (!this.view.isOpen()) return {};
        try {
            await this.request(method, params);
            return {};
        } catch (e) {
            this.markStale();
            return { warning: `The map window did not update (${e.message}); it is redrawn on the next call.` };
        }
    }
}

/** Drawn shapes as {count, types, bbox: [west, south, east, north]}, without coordinates. */
function summariseDrawn(drawn) {
    const features = drawn?.features ?? [];
    if (!features.length) return { count: 0 };
    return { count: features.length, types: [...new Set(features.map((f) => f.geometry?.type))], bbox: bbox(drawn) };
}

/** The message the renderer needs to draw a layer. */
function toRenderer(layer, fit) {
    return {
        id: layer.id,
        name: layer.name,
        geojson: layer.geojson,
        style: layer.style,
        tooltipFields: layer.tooltipFields,
        fit,
    };
}
