// stdout carries the MCP protocol, so every console method writes to stderr instead.
// Imported first by main.js, before anything that might log.
// Swaps methods on the existing console rather than replacing the object, so console.error,
// console.Console and anything else holding a reference to console keep working.
const toStderr = new console.Console({ stdout: process.stderr, stderr: process.stderr });
for (const k of ['log', 'info', 'debug', 'dir', 'dirxml', 'table', 'trace', 'count', 'countReset', 'group', 'groupCollapsed', 'groupEnd', 'time', 'timeLog', 'timeEnd']) {
    console[k] = toStderr[k].bind(toStderr);
}
