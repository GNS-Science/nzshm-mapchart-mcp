// Notices over the page from the main process (e.g. a link whose script failed): one per
// key, shown until replaced, cleared (text null) or dismissed by the user.
(function () {
    const box = document.createElement('div');
    box.id = 'notices';
    document.body.append(box);
    const shown = new Map(); // key -> element

    function remove(key) {
        shown.get(key)?.remove();
        shown.delete(key);
    }

    window.Notices = {
        set({ key, text }) {
            remove(key);
            if (!text) return {};
            const el = document.createElement('div');
            el.className = 'notice';
            el.setAttribute('role', 'alert');
            const close = document.createElement('button');
            close.textContent = '×';
            close.title = 'Dismiss';
            close.onclick = () => {
                if (shown.get(key) === el) remove(key);
            };
            const message = document.createElement('pre');
            message.textContent = text;
            el.append(close, message);
            box.append(el);
            shown.set(key, el);
            return {};
        },
    };
})();
