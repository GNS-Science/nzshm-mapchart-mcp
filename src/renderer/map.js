// The map page: draws layers it is sent, tracks the selection and drawn shapes,
// and answers the main process's requests through window.host.
(function () {
    const NZ_BOUNDS = [[-48, 166], [-34, 179]];
    const HIGHLIGHT = '#ff2d95';
    const { colorFor } = window.Colormaps;
    const { esc, tooltipHtml, selectionHtml, renderLegend: renderLegendInto } = window.Panels;

    // maxZoom matches the OpenStreetMap tiles; without it the coastline-only map has no limit.
    const map = L.map('map', { zoomSnap: 0.25, maxZoom: 19 });
    map.fitBounds(NZ_BOUNDS);
    // Data layers draw on a canvas (fast for thousands of sections); drawn shapes stay SVG.
    const canvas = L.canvas({ padding: 0.5, tolerance: 4 });

    // ---- base layers ----
    const coastline = L.geoJSON(window.NZ_COASTLINE, {
        style: { color: '#6b7280', weight: 1 },
        interactive: false,
        renderer: canvas,
        pmIgnore: true,
    }).addTo(map);
    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors',
    });
    const layerControl = L.control
        .layers(null, { 'NZ coastline (offline)': coastline, 'OpenStreetMap tiles (online)': osm }, { collapsed: false })
        .addTo(map);

    // ---- drawing tools ----
    const drawn = L.featureGroup().addTo(map);
    map.pm.addControls({
        position: 'topleft',
        drawCircle: false,
        drawCircleMarker: false,
        drawPolyline: false,
        drawText: false,
        cutPolygon: false,
        rotateMode: false,
        dragMode: false,
    });
    map.pm.setGlobalOptions({ layerGroup: drawn });
    // Only the user's changes are reported (not the server's), so a link can't trigger itself.
    const changed = () => window.host.changed();
    map.on('pm:create', (e) => {
        drawn.addLayer(e.layer);
        e.layer.on('pm:edit', changed);
        changed();
    });
    map.on('pm:remove', (e) => {
        drawn.removeLayer(e.layer);
        changed();
    });

    // ---- data layers ----
    /** id -> { def, group: L.GeoJSON, byIndex: Map<index, L.Layer> } */
    const layers = new Map();
    /** Selected features, in selection order: { layerId, index } */
    let selected = [];
    let lastClick = null;

    function baseStyle(def, feature) {
        const s = def.style;
        const c = colorFor(s, feature.properties?.[s.colorBy]);
        return { color: c, fillColor: c, weight: s.weight, opacity: s.opacity, fillOpacity: s.fillOpacity };
    }

    // Programmatic moves are never animated: in an unfocused window the zoom animation may
    // not finish, and Leaflet ignores later moves while one is running.
    // Layers with no usable geometry have invalid bounds and are left alone. A small layer
    // (e.g. one point) is shown at zoom 12, not at the closest zoom.
    function fitLayer(bounds) {
        if (bounds.isValid()) map.fitBounds(bounds, { padding: [20, 20], animate: false, maxZoom: 12 });
    }

    function render() {
        renderLegend();
        renderSelection();
        showStatus();
    }

    function setLayer(def) {
        const old = layers.get(def.id)?.def.geojson.features;
        removeLayer(def.id, true);
        const byIndex = new Map();
        const indexOf = new Map(def.geojson.features.map((f, i) => [f, i]));
        const group = L.geoJSON(def.geojson, {
            renderer: canvas,
            pmIgnore: true,
            style: (f) => baseStyle(def, f),
            pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: def.style.radius, renderer: canvas, pmIgnore: true }),
            onEachFeature: (f, layer) => {
                const index = indexOf.get(f);
                byIndex.set(index, layer);
                layer.bindTooltip(() => tooltipHtml(def, f.properties || {}), { sticky: true });
                layer.on('click', (e) => onFeatureClick(e, def.id, index));
            },
        }).addTo(map);
        layers.set(def.id, { def, group, byIndex });
        layerControl.addOverlay(group, esc(def.name));
        // A selection survives a restyle, but not a change to the feature at that index.
        const same = (i) => old && JSON.stringify(old[i]) === JSON.stringify(def.geojson.features[i]);
        selected = selected.filter((s) => s.layerId !== def.id || same(s.index));
        for (const s of selected) if (s.layerId === def.id) highlight(s.layerId, s.index, true);
        if (def.fit) fitLayer(group.getBounds());
        render();
        return { featureCount: def.geojson.features.length };
    }

    function removeLayer(id, keepSelection) {
        const l = layers.get(id);
        if (!l) return;
        map.removeLayer(l.group);
        layerControl.removeLayer(l.group);
        layers.delete(id);
        if (!keepSelection) selected = selected.filter((s) => s.layerId !== id);
    }

    function clearAll() {
        for (const id of [...layers.keys()]) removeLayer(id);
        render();
    }

    // ---- selection ----
    function highlight(id, index, on) {
        const l = layers.get(id);
        const layer = l?.byIndex.get(index);
        if (!layer) return;
        if (on) {
            layer.setStyle({ color: HIGHLIGHT, weight: l.def.style.weight + 3, opacity: 1 });
            layer.bringToFront?.();
        } else {
            l.group.resetStyle(layer);
        }
    }

    function onFeatureClick(e, id, index) {
        if (map.pm.globalDrawModeEnabled() || map.pm.globalRemovalModeEnabled()) return;
        L.DomEvent.stopPropagation(e);
        lastClick = { lat: e.latlng.lat, lon: e.latlng.lng };
        if (e.originalEvent.shiftKey) {
            const at = selected.findIndex((s) => s.layerId === id && s.index === index);
            if (at >= 0) {
                selected.splice(at, 1);
                highlight(id, index, false);
            } else {
                selected.push({ layerId: id, index });
                highlight(id, index, true);
            }
        } else {
            clearSelection();
            selected = [{ layerId: id, index }];
            highlight(id, index, true);
        }
        renderSelection();
        showStatus();
        changed();
    }

    function clearSelection() {
        for (const s of selected) highlight(s.layerId, s.index, false);
        selected = [];
    }

    map.on('click', (e) => {
        if (map.pm.globalDrawModeEnabled()) return;
        lastClick = { lat: e.latlng.lat, lon: e.latlng.lng };
        const had = selected.length > 0;
        clearSelection();
        renderSelection();
        showStatus();
        if (had) changed();
    });

    function renderSelection() {
        const click = lastClick && `${lastClick.lat.toFixed(4)}, ${lastClick.lon.toFixed(4)}`;
        document.getElementById('selection').innerHTML = selectionHtml(selected, layers, click);
    }

    // ---- legend ----
    const legend = L.control({ position: 'bottomright' });
    legend.onAdd = () => L.DomUtil.create('div', 'legend');
    legend.addTo(map);

    function renderLegend() {
        renderLegendInto(legend.getContainer(), [...layers.values()].filter((l) => map.hasLayer(l.group)).map((l) => l.def));
    }
    map.on('overlayadd overlayremove', renderLegend);

    // ---- status bar ----
    const status = document.getElementById('status');
    let mousePos = null;
    // Called after anything that changes the counts; keeps the last mouse position.
    function showStatus() {
        const pos = mousePos ? `${mousePos.lat.toFixed(4)}, ${mousePos.lng.toFixed(4)}` : '';
        status.textContent = `${pos}   zoom ${map.getZoom().toFixed(2)}   ${layers.size} layer(s)   ${selected.length} selected`;
    }
    map.on('mousemove', (e) => {
        mousePos = e.latlng;
        showStatus();
    });
    map.on('mouseout', () => {
        mousePos = null;
        showStatus();
    });
    map.on('zoomend', showStatus);

    // ---- requests from the main process ----
    function viewState() {
        const c = map.getCenter();
        const b = map.getBounds();
        return {
            center: [c.lat, c.lng],
            zoom: map.getZoom(),
            bounds: [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]],
        };
    }

    function setView({ center, zoom, bounds, layerId }) {
        if (layerId) {
            const l = layers.get(layerId);
            if (!l) throw new Error(`No layer "${layerId}" on the map.`);
            fitLayer(l.group.getBounds());
        } else if (bounds) {
            map.fitBounds(bounds, { animate: false });
        } else {
            map.setView(center, zoom ?? map.getZoom(), { animate: false });
        }
        return viewState();
    }

    const handlers = {
        setLayer,
        removeLayers: ({ ids }) => {
            for (const id of ids) removeLayer(id);
            render();
        },
        clear: clearAll,
        setView,
        // A selection set by the server (map_select), replacing the one shown. The server
        // starts the links itself, so this does not report a change.
        setSelection: ({ selected: next }) => {
            clearSelection();
            selected = next.map(({ layerId, index }) => ({ layerId, index }));
            for (const s of selected) highlight(s.layerId, s.index, true);
            renderSelection();
            showStatus();
            return { selectedCount: selected.length };
        },
        notice: (params) => window.Notices.set(params),
        // Resolves after two animation frames, so pending drawing has reached the screen.
        // Returns the map's rectangle so screenshots can leave out the side panel.
        flush: () =>
            new Promise((resolve) =>
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        const r = document.getElementById('map').getBoundingClientRect();
                        resolve({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) });
                    }),
                ),
            ),
        getState: () => ({
            view: viewState(),
            selected,
            drawn: drawn.toGeoJSON(),
            lastClick,
        }),
    };

    window.host.onRequest((method, params) => {
        const h = handlers[method];
        if (!h) throw new Error(`Unknown map method "${method}"`);
        // The window may have been created hidden or resized since: measure the map again.
        map.invalidateSize({ animate: false, pan: false });
        return h(params);
    });
    renderLegend();
    showStatus();
    window.host.ready();
})();
