// The only bridge between a page (map or charts) and the main process: receive requests, send replies.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
    /** Registers the handler for requests from the main process. */
    onRequest(handler) {
        ipcRenderer.on('view:request', async (_event, { id, method, params }) => {
            try {
                const result = await handler(method, params);
                ipcRenderer.send('view:reply', { id, result });
            } catch (e) {
                ipcRenderer.send('view:reply', { id, error: e?.message ?? String(e) });
            }
        });
    },
    /** Tells the main process the user changed the selection or drawn shapes. */
    changed() {
        ipcRenderer.send('view:changed');
    },
    /** Asks the main process for a notes action ("snapshot" or "note"); resolves to its reply. */
    notes(msg) {
        return ipcRenderer.invoke('view:notes', msg);
    },
    /** Tells the main process the page is ready for requests. */
    ready() {
        ipcRenderer.send('view:ready');
    },
});
