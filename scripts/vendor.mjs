// Copies the prebuilt renderer libraries that the pages in src/renderer load into vendor/
// (gitignored), so a build ships those files instead of whole package trees.
// Runs on "yarn install" and "yarn start", and from scripts/build.mjs ("yarn dist"). Usage: node scripts/vendor.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Files in node_modules -> name in vendor/. The pages load vendor/<name>. */
export const VENDOR_FILES = {
    'leaflet/dist/leaflet.js': 'leaflet.js',
    'leaflet/dist/leaflet.css': 'leaflet.css',
    // leaflet.css loads these, and Leaflet finds its default marker icon through it.
    'leaflet/dist/images/layers.png': 'images/layers.png',
    'leaflet/dist/images/layers-2x.png': 'images/layers-2x.png',
    'leaflet/dist/images/marker-icon.png': 'images/marker-icon.png',
    'leaflet/dist/images/marker-icon-2x.png': 'images/marker-icon-2x.png',
    'leaflet/dist/images/marker-shadow.png': 'images/marker-shadow.png',
    '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.min.js': 'leaflet-geoman.min.js',
    '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css': 'leaflet-geoman.css',
    '@deck.gl/core/dist.min.js': 'deck.gl-core.min.js',
    '@deck.gl/layers/dist.min.js': 'deck.gl-layers.min.js',
    'vega/build/vega.min.js': 'vega.min.js',
    'vega-lite/build/vega-lite.min.js': 'vega-lite.min.js',
    'vega-embed/build/vega-embed.min.js': 'vega-embed.min.js',
};

/** The npm packages the vendored files come from (for the third-party notices). */
export const VENDOR_PACKAGES = ['leaflet', '@geoman-io/leaflet-geoman-free', '@deck.gl/core', '@deck.gl/layers', 'vega', 'vega-lite', 'vega-embed'];

export function vendor() {
    const out = path.join(root, 'vendor');
    for (const [from, to] of Object.entries(VENDOR_FILES)) {
        fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
        fs.copyFileSync(path.join(root, 'node_modules', from), path.join(out, to));
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) vendor();
