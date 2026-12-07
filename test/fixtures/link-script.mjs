// A link script for the tests. Reads the source state on stdin; the first argument says what to print.
let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
const n = input.selected.length;

switch (process.argv[2]) {
    case 'map': // one point per selected item, so tests can count them
        console.log(
            JSON.stringify({
                geojson: {
                    type: 'FeatureCollection',
                    features: Array.from({ length: n }, (_, i) => ({ type: 'Feature', properties: { i, source: input.source.kind }, geometry: { type: 'Point', coordinates: [174, -41] } })),
                },
            }),
        );
        break;
    case 'chart':
        console.log(JSON.stringify({ spec: { mark: 'bar', data: { values: input.selected } } }));
        break;
    case 'indrawn': // the features inside the drawn shapes, as chart rows
        console.log(JSON.stringify({ spec: { mark: 'bar', data: { values: [input.inDrawn] } } }));
        break;
    case 'style': // no data: keeps the layer's data
        console.log(JSON.stringify({ style: { color: '#ff0000' } }));
        break;
    case 'empty':
        console.log('{}');
        break;
    case 'typo':
        console.log(JSON.stringify({ geojsn: {} }));
        break;
    case 'fail':
        console.error('Traceback: something broke');
        process.exit(3);
        break;
    case 'sleep':
        await new Promise((r) => setTimeout(r, 30_000));
        break;
    case 'grandchild': {
        // Starts a process that holds this script's output open, then sleeps.
        const { spawn } = await import('node:child_process');
        spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' });
        await new Promise((r) => setTimeout(r, 30_000));
        break;
    }
    case 'relpath': {
        // Writes the layer to a file in the working directory and prints its relative path.
        const fs = await import('node:fs');
        fs.writeFileSync('out.geojson', JSON.stringify({ type: 'Point', coordinates: [174, -41] }));
        console.log(JSON.stringify({ path: 'out.geojson' }));
        break;
    }
    case 'fail-on-two': // fails when two or more items are selected
        if (n >= 2) {
            console.error('Traceback: too many');
            process.exit(1);
        }
        console.log(JSON.stringify({ geojson: { type: 'FeatureCollection', features: [] } }));
        break;
}
