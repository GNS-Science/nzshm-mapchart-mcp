// An app window (a map or one chart): created on first use, and called through a
// request/reply channel over Electron IPC. Map windows only hide when the user closes them;
// chart windows close for real and report it.
import { app, BrowserWindow, screen, session } from 'electron';
import path from 'node:path';

// The pages and the preload script stay files in src/, also when the main process is bundled
// into dist/main.js; the app path is the repo root (or app.asar in a build).
const here = path.join(app.getAppPath(), 'src');
const TIMEOUT_MS = 10_000;
const LOAD_TIMEOUT_MS = 30_000;
let quitting = false;
let opened = 0; // windows created so far, to offset each new one from the last

/** Lets every window close for real when the app quits. */
export function prepareQuit() {
    quitting = true;
}

/** Owns one BrowserWindow and implements the "view" interface used by mcp.js and charts.js. */
export class AppWindow {
    /**
     * @param {{label: string, title: string, page: string, query?: object, width?: number, height?: number,
     *          onClosed?: () => void, onFocus?: () => void, onChange?: () => void, onNotes?: (msg: object) => Promise<object>}} opts
     *   page is a file in src/renderer, loaded with the query parameters in query. A window with onClosed closes for real when the user
     *   closes it, and then calls onClosed; one without only hides. onChange is called when the
     *   user changes the selection or drawn shapes; it can also be set later. onNotes handles
     *   the page's notes buttons (snapshot, note) and returns the reply for the page.
     */
    constructor({ label, title, page, query, width = 1100, height = 800, onClosed, onFocus, onChange, onNotes }) {
        Object.assign(this, { label, title, page, query, width, height, onClosed, onFocus, onChange, onNotes });
        this.win = null;
        this.loaded = null; // Promise resolved when the renderer says it is ready
        this.pending = new Map();
        this.nextId = 1;
    }

    /** Shows the window, creating it if needed. fresh is true when it was (re)created. */
    async ensure() {
        let fresh = false;
        if (!this.isOpen()) {
            this.create();
            fresh = true;
        }
        const win = this.win;
        try {
            await this.loaded;
        } catch (e) {
            // Start again with a new window on the next call.
            if (!win.isDestroyed()) win.destroy();
            throw e;
        }
        if (!win.isVisible()) win.showInactive();
        return { fresh };
    }

    /** Whether the window exists (shown or hidden). */
    isOpen() {
        return !!this.win && !this.win.isDestroyed();
    }

    /** Whether the window is on screen: open, not hidden (a closed map) and not minimised. */
    isVisible() {
        return this.isOpen() && this.win.isVisible() && !this.win.isMinimized();
    }

    /** Changes the window title. */
    setTitle(title) {
        this.title = title;
        if (this.isOpen()) this.win.setTitle(title);
    }

    /** Closes the window (without calling onClosed). */
    close() {
        if (this.isOpen()) this.win.destroy();
        this.failPending(`The ${this.label} window was closed.`);
    }

    create() {
        const area = screen.getPrimaryDisplay().workArea;
        const offset = 30 * (opened++ % 10);
        const win = new BrowserWindow({
            x: area.x + 40 + offset,
            y: area.y + 40 + offset,
            width: Math.min(this.width, area.width - 80),
            height: Math.min(this.height, area.height - 80),
            title: this.title,
            show: false,
            webPreferences: {
                preload: path.join(here, 'preload.cjs'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                // Keep drawing and running timers while the window is behind the terminal.
                backgroundThrottling: false,
            },
        });
        win.removeMenu();
        // The title is the window's, not the page's.
        win.on('page-title-updated', (e) => e.preventDefault());
        win.on('focus', () => this.onFocus?.());
        // destroy() (crash, close()) skips this event, so onClosed means the user closed it.
        win.on('close', (e) => {
            if (quitting) return;
            if (this.onClosed) {
                this.failPending(`The ${this.label} window was closed.`);
                this.onClosed();
            } else {
                e.preventDefault();
                win.hide();
            }
        });
        // IPC from this window's page only, so windows never see each other's messages.
        const contents = win.webContents;
        contents.ipc.on('view:reply', (_e, { id, result, error }) => {
            const p = this.pending.get(id);
            if (!p) return;
            this.pending.delete(id);
            clearTimeout(p.timer);
            // fromPage: the page answered with an error, so it is still in a known state
            // (unlike a timeout or crash).
            if (error) p.reject(Object.assign(new Error(error), { fromPage: true }));
            else p.resolve(result);
        });
        contents.ipc.on('view:changed', () => this.onChange?.());
        contents.ipc.handle('view:notes', (_e, msg) => {
            if (!this.onNotes) throw new Error('This window has no notes.');
            return this.onNotes(msg);
        });
        // Resolved by the page's 'view:ready'; rejected if it crashes, fails to load or takes too long.
        let failLoad;
        this.loaded = new Promise((resolve, reject) => {
            const timer = setTimeout(() => failLoad(`The ${this.label} window did not load within ${LOAD_TIMEOUT_MS / 1000} s.`), LOAD_TIMEOUT_MS);
            failLoad = (message) => {
                clearTimeout(timer);
                reject(new Error(message));
            };
            contents.ipc.once('view:ready', () => {
                clearTimeout(timer);
                resolve();
            });
        });
        this.loaded.catch(() => {}); // the caller of ensure() sees the error
        contents.on('did-fail-load', (_e, _code, description, _url, isMainFrame) => {
            if (isMainFrame) failLoad(`The ${this.label} page failed to load: ${description}`);
        });
        contents.on('render-process-gone', () => {
            failLoad(`The ${this.label} window crashed while loading.`);
            win.destroy();
            this.failPending(`The ${this.label} window crashed; it will reopen on the next call.`);
        });
        // Links open nowhere: the window only shows its own page.
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        // Renderer console output goes to stderr (Claude Code's MCP log), never stdout.
        contents.on('console-message', (e) => console.error(`[${this.label}] ${e.message}`));
        win.loadFile(path.join(here, 'renderer', this.page), this.query ? { query: this.query } : undefined);
        this.win = win;
    }

    /** Calls a renderer method and waits for its reply. */
    request(method, params) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`The ${this.label} window did not answer "${method}" within ${TIMEOUT_MS / 1000} s.`));
            }, TIMEOUT_MS);
            this.pending.set(id, { resolve, reject, timer });
            this.win.webContents.send('view:request', { id, method, params });
        });
    }

    /**
     * PNG of the area the page's "flush" reports (e.g. the map without its side panel). full:
     * at the display's resolution, rather than shrunk to the page's size.
     */
    async screenshot({ full = false } = {}) {
        if (!this.win.isVisible()) this.win.showInactive();
        // Let the page paint pending changes (Leaflet redraws on animation frames) first.
        this.win.webContents.invalidate();
        const rect = await this.request('flush', {});
        const image = await this.win.webContents.capturePage(rect?.width > 0 && rect?.height > 0 ? rect : undefined);
        // On scaled displays (e.g. 150%) the capture has more pixels than the page; shrink it to
        // the page's size, since an image costs tokens by its pixel count.
        const width = rect?.width > 0 ? rect.width : this.win.getContentBounds().width;
        return !full && image.getSize().width > width ? image.resize({ width, quality: 'good' }).toPNG() : image.toPNG();
    }

    failPending(message) {
        for (const p of this.pending.values()) {
            clearTimeout(p.timer);
            p.reject(new Error(message));
        }
        this.pending.clear();
    }
}

// OpenStreetMap's tile policy asks for an identifying User-Agent. Tiles load only when
// the user turns the OpenStreetMap layer on.
export function setTileUserAgent() {
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://tile.openstreetmap.org/*'] }, (details, callback) => {
        details.requestHeaders['User-Agent'] = 'nzshm-mapchart-mcp/0.1 (local research prototype)';
        callback({ requestHeaders: details.requestHeaders });
    });
}
