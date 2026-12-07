// Electron entry point. The main process is itself the MCP server, talking to Claude Code
// over stdio; each map and chart window is created on its first tool call.
import './console-to-stderr.js';
import { app, shell } from 'electron';
import net from 'node:net';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp.js';
import { AppWindow, prepareQuit, setTileUserAgent } from './window.js';

app.commandLine.appendSwitch('log-level', '3');
// The chart page allows 'unsafe-eval' (Vega compiles expressions); skip Electron's warning about it.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
// Keep painting while the window is covered by other windows (e.g. the terminal), so that
// screenshots show the current state. Windows otherwise stops painting covered windows.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

// The MCP server must keep running with no window open.
app.on('window-all-closed', () => {});

// Do not await this at the top level: in an ES-module entry point that deadlocks Electron.
app.whenReady().then(async () => {
    setTileUserAgent();
    app.on('before-quit', prepareQuit);
    // Map windows only hide when closed (they keep their layers); chart windows close for real.
    const mapView = (id, { view = '2d' } = {}) => {
        const title = (id === 'main' ? 'NZSHM map' : `NZSHM map: ${id}`) + ({ '3d-map': ' (3D)', '3d-plain': ' (3D plain)' }[view] ?? '');
        if (view === '2d') return new AppWindow({ label: `map ${id}`, title, page: 'index.html' });
        return new AppWindow({ label: `map ${id}`, title, page: 'map3d.html', query: { mode: view === '3d-plain' ? 'plain' : 'map' } });
    };
    const chartView = ({ id, title, onClosed, onFocus, onChange, onNotes }) =>
        new AppWindow({ label: `chart ${id}`, title, page: 'charts.html', width: 800, height: 600, onClosed, onFocus, onChange, onNotes });


    const server = createMcpServer({ mapView, chartView, openPath: (file) => shell.openPath(file) });

    // On Windows, Electron's process.stdin does not read piped input, so read fd 0 directly.
    const stdin = new net.Socket({ fd: 0, readable: true, writable: false });
    stdin.on('end', () => app.quit());
    stdin.on('error', () => app.quit());

    await server.connect(new StdioServerTransport(stdin, process.stdout));
    console.error('nzshm-mapchart MCP server ready');
});
