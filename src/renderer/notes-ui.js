// The Snapshot button of a map or chart window: saves a screenshot of the window to the
// notebook, then offers to add a note to it. The first snapshot also opens the notes document.
// The button sits outside the screenshot area (the map's side panel, the chart's top bar).
// The main process does the work (window.host.notes).
(function () {
    const mount = document.getElementById('panel') ?? document.querySelector('#charts .bar');
    if (!mount) return;

    const bar = document.createElement('div');
    bar.className = 'notes-bar';
    bar.innerHTML =
        '<button type="button" data-act="snapshot" title="Save a screenshot of this window to the notes, with how its data was made">Snapshot</button>';
    if (mount.id === 'panel') mount.prepend(bar);
    else mount.append(bar);

    const dialog = document.createElement('dialog');
    dialog.className = 'notes-dialog';
    dialog.innerHTML =
        '<form method="dialog"><h3></h3><p class="notes-desc"></p>' +
        '<textarea rows="5" placeholder="Your note (optional)"></textarea>' +
        '<div class="notes-actions"><button value="cancel" formnovalidate>Cancel</button><button value="save" class="primary">Save note</button></div></form>';
    document.body.append(dialog);
    const [heading, desc, textarea] = [dialog.querySelector('h3'), dialog.querySelector('.notes-desc'), dialog.querySelector('textarea')];
    // Ctrl+Enter saves.
    textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            dialog.close('save');
        }
    });

    // Electron prefixes errors from the main process with "Error invoking remote method …: Error:".
    const errorText = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

    async function run(message) {
        try {
            const r = await window.host.notes(message);
            window.Notices.set({ key: 'notes', text: null });
            return r;
        } catch (e) {
            window.Notices.set({ key: 'notes', text: `Snapshot failed: ${errorText(e)}` });
            return null;
        }
    }

    /** Asks for a note; resolves to its text, or null when cancelled. */
    function askNote(title, description) {
        heading.textContent = title;
        desc.textContent = description;
        textarea.value = '';
        dialog.returnValue = '';
        dialog.showModal();
        textarea.focus();
        return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'save' ? textarea.value.trim() : null), { once: true }));
    }

    const actions = {
        async snapshot() {
            const r = await run({ action: 'snapshot' });
            if (!r) return;
            const text = await askNote(`Snapshot ${r.id} saved. Add a note?`, r.description);
            // Also tells the main process the snapshot is done (it opens the notes the first time).
            await run({ action: 'note', id: r.id, text });
        },
    };

    let busy = false;
    bar.addEventListener('click', async (e) => {
        const act = e.target.closest('button')?.dataset.act;
        if (!act || busy) return;
        busy = true;
        for (const b of bar.querySelectorAll('button')) b.disabled = true;
        try {
            await actions[act]();
        } finally {
            busy = false;
            for (const b of bar.querySelectorAll('button')) b.disabled = false;
        }
    });
})();
