// Builds what electron-builder packages (see "build" in package.json):
//   vendor/                  the renderer libraries (scripts/vendor.mjs)
//   dist/main.js             the main process and its dependencies, bundled by esbuild
//   dist/laz_rs_wasm_bg.wasm the laz-rs decoder, read by src/pointcloud.js
//   dist/THIRD_PARTY_NOTICES.md  the licenses of everything bundled or vendored
// Usage: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { vendor, VENDOR_PACKAGES } from './vendor.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const require = createRequire(import.meta.url);

vendor();
fs.rmSync(dist, { recursive: true, force: true });

const result = await esbuild.build({
    entryPoints: [path.join(root, 'src/main.js')],
    outfile: path.join(dist, 'main.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron'],
    // CommonJS dependencies call require(); an ES module bundle has none of its own.
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    legalComments: 'none', // collected in THIRD_PARTY_NOTICES.md instead
    metafile: true,
    logLevel: 'warning',
});

const lasDist = path.dirname(require.resolve('@loaders.gl/las'));
fs.copyFileSync(path.join(lasDist, 'libs/laz-rs-wasm/laz_rs_wasm_bg.wasm'), path.join(dist, 'laz_rs_wasm_bg.wasm'));

// The packages whose code ships: those esbuild bundled, and the vendored ones.
const packages = new Map(); // name -> package dir
for (const input of Object.keys(result.metafile.inputs)) {
    const m = input.replaceAll('\\', '/').match(/^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//);
    if (m) packages.set(m[2], path.join(root, m[1], m[2]));
}
for (const name of VENDOR_PACKAGES) packages.set(name, path.join(root, 'node_modules', name));

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i;
const sections = [...packages].sort(([a], [b]) => a.localeCompare(b)).map(([name, dir]) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'see package';
    const files = fs.readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort();
    const texts = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim());
    if (!texts.length) console.warn(`No license file in ${name}; only its license name (${license}) is listed.`);
    return `## ${name} ${pkg.version} (${license})\n\n${texts.map((t) => '```\n' + t + '\n```').join('\n\n')}`;
});
const coastline = `## New Zealand coastline (assets/nz-coastline.js)

Derived from the New Zealand boundaries in OpenSHA (https://github.com/opensha/opensha), licensed under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).`;
fs.writeFileSync(path.join(dist, 'THIRD_PARTY_NOTICES.md'), `# Third-party notices

nzshm-mapchart includes the software and data below. The Electron runtime's own notices are in LICENSES.chromium.html and LICENSE.electron.txt.

${coastline}

${sections.join('\n\n')}
`);

const size = (f) => (fs.statSync(path.join(dist, f)).size / 1e6).toFixed(1);
console.log(`dist/main.js ${size('main.js')} MB, ${packages.size} third-party packages in THIRD_PARTY_NOTICES.md`);
