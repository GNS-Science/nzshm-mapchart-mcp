// Reads LAS/LAZ point clouds (e.g. lidar) with loaders.gl, in Node. The laz-rs decoder handles
// LAS 1.4 (as LINZ and OpenTopography NZ lidar is); laz-perf, loaders.gl's default, stops at 1.3.
// Its browser bundle cannot find its wasm file, so clouds are decoded here and the window gets
// the points ready to draw.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** ASPRS classes dropped from clouds: 7 low noise, 18 high noise. */
export const NOISE_CLASSES = new Set([7, 18]);

let lazRs;
async function loader() {
    if (!lazRs) {
        lazRs = (async () => {
            const { LAZRsLoader, initLazRs } = await import('./laz-rs.js');
            await initLazRs({ module_or_path: fs.readFileSync(wasmPath()) });
            return LAZRsLoader;
        })();
    }
    return lazRs;
}

// The laz-rs wasm: next to this file in a build (scripts/build.mjs copies it there), else in
// the package, where its JS cannot find it by itself in Node.
function wasmPath() {
    const name = 'laz_rs_wasm_bg.wasm';
    const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), name);
    if (fs.existsSync(bundled)) return bundled;
    const dist = path.dirname(createRequire(import.meta.url).resolve('@loaders.gl/las'));
    return path.join(dist, 'libs/laz-rs-wasm', name);
}

/**
 * Decodes a LAS/LAZ file's bytes.
 * @returns {Promise<{count: number, center: number[], positions: Float32Array, colors: Uint8Array|null,
 *   classes: Uint8Array|null, bounds: number[][], dropped: number, filtered: number}>}
 *   Only points of classes "classes" (ASPRS numbers) are kept, if given. dropped counts noise points,
 *   filtered the points of other classes. positions are
 *   [x - center x, y - center y, z] per point (float32 keeps them to a millimetre or so);
 *   bounds are [[minX, minY, minZ], [maxX, maxY, maxZ]] in the file's coordinates; classes are the
 *   ASPRS classes (2 ground, 3-5 vegetation, 6 building, 9 water, ...), null if the file has none
 *   beyond 0 and 1 (never classified, unclassified).
 */
export async function readPointCloud(bytes, { skip = 1, classes: only = null } = {}) {
    if (!only?.length) only = null; // an empty list picks nothing out: keep every class
    const LAZRsLoader = await loader();
    // A large file read by fs has its own buffer; only a view into a shared one needs copying.
    const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
    const buffer = whole ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const mesh = await LAZRsLoader.parse(buffer, { las: { shape: 'mesh', fp64: true, skip, colorDepth: 'auto' }, worker: false });
    const p = mesh.attributes.POSITION.value;
    const cls = mesh.attributes.classification?.value;
    const color = mesh.attributes.COLOR_0;
    const n = p.length / 3;
    if (only && !cls) throw new Error('The point cloud has no point classes, so "classes" cannot pick from them.');
    const wanted = only && new Set(only);
    // Indices of the points kept.
    const all = new Uint32Array(n);
    let kept = 0;
    let noise = 0;
    for (let i = 0; i < n; i++) {
        if (cls && NOISE_CLASSES.has(cls[i])) noise++;
        else if (!wanted || wanted.has(cls[i])) all[kept++] = i;
    }
    const keep = all.subarray(0, kept);
    if (!keep.length) throw new Error(only ? `The point cloud has no points of classes ${only.join(', ')}.` : 'The point cloud has no points (other than noise).');

    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const i of keep) {
        for (let k = 0; k < 3; k++) {
            const v = p[i * 3 + k];
            if (v < lo[k]) lo[k] = v;
            if (v > hi[k]) hi[k] = v;
        }
    }
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    const positions = new Float32Array(keep.length * 3);
    keep.forEach((i, j) => {
        positions[j * 3] = p[i * 3] - center[0];
        positions[j * 3 + 1] = p[i * 3 + 1] - center[1];
        positions[j * 3 + 2] = p[i * 3 + 2];
    });

    // Many files carry an all-black (or all-one) colour attribute: use it only if it varies.
    let colors = null;
    if (color && keep.some((i) => color.value[i * color.size] !== color.value[0] || color.value[i * color.size + 1] !== color.value[1] || color.value[i * color.size + 2] !== color.value[2])) {
        colors = new Uint8Array(keep.length * 3);
        keep.forEach((i, j) => {
            for (let k = 0; k < 3; k++) colors[j * 3 + k] = color.value[i * color.size + k];
        });
    }
    let classes = null;
    if (cls && keep.some((i) => cls[i] > 1)) classes = Uint8Array.from(keep, (i) => cls[i]);
    return { count: keep.length, center, positions, colors, classes, bounds: [lo, hi], dropped: noise, filtered: n - noise - keep.length };
}
