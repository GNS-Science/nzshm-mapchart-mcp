// Layer store: loads and validates GeoJSON, resolves styles, and answers spatial queries.
// Pure Node (no Electron), so it can be unit-tested.
import fs from 'node:fs';
import bbox from '@turf/bbox';
import booleanIntersects from '@turf/boolean-intersects';
import { whereTest } from './select.js';

export const COLORMAPS = ['viridis', 'magma', 'plasma', 'inferno', 'rdbu', 'turbo'];
export const SCALES = ['linear', 'log'];

const DEFAULT_STYLE = {
    color: '#3388ff',
    weight: 2,
    opacity: 1,
    fillOpacity: 0.4,
    radius: 5,
    colormap: 'viridis',
    scale: 'linear',
};

/**
 * Normalises GeoJSON input (object, JSON text, or file path) into a FeatureCollection.
 * @param {{geojson?: object|string, path?: string}} input
 * @returns {{type: 'FeatureCollection', features: object[]}}
 */
export function loadGeoJson({ geojson, path }) {
    if ((geojson == null) === (path == null)) {
        throw new Error('Give exactly one of "geojson" or "path".');
    }
    let data = geojson;
    if (path != null) {
        if (!fs.existsSync(path)) throw new Error(`File not found: ${path}`);
        data = fs.readFileSync(path, 'utf8');
    }
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            throw new Error(`Not valid JSON: ${e.message}`);
        }
    }
    if (!data || typeof data !== 'object') throw new Error('GeoJSON must be an object.');
    switch (data.type) {
        case 'FeatureCollection':
            if (!Array.isArray(data.features)) throw new Error('FeatureCollection has no features array.');
            break;
        case 'Feature':
            data = { type: 'FeatureCollection', features: [data] };
            break;
        case 'Point':
        case 'MultiPoint':
        case 'LineString':
        case 'MultiLineString':
        case 'Polygon':
        case 'MultiPolygon':
        case 'GeometryCollection':
            data = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: data }] };
            break;
        default:
            throw new Error(`Unsupported GeoJSON type: ${data.type}`);
    }
    const features = data.features.map((f, i) => {
        if (!f || f.type !== 'Feature') throw new Error(`Item ${i} is not a Feature.`);
        return { type: 'Feature', properties: f.properties ?? {}, geometry: f.geometry ?? null, ...(f.id != null ? { id: f.id } : {}) };
    });
    return { type: 'FeatureCollection', features };
}

/**
 * Fills in style defaults. With colorBy, works out whether the property is numeric or
 * categorical and, for numeric values, the min and max (positive values only for log scale).
 * @param {object} fc FeatureCollection
 * @param {object} [style]
 * @returns {object} resolved style
 */
export function resolveStyle(fc, style = {}) {
    const s = { ...DEFAULT_STYLE, ...style };
    if (!COLORMAPS.includes(s.colormap)) throw new Error(`Unknown colormap "${s.colormap}". Use one of ${COLORMAPS.join(', ')}.`);
    if (!SCALES.includes(s.scale)) throw new Error(`scale must be one of ${SCALES.join(', ')}.`);
    if (!s.colorBy) return s;

    const values = fc.features.map((f) => f.properties?.[s.colorBy]).filter((v) => v != null && v !== '');
    if (values.length === 0) throw new Error(`No feature has a value for property "${s.colorBy}".`);
    const numeric = values.every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!numeric) {
        s.mode = 'categorical';
        s.categories = [...new Set(values.map(String))].sort();
        return s;
    }
    s.mode = 'numeric';
    const usable = s.scale === 'log' ? values.filter((v) => v > 0) : values;
    if (usable.length === 0) throw new Error(`Property "${s.colorBy}" has no positive values for a log scale.`);
    const [lo, hi] = minMax(usable);
    s.min ??= lo;
    s.max ??= hi;
    if (s.scale === 'log' && (s.min <= 0 || s.max <= 0)) throw new Error('min and max must be positive for a log scale.');
    if (s.min > s.max) throw new Error(`min (${s.min}) is above max (${s.max}). Give both, with min below max.`);
    return s;
}

/**
 * Converts an area given as GeoJSON (geometry, Feature or FeatureCollection) into a list of
 * geometries. Bounds are [[south, west], [north, east]].
 */
export function areaGeometries(area) {
    if (!area) return [];
    if (Array.isArray(area)) {
        const [[s, w], [n, e]] = area;
        return [{ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }];
    }
    if (area.type === 'FeatureCollection') return area.features.map((f) => f.geometry).filter(Boolean);
    if (area.type === 'Feature') return area.geometry ? [area.geometry] : [];
    return [area];
}

/**
 * Holds what a map shows, keyed by id, in display order: GeoJSON layers (kind "geojson") and
 * point clouds (kind "pointcloud", see models.js). They share one set of ids: adding either
 * replaces whatever has its id.
 */
export class LayerStore {
    constructor() {
        this.items = new Map();
    }

    /**
     * Adds or replaces a GeoJSON layer.
     * @returns {object} the stored layer
     */
    set({ id, name, description, geojson, path, style, tooltipFields }) {
        const fc = loadGeoJson({ geojson, path });
        return this.put({
            kind: 'geojson',
            id,
            name: name ?? id,
            geojson: fc,
            style: resolveStyle(fc, style),
            tooltipFields: tooltipFields ?? null,
            source: path ?? 'inline',
            description: description ?? null, // how the data was made, for the notes
            // As given, so a link can redraw the layer with new data (style.min/max worked out again).
            input: { name, description, style, tooltipFields },
        });
    }

    /** Adds a layer or point cloud (with its "kind"), replacing whatever has its id, and moves it to the top. */
    put(item) {
        this.items.delete(item.id);
        this.items.set(item.id, item);
        return item;
    }

    /** The layer or point cloud with this id, or undefined. */
    find(id) {
        return this.items.get(id);
    }

    /** The GeoJSON layer with this id, or undefined. */
    findLayer(id) {
        const item = this.items.get(id);
        return item?.kind === 'geojson' ? item : undefined;
    }

    /** Undoes a set() or put(): puts back what had the id, or removes the id if nothing did. */
    restore(id, previous) {
        this.items.delete(id);
        if (previous) this.items.set(id, previous);
    }

    /** The layer or point cloud with this id; throws if there is none. */
    get(id) {
        const item = this.items.get(id);
        if (!item) throw new Error(`No layer "${id}". Layers: ${this.ids().join(', ') || '(none)'}`);
        return item;
    }

    /** The GeoJSON layer with this id; throws if there is none, or it is a point cloud. */
    layer(id) {
        const item = this.get(id);
        if (item.kind !== 'geojson') throw new Error(`"${id}" is a point cloud, not a GeoJSON layer.`);
        return item;
    }

    remove(id) {
        this.get(id);
        this.items.delete(id);
    }

    clear() {
        this.items.clear();
    }

    /** Every layer and point cloud, in display order. */
    all() {
        return [...this.items.values()];
    }

    ids() {
        return [...this.items.keys()];
    }

    /** The GeoJSON layers. */
    layers() {
        return this.all().filter((x) => x.kind === 'geojson');
    }

    layerIds() {
        return this.layers().map((l) => l.id);
    }

    /** The point clouds. */
    models() {
        return this.all().filter((x) => x.kind === 'pointcloud');
    }

    /** Short description of each GeoJSON layer, without the GeoJSON. */
    summaries() {
        return this.layers().map(summarise);
    }

    /** Short description of one GeoJSON layer. */
    summary(id) {
        return summarise(this.layer(id));
    }

    /** Properties of a feature, by layer id and index. */
    featureProperties(id, index) {
        return this.layer(id).geojson.features[index]?.properties ?? null;
    }

    /** Geometry of a feature, by layer id and index. */
    featureGeometry(id, index) {
        return this.layer(id).geojson.features[index]?.geometry ?? null;
    }

    /**
     * Finds the features in a layer that intersect an area.
     * @param {string} id layer id
     * @param {object|Array} area GeoJSON or bounds [[s, w], [n, e]]
     * @param {{fields?: string[], limit?: number}} [opts]
     * @returns {{count: number, returned: number, features: object[], stats: object}}
     */
    query(id, area, { fields, limit = 50 } = {}) {
        const matches = this.intersecting(id, area);
        return {
            count: matches.length,
            returned: Math.min(limit, matches.length),
            features: matches.slice(0, limit).map(({ index, f }) => ({ index, properties: pickFields(f.properties, fields) })),
            stats: numericStats(matches.map((m) => m.f.properties), fields),
        };
    }

    /** The features of a layer that intersect an area, as [{index, f}] in layer order. */
    intersecting(id, area) {
        const layer = this.layer(id);
        const geoms = areaGeometries(area);
        if (geoms.length === 0) throw new Error('The area is empty: nothing drawn or given.');
        const areas = geoms.map((g) => ({ g, box: bbox(g) }));
        // Feature bounding boxes are worked out on the first query and kept, so most
        // features are ruled out without a full intersection test.
        layer.bboxes ??= layer.geojson.features.map((f) => (f.geometry ? bbox(f.geometry) : null));
        const matches = [];
        layer.geojson.features.forEach((f, index) => {
            const fb = layer.bboxes[index];
            if (fb && areas.some(({ g, box }) => boxesOverlap(fb, box) && booleanIntersects(f.geometry, g))) matches.push({ index, f });
        });
        return matches;
    }

    /**
     * Indices of the features of a layer that pass every test given: one of "indices", "where"
     * (property tests, see whereTest) and inside "area" (as for query). In layer order.
     */
    match(id, { indices, where, area } = {}) {
        const features = this.layer(id).geojson.features;
        const n = features.length;
        let keep = null;
        if (indices) {
            for (const i of indices) if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`Feature index ${i} is out of range: layer "${id}" has ${n} features.`);
            keep = new Set(indices);
        }
        if (area) {
            const inside = new Set(this.intersecting(id, area).map((m) => m.index));
            keep = keep ? new Set([...keep].filter((i) => inside.has(i))) : inside;
        }
        const test = where ? whereTest(where) : () => true;
        const out = [];
        for (let i = 0; i < n; i++) if ((!keep || keep.has(i)) && test(features[i].properties)) out.push(i);
        return out;
    }
}

function summarise(l) {
    return {
        id: l.id,
        name: l.name,
        source: l.source,
        ...(l.description && { description: l.description }),
        featureCount: l.geojson.features.length,
        propertyNames: fieldNames(l.geojson.features.slice(0, 100).map((f) => f.properties)),
        style: summariseStyle(l.style),
    };
}

/** Whether two [west, south, east, north] boxes overlap. */
function boxesOverlap(a, b) {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

/** Every key used by the rows (objects; nulls are skipped). */
export function fieldNames(rows) {
    const names = new Set();
    for (const r of rows) for (const k of Object.keys(r ?? {})) names.add(k);
    return [...names];
}

/** The row with only "fields" (all of it when not given). */
export function pickFields(row, fields) {
    return fields ? Object.fromEntries(fields.map((k) => [k, row?.[k]])) : row;
}

/** The style settings in use: the plain colour, or the colormap when colouring by a property. */
function summariseStyle(s) {
    const paint = { weight: s.weight, opacity: s.opacity, fillOpacity: s.fillOpacity, radius: s.radius, zScale: s.zScale, extrudeBy: s.extrudeBy };
    const out = s.colorBy
        ? { colorBy: s.colorBy, colormap: s.colormap, scale: s.scale, mode: s.mode, min: s.min, max: s.max, ...paint }
        : { color: s.color, ...paint };
    if (s.mode === 'categorical') out.categories = s.categories.slice(0, 20);
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/** Count, min, max, mean and sum of each numeric property over all rows. */
export function numericStats(rows, fields) {
    // A Map, so property names like __proto__ are ordinary keys.
    const stats = new Map();
    for (const r of rows) {
        for (const k of fields ?? Object.keys(r ?? {})) {
            const v = r?.[k];
            if (typeof v !== 'number' || !Number.isFinite(v)) continue;
            let s = stats.get(k);
            if (!s) stats.set(k, (s = { count: 0, min: Infinity, max: -Infinity, mean: 0, sum: 0 }));
            s.count++;
            s.sum += v;
            if (v < s.min) s.min = v;
            if (v > s.max) s.max = v;
        }
    }
    for (const s of stats.values()) s.mean = s.sum / s.count;
    return Object.fromEntries(stats);
}

/** Min and max of a numeric array, without spreading it onto the stack. */
function minMax(vals) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of vals) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
    }
    return [lo, hi];
}
