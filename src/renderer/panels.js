// HTML for the side panels, tooltips and legend, shared by the 2D (map.js) and 3D (map3d.js) pages.
(function () {
    const { gradient, CATEGORICAL } = window.Colormaps;

    function fmt(v) {
        if (typeof v !== 'number') return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
        if (v === 0 || !Number.isFinite(v)) return String(v);
        const a = Math.abs(v);
        return a < 1e-3 || a >= 1e5 ? v.toExponential(2) : Number(v.toPrecision(4)).toString();
    }

    function esc(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    }

    /** Table rows for [name, value] pairs. */
    function propRows(entries) {
        return entries.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(fmt(v))}</td></tr>`).join('');
    }

    function tooltipHtml(def, props) {
        const fields = def.tooltipFields || Object.keys(props).slice(0, 6);
        return `<b>${esc(def.name)}</b><table>${propRows(fields.map((f) => [f, props[f]]))}</table>`;
    }

    /**
     * The selection panel: the first 20 selected features with their properties, or the last
     * click (lastClickText, already formatted) when nothing is selected.
     * @param {{layerId: string, index: number}[]} selected
     * @param {Map<string, {def}>} layers
     */
    function selectionHtml(selected, layers, lastClickText) {
        if (selected.length === 0) return lastClickText ? `<p class="hint">Last click: ${esc(lastClickText)}</p>` : '';
        const parts = selected.slice(0, 20).map(({ layerId, index }) => {
            const l = layers.get(layerId);
            const props = l?.def.geojson.features[index]?.properties || {};
            const rows = propRows(Object.entries(props).slice(0, 40));
            return `<div class="feature"><h3>${esc(l?.def.name ?? layerId)} #${index}</h3><table>${rows}</table></div>`;
        });
        const more = selected.length > 20 ? `<p class="hint">and ${selected.length - 20} more</p>` : '';
        return `<p class="hint">${selected.length} selected</p>${parts.join('')}${more}`;
    }

    /** Fills a legend element with an entry per layer def coloured by a property; hidden when there are none. */
    function renderLegend(el, defs) {
        const entries = defs
            .filter((def) => def.style.colorBy)
            .map((def) => {
                const s = def.style;
                const title = esc(s.legendTitle || `${def.name}: ${s.colorBy}${s.scale === 'log' ? ' (log)' : ''}`);
                if (s.mode === 'categorical') {
                    const items = s.categories
                        .slice(0, 12)
                        .map((c, i) => `<div><span class="swatch" style="background:${CATEGORICAL[i % CATEGORICAL.length]}"></span>${esc(c)}</div>`)
                        .join('');
                    const more = s.categories.length > 12 ? `<div>+${s.categories.length - 12} more</div>` : '';
                    return `<div class="entry"><div class="title">${title}</div>${items}${more}</div>`;
                }
                return `<div class="entry"><div class="title">${title}</div><div class="bar" style="background:${gradient(s.colormap)}"></div>` +
                    `<div class="ticks"><span>${esc(fmt(s.min))}</span><span>${esc(fmt(s.max))}</span></div></div>`;
            });
        el.innerHTML = entries.join('');
        el.style.display = entries.length ? '' : 'none';
    }

    window.Panels = { fmt, esc, propRows, tooltipHtml, selectionHtml, renderLegend };
})();
