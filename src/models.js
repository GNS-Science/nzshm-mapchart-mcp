// Point clouds (LAS/LAZ) for the 3D map windows. Pure Node, so it can be unit-tested. Points are
// decoded here (see pointcloud.js) and sent to the window as arrays.
import fs from 'node:fs/promises';
import path from 'node:path';
import { readPointCloud } from './pointcloud.js';

export const POINT_CLOUD_EXTS = ['.las', '.laz'];

/**
 * Reads a point cloud file and works out how to place and colour it.
 * @param {{id: string, name?: string, path: string, position?: number[], scale?: number|number[],
 *          rotation?: number[], color?: string}} args
 *   rotation is [pitch, yaw, roll] in degrees (deck.gl's order: yaw turns about the vertical
 *   axis, pitch about y, roll about x).
 * @param {object} [previous] the model this one replaces: its points are reused if the file and
 *   the point selection (skip, classes) are unchanged, so a restyle does not decode the file again.
 * @returns {Promise<object>} the model, with its points in "cloud"
 */
export async function loadModel({ id, name, path: file, position, scale, rotation, color, crs = 'local', skip = 1, pointSize = 2, colorBy, classes, bands }, previous) {
    const base = path.basename(file);
    if (!POINT_CLOUD_EXTS.includes(path.extname(file).toLowerCase())) throw new Error(`Unsupported file "${base}". Only point clouds (${POINT_CLOUD_EXTS.join(', ')}) can be shown.`);
    classes = classes?.length ? classes : null;
    let stat;
    try {
        stat = await fs.stat(file);
    } catch {
        throw new Error(`File not found: ${file}`);
    }
    const source = { path: file, mtimeMs: stat.mtimeMs, bytes: stat.size, skip, classes: String(classes) };
    let cloud;
    if (previous && Object.entries(source).every(([k, v]) => previous.source[k] === v)) {
        cloud = previous.cloud;
    } else {
        try {
            cloud = await readPointCloud(await fs.readFile(file), { skip, classes });
        } catch (e) {
            throw new Error(`Could not read point cloud "${base}": ${e.message}`, { cause: e });
        }
    }
    if (colorBy === 'class' && !cloud.classes) throw new Error(`"${base}" has no point classes; use colorBy "height".`);
    if (colorBy === 'rgb' && !cloud.colors) throw new Error(`"${base}" has no point colours; use colorBy "height" or "class".`);
    colorBy ??= cloud.colors ? 'rgb' : cloud.classes ? 'class' : 'height';
    return {
        kind: 'pointcloud',
        id,
        name: name ?? id,
        path: file,
        bytes: stat.size,
        source,
        cloud,
        position: position ?? [0, 0, 0],
        scale: typeof scale === 'number' ? [scale, scale, scale] : (scale ?? [1, 1, 1]),
        rotation: rotation ?? [0, 0, 0],
        color: color ?? null,
        crs,
        skip,
        pointSize,
        colorBy,
        classes,
        bands: bands ? { step: bands.step, count: bands.count ?? 10 } : null,
    };
}

/** Short description of a point cloud, without its points. */
export function summariseModel(m) {
    const round = (v) => Math.round(v * 100) / 100;
    return {
        id: m.id, name: m.name, path: m.path, bytes: m.bytes, position: m.position, scale: m.scale, rotation: m.rotation,
        crs: m.crs, skip: m.skip, pointSize: m.pointSize, colorBy: m.color ? 'color' : m.colorBy,
        ...(m.classes ? { classes: m.classes, otherClassesDropped: m.cloud.filtered } : {}), ...(m.bands ? { bands: m.bands } : {}),
        points: m.cloud.count, noiseDropped: m.cloud.dropped, bounds: m.cloud.bounds.map((c) => c.map(round)),
    };
}

/** The message the 3D window needs to draw a point cloud. */
export function modelToRenderer(m, fit) {
    const { count, center, bounds, positions, colors, classes } = m.cloud;
    return { id: m.id, name: m.name, cloud: { count, center, bounds, positions, colors, classes }, position: m.position, scale: m.scale, rotation: m.rotation, color: m.color, crs: m.crs, pointSize: m.pointSize, colorBy: m.colorBy, bands: m.bands, fit };
}
