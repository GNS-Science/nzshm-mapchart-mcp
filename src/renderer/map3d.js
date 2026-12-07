// The 3D page (deck.gl). Answers the same requests as the 2D page (map.js), so every map tool
// works on it, but the user cannot draw shapes here. An orbit camera looks from any angle
// (also from below z = 0) over flat x/y/z coordinates. Two modes, from the "mode" query
// parameter:
// - map: GeoJSON is lon/lat with z in metres up. Lon/lat are projected with Web Mercator,
//   scaled to true metres at the origin's latitude, so map tiles (also Web Mercator) fit
//   exactly. OpenStreetMap tiles and the NZ coastline lie on the ground.
// - plain: GeoJSON coordinates are x, y, z in any one unit, used as they are. No map layers.
// In both, z is times the layer's style.zScale and the vertical exaggeration slider.
(function () {
    const PLAIN = new URLSearchParams(location.search).get('mode') === 'plain';
    const { Deck, OrbitView, GeoJsonLayer, BitmapLayer, PointCloudLayer, COORDINATE_SYSTEM } = window.deck;
    const NZ_BBOX = [166, -48, 179, -34]; // [west, south, east, north]
    const HIGHLIGHT = [255, 45, 149, 255];
    const COASTLINE = [107, 114, 128, 255];
    const R = 6378137; // Web Mercator sphere radius (m)
    const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    const MAX_TILES = 120;
    const { colorFor, sampleRgb } = window.Colormaps;
    const { fmt, esc, propRows, tooltipHtml, selectionHtml, renderLegend: renderLegendInto } = window.Panels;

    const container = document.getElementById('map');
    /** id -> { def, visible, features (projected), indexOf: Map<projected feature, index>, bbox } */
    const layers = new Map();
    /** Point clouds: id -> { def, visible, cloud (deck.gl data, with its scene box [x0, y0, z0, x1, y1, z1]) } */
    const models = new Map();
    /** Selected features, in selection order: { layerId, index } */
    let selected = [];
    let selectionVersion = 0; // bumped on every selection change, to recolour
    let lastClick = null;
    let mousePos = null;
    const base = { osm: !PLAIN, coastline: !PLAIN };
    let exaggeration = 1;
    let tileOpacity = 0.3; // set from the slider on load

    // ---- projection: lon/lat <-> metres around an origin ----
    // The origin is the centre of the first layer drawn (New Zealand before that). It stays put
    // afterwards, so the camera does not jump when layers change.
    let origin = null;
    function setOrigin(lon, lat) {
        const k = Math.cos((lat * Math.PI) / 180);
        origin = { lon, lat, k, x0: mercX(lon, k), y0: mercY(lat, k) };
        projectedCoastline = null;
        for (const l of layers.values()) projectLayer(l);
    }
    const mercX = (lon, k) => R * k * ((lon * Math.PI) / 180);
    const mercY = (lat, k) => R * k * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
    function project(lon, lat) {
        if (PLAIN) return [lon, lat];
        return [mercX(lon, origin.k) - origin.x0, mercY(lat, origin.k) - origin.y0];
    }
    // Lon/lat of a scene position; in plain mode, x and y as they are (in lon and lat).
    function unproject(x, y) {
        if (PLAIN) return { lon: x, lat: y };
        const lon = ((x + origin.x0) / (R * origin.k)) * (180 / Math.PI);
        const lat = (2 * Math.atan(Math.exp((y + origin.y0) / (R * origin.k))) - Math.PI / 2) * (180 / Math.PI);
        return { lon, lat };
    }

    function projectCoords(c) {
        if (typeof c[0] === 'number') {
            const [x, y] = project(c[0], c[1]);
            return [x, y, c[2] ?? 0];
        }
        return c.map(projectCoords);
    }
    function projectGeometry(g) {
        if (!g) return g;
        if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map(projectGeometry) };
        return { type: g.type, coordinates: projectCoords(g.coordinates) };
    }
    function projectLayer(l) {
        l.features = l.def.geojson.features.map((f) => ({ type: 'Feature', properties: f.properties, geometry: projectGeometry(f.geometry) }));
        l.indexOf = new Map(l.features.map((f, i) => [f, i]));
    }
    let projectedCoastline = null;
    function coastline() {
        projectedCoastline ??= { type: 'FeatureCollection', features: window.NZ_COASTLINE.features.map((f) => ({ ...f, geometry: projectGeometry(f.geometry) })) };
        return projectedCoastline;
    }
    setOrigin(172.5, -41);

    // ---- camera ----
    // OrbitView zoom: 2^zoom pixels per metre. "pitch" and "bearing" as for a map: pitch 0 looks
    // straight down, 90 is level with the ground, 180 looks straight up from below.
    let viewState = { target: [0, 0, 0], zoom: PLAIN ? 0 : -11, rotationX: 45, rotationOrbit: 0, minZoom: -40, maxZoom: 40, minRotationX: -90, maxRotationX: 90 };
    // Web map zoom of the same scale, for the tools (which speak in map zooms). In plain mode,
    // the tools get the scene's own zoom: log2 of pixels per unit.
    const mapZoomOffset = () => (PLAIN ? 0 : Math.log2((2 * Math.PI * R * origin.k) / 256));

    // deck.gl's near and far planes are in viewport heights at the target's zoom, so in metres
    // they shrink as the camera zooms in: close to the ground, the far plane cut off everything
    // a few hundred metres away. The far plane is kept at least FAR_METRES away instead.
    const FAR_METRES = 50000;
    const makeView = (far) => new OrbitView({ orbitAxis: 'Z', fovy: 40, far });
    let view = makeView(10000);
    function updateFar(vs) {
        const far = Math.max(10000, 2 ** Math.ceil(Math.log2((FAR_METRES * 2 ** vs.zoom) / (size().height || 1))));
        if (far === view.props.far) return;
        view = makeView(far);
        deckgl.setProps({ views: view });
    }
    const deckgl = new Deck({
        parent: container,
        views: view,
        viewState,
        // Left-drag pans, right-drag (or ctrl-drag) rotates, as on the 2D map.
        controller: { dragMode: 'pan' },
        onViewStateChange: ({ viewState: next, interactionState }) => {
            applyViewState(interactionState?.isRotating ? aroundPivot(next) : interactionState?.isZooming && next.zoom !== viewState.zoom ? towardPointer(next) : next);
            if (!interactionState?.isRotating) pivot = null;
            return viewState;
        },
        getTooltip: ({ object, layer, index }) => {
            const m = object && modelOf(layer);
            if (m) {
                const cls = m.def.cloud.classes?.[index];
                const rows = [['points', m.cloud.length], ...(cls !== undefined ? [['class', `${cls} ${CLASS_NAMES[cls] ?? ''}`]] : [])];
                return { html: `<b>${esc(m.def.name)}</b><table>${propRows(rows)}</table>`, className: 'tooltip3d' };
            }
            const l = object && dataLayerOf(layer);
            return l ? { html: tooltipHtml(l.def, object.properties || {}), className: 'tooltip3d' } : null;
        },
        onError: (error, layer) => {
            const m = modelOf(layer);
            window.Notices.set({ key: `model:${m?.def.id ?? layer?.id}`, text: `${m ? `Model "${m.def.name}"` : `Layer ${layer?.id}`} failed: ${error?.message ?? error}` });
        },
        onHover: (info) => {
            mousePos = pointAt(info);
            showStatus();
        },
        onClick: (info, event) => {
            // The point on the surface that was clicked (not where the ray meets the ground).
            const hit = info.object && deckgl.pickObject({ x: info.x, y: info.y, radius: 3, unproject3D: true });
            const at = pointAt(hit?.coordinate?.length === 3 ? { ...info, coordinate: hit.coordinate } : info);
            if (at) lastClick = PLAIN ? { x: at.lon, y: at.lat, z: at.z ?? 0 } : { lat: at.lat, lon: at.lon, ...(at.z != null && { z: at.z }) };
            const l = info.object && dataLayerOf(info.layer);
            if (l) onFeatureClick(l.def.id, l.indexOf.get(info.object) ?? info.index, event?.srcEvent?.shiftKey);
            else {
                const had = selected.length > 0;
                setSelected([]);
                if (had) changed();
            }
            renderSelection();
            showStatus();
        },
    });
    const changed = () => window.host.changed();

    // ---- rotating about the point under the pointer ----
    // The controller rotates the camera about the view target. Instead, the camera rotates about
    // the point where the pointer was when the rotation started: the first data surface under
    // it, or else the ground (z = 0). The target is moved by the same rotation, so that point
    // stays put on the screen.
    let pointerDown = null; // [x, y] of the last button press, in canvas pixels
    let pivot = null; // world position rotated about, during a rotation
    container.addEventListener('pointerdown', (e) => {
        const r = container.getBoundingClientRect();
        pointerDown = [e.clientX - r.left, e.clientY - r.top];
        pivot = null;
    }, true);

    function viewportOf(vs) {
        return view.makeViewport({ ...size(), viewState: vs });
    }

    function pivotAt([x, y]) {
        const hit = deckgl.pickObject({ x, y, radius: 3, unproject3D: true });
        if (hit?.coordinate?.length === 3 && hit.coordinate.every(Number.isFinite)) return hit.coordinate;
        const ground = viewportOf(viewState).unproject([x, y], { targetZ: 0 });
        return ground.every(Number.isFinite) ? [ground[0], ground[1], 0] : [...viewState.target];
    }

    function aroundPivot(next) {
        if (!pointerDown) return next;
        pivot ??= pivotAt(pointerDown);
        // The rotation taking the old camera to the new one: q = inverse(V_new) * V_old, with
        // V the view matrices' 3x3 parts (same zoom, so their scale cancels).
        const q = mul3(inv3(mat3(viewportOf({ ...next, target: viewState.target }).viewMatrix)), mat3(viewportOf(viewState).viewMatrix));
        const d = viewState.target.map((t, i) => t - pivot[i]);
        const target = [0, 1, 2].map((i) => pivot[i] + q[i][0] * d[0] + q[i][1] * d[1] + q[i][2] * d[2]);
        return { ...next, target };
    }

    // ---- zooming toward the point under the pointer ----
    // The controller zooms toward the point under the pointer at z = 0, which can be far below
    // the data (lidar ground is often 100 m or more up): zooming in close then takes the camera
    // through the data, which disappears behind it. Instead, zooming keeps the first data
    // surface under the pointer (picked once while the pointer stays put) where it is on the
    // screen, so the camera closes in on it but never passes it.
    let pointerAt = null; // [x, y] of the pointer, in canvas pixels
    let zoomAnchor = null; // { at: [x, y], point: world position }
    container.addEventListener('pointermove', (e) => {
        const r = container.getBoundingClientRect();
        pointerAt = [e.clientX - r.left, e.clientY - r.top];
    }, true);

    function towardPointer(next) {
        const { width, height } = size();
        const at = pointerAt ?? [width / 2, height / 2];
        if (!zoomAnchor || zoomAnchor.at[0] !== at[0] || zoomAnchor.at[1] !== at[1]) zoomAnchor = { at, point: pivotAt(at) };
        // Scene positions are drawn as (p - target) * 2^zoom: keeping the anchor's drawn position
        // fixed gives the new target.
        const a = zoomAnchor.point;
        const k = 2 ** (viewState.zoom - next.zoom);
        return { ...next, target: a.map((ai, i) => ai - (ai - viewState.target[i]) * k) };
    }

    // 3x3 helpers (rows of the column-major 4x4).
    const mat3 = (m) => [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]];
    const mul3 = (a, b) => a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
    function inv3(m) {
        const [[a, b, c], [d, e, f], [g, h, i]] = m;
        const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
        const det = a * A + b * B + c * C;
        return [
            [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
            [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
            [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
        ];
    }

    /** Lon, lat and height (m, without exaggeration) under the pointer, or null. */
    function pointAt(info) {
        const c = info.coordinate;
        if (!c || !Number.isFinite(c[0])) return null;
        return { ...unproject(c[0], c[1]), z: info.object ? (c[2] ?? 0) / exaggeration : null };
    }

    function dataLayerOf(layer) {
        const id = layer?.id;
        return id?.startsWith('data:') ? layers.get(id.slice(5)) : undefined;
    }

    function modelOf(layer) {
        const id = layer?.id;
        return id?.startsWith('model:') ? models.get(id.slice(6)) : undefined;
    }

    // ---- deck layers ----
    let dataLayers = [];
    let modelLayers = [];
    let tileLayers = [];

    function render() {
        const selectedBy = new Map();
        for (const s of selected) {
            if (!selectedBy.has(s.layerId)) selectedBy.set(s.layerId, new Set());
            selectedBy.get(s.layerId).add(s.index);
        }
        dataLayers = [...layers.values()].filter((l) => l.visible).map((l) => dataLayer(l, selectedBy.get(l.def.id) ?? new Set()));
        modelLayers = [...models.values()].filter((m) => m.visible).map(modelLayer);
        renderTiles();
        renderLegend();
    }

    function draw() {
        const out = [...dataLayers, ...modelLayers];
        // Tiles go after the data and are depth-tested, so they veil what is on the far side of
        // the ground and hide nothing on the near side.
        out.push(...tileLayers);
        if (base.coastline) {
            out.push(new GeoJsonLayer({ id: 'coastline', data: coastline(), coordinateSystem: COORDINATE_SYSTEM.CARTESIAN, stroked: true, filled: false, getLineColor: COASTLINE, lineWidthUnits: 'pixels', getLineWidth: 1 }));
        }
        deckgl.setProps({ layers: out });
    }

    function dataLayer(l, sel) {
        const { def, indexOf } = l;
        const s = def.style;
        const isSel = (f) => sel.has(indexOf.get(f));
        const color = (f, alpha) => rgba(colorFor(s, f.properties?.[s.colorBy]), alpha);
        const zScale = (s.zScale ?? 1) * exaggeration;
        return new GeoJsonLayer({
            id: `data:${def.id}`,
            data: l.features,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            // Scales z only (positions are metres east, north, up).
            modelMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, zScale, 0, 0, 0, 0, 1],
            // Pulled a little towards the camera, so data at ground level (z = 0) draws over the tiles.
            getPolygonOffset: ({ layerIndex }) => [0, -100 * (layerIndex + 2)],
            pickable: true,
            autoHighlight: true,
            highlightColor: [255, 255, 255, 90],
            stroked: true,
            filled: true,
            extruded: !!s.extrudeBy,
            wireframe: !!s.extrudeBy,
            // Triangulate polygons in 3D, so steep and vertical surfaces (e.g. faults) fill.
            _full3d: true,
            // Flat colours, so they match the legend; only extruded blocks are shaded.
            material: !!s.extrudeBy,
            getElevation: (f) => Number(f.properties?.[s.extrudeBy]) || 0,
            lineWidthUnits: 'pixels',
            lineJointRounded: true,
            lineCapRounded: true,
            getLineWidth: (f) => (isSel(f) ? s.weight + 3 : s.weight),
            pointType: 'circle',
            pointRadiusUnits: 'pixels',
            getPointRadius: s.radius,
            getLineColor: (f) => (isSel(f) ? HIGHLIGHT : color(f, s.opacity)),
            getFillColor: (f) => (isSel(f) ? [HIGHLIGHT[0], HIGHLIGHT[1], HIGHLIGHT[2], 200] : color(f, s.fillOpacity)),
            updateTriggers: { getLineWidth: selectionVersion, getLineColor: selectionVersion, getFillColor: selectionVersion },
        });
    }

    // ---- point clouds ----
    function modelLayer(m) {
        return new PointCloudLayer({
            id: `model:${m.def.id}`,
            data: m.cloud,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            // The vertical exaggeration slider stretches the cloud, as it does GeoJSON z.
            modelMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, exaggeration, 0, 0, 0, 0, 1],
            pointSize: m.def.pointSize,
            sizeUnits: 'pixels',
            material: false,
            pickable: true,
        });
    }

    // The first thing drawn in a map window sets the projection origin.
    const isEmpty = () => layers.size === 0 && models.size === 0;

    function setModel(def) {
        const old = models.get(def.id);
        if (!PLAIN && isEmpty()) {
            const c = def.crs === 'nztm' ? nztmToLonLat(def.cloud.center[0], def.cloud.center[1]) : { lon: def.position[0], lat: def.position[1] };
            setOrigin(c.lon, c.lat);
        }
        const m = { def, visible: old?.visible ?? true, cloud: pointCloud(def) };
        // Layers and point clouds share ids: a cloud replaces a layer with its id.
        if (layers.delete(def.id)) setSelected(selected.filter((s) => s.layerId !== def.id));
        models.set(def.id, m);
        recolorClouds();
        if (def.fit) fitBox(modelBox(m), 20);
        renderAll();
        return { points: m.cloud.length };
    }
    /**
     * A point cloud's scene positions, as a deck.gl attribute, with its scene box. Points come as
     * offsets from the cloud's centre (def.cloud.center). NZTM points are placed by an affine map
     * fitted at the centre and two edges of the cloud (exact to well under a centimetre over a
     * lidar tile). Local points are scaled, turned and centred on def.position.
     */
    function pointCloud(def) {
        const { count, center, bounds: [lo, hi], positions: p } = def.cloud;
        // Scene (x, y, z) = cols[0] * dx + cols[1] * dy + cols[2] * z + origin.
        let cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
        let origin = [0, 0, 0];
        if (def.crs === 'nztm' && !PLAIN) {
            // Points are offsets from the centre of their bounds, so these are their largest offsets.
            const halfE = (hi[0] - lo[0]) / 2 || 1;
            const halfN = (hi[1] - lo[1]) / 2 || 1;
            const at = (de, dn) => {
                const ll = nztmToLonLat(center[0] + de, center[1] + dn);
                return project(ll.lon, ll.lat);
            };
            const o = at(0, 0);
            const ex = at(halfE, 0);
            const ny = at(0, halfN);
            cols = [[(ex[0] - o[0]) / halfE, (ex[1] - o[1]) / halfE, 0], [(ny[0] - o[0]) / halfN, (ny[1] - o[1]) / halfN, 0], [0, 0, 1]];
            origin = [o[0], o[1], 0];
        } else if (def.crs !== 'nztm') {
            // x and y centred on def.position; z is the file's own z, shifted by def.position's.
            cols = modelColumns(def);
            origin = PLAIN ? def.position : [...project(def.position[0], def.position[1]), def.position[2]];
        }
        const positions = new Float32Array(p.length);
        const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let i = 0; i < p.length; i += 3) {
            for (let r = 0; r < 3; r++) {
                const v = origin[r] + cols[0][r] * p[i] + cols[1][r] * p[i + 1] + cols[2][r] * p[i + 2];
                positions[i + r] = v;
                if (v < box[r]) box[r] = v;
                if (v > box[r + 3]) box[r + 3] = v;
            }
        }
        // zRange and groundRange are file heights, for colours; sceneGround is the typical ground
        // height in the scene (after position, scale and rotation), for aiming the camera.
        const sceneGround = (def.cloud.classes && zPercentiles(positions, def.cloud.classes, 2)) || zPercentiles(positions);
        return {
            length: count,
            attributes: { getPosition: { value: positions, size: 3 } },
            box,
            zRange: zPercentiles(p),
            groundRange: def.cloud.classes ? zPercentiles(p, def.cloud.classes, 2) : null,
            sceneGround,
        };
    }

    /**
     * The 2nd and 98th percentiles of a cloud's heights (of points of class "only", if given), so a
     * few outliers do not flatten its colours; null if there are no such points.
     */
    function zPercentiles(p, classes, only) {
        const n = p.length / 3;
        const step = Math.max(1, Math.floor(n / 100000));
        const zs = [];
        for (let i = 0; i < n; i += step) if (!classes || classes[i] === only) zs.push(p[i * 3 + 2]);
        if (!zs.length) return null;
        zs.sort((x, y) => x - y);
        return [zs[Math.floor(zs.length * 0.02)], zs[Math.min(zs.length - 1, Math.floor(zs.length * 0.98))]];
    }

    let turbo; // 256 RGBA colours, made on first use

    // Colours of lidar classes (ASPRS) for colorBy "class"; ground (2) is coloured by height.
    const GREY = [150, 150, 150, 255];
    const CLASS_COLORS = {
        3: [173, 221, 142, 255], // low vegetation
        4: [65, 171, 93, 255], // medium vegetation
        5: [0, 90, 50, 255], // high vegetation
        6: [215, 25, 28, 255], // building
        17: [215, 25, 28, 255], // bridge deck
        9: [33, 113, 181, 255], // water
    };

    const CLASS_NAMES = { 0: 'never classified', 1: 'unclassified', 2: 'ground', 3: 'low vegetation', 4: 'medium vegetation', 5: 'high vegetation', 6: 'building', 9: 'water', 10: 'rail', 11: 'road surface', 13: 'wire guard', 14: 'wire conductor', 15: 'transmission tower', 17: 'bridge deck', 20: 'ignored ground', 21: 'snow', 22: 'temporal exclusion' };

    /** n RGBA colours evenly round the hue circle (a rainbow that joins up, for repeating bands). */
    function rainbow(n) {
        return Array.from({ length: n }, (_, j) => {
            const h = (j / n) * 6;
            const x = 1 - Math.abs((h % 2) - 1);
            const [r, g, b] = [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(h)];
            return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), 255];
        });
    }

    /** The union of some [lo, hi] ranges (null ones left out); null if there are none. */
    function unionRange(ranges) {
        const rs = ranges.filter(Boolean);
        return rs.length ? [Math.min(...rs.map((r) => r[0])), Math.max(...rs.map((r) => r[1]))] : null;
    }

    /**
     * Sets each cloud's colours: its "color", else by its colorBy: "rgb" the file's own colours,
     * "height" its elevation on the turbo colour map, "class" its lidar class (ground by elevation
     * on turbo). Elevations use one range for all clouds in the window (one for ground in "class",
     * one for all points in "height"), so adjacent lidar tiles match.
     */
    function recolorClouds() {
        const clouds = [...models.values()];
        const mode = (m) => (m.def.color ? 'color' : m.def.colorBy);
        const heightRange = unionRange(clouds.filter((m) => mode(m) === 'height').map((m) => m.cloud.zRange));
        const groundRange = unionRange(clouds.filter((m) => mode(m) === 'class').map((m) => m.cloud.groundRange));
        for (const m of clouds) {
            const how = mode(m);
            const range = how === 'height' ? heightRange : how === 'class' ? groundRange : null;
            const bands = m.def.bands;
            const key = `${how}/${m.def.color}/${bands ? `${bands.step}x${bands.count}` : range}`;
            if (m.cloud.colorKey === key) continue;
            const { count, colors, classes, positions: p } = m.def.cloud;
            const out = new Uint8Array(count * 4);
            turbo ??= Array.from({ length: 256 }, (_, i) => [...sampleRgb('turbo', i / 255).map(Math.round), 255]);
            const [lo, hi] = range ?? [0, 0];
            const k = hi > lo ? 255 / (hi - lo) : 0;
            const palette = bands && rainbow(bands.count);
            const byHeight = bands
                ? (i) => {
                      const b = Math.floor(p[i * 3 + 2] / bands.step) % bands.count;
                      return palette[b < 0 ? b + bands.count : b];
                  }
                : (i) => {
                      const t = hi > lo ? Math.round((p[i * 3 + 2] - lo) * k) : 128;
                      return turbo[t < 0 ? 0 : t > 255 ? 255 : t];
                  };
            if (how === 'color') {
                const c = rgba(m.def.color);
                for (let i = 0; i < count; i++) out.set(c, i * 4);
            } else if (how === 'rgb' && colors) {
                for (let i = 0; i < count; i++) {
                    out.set(colors.subarray(i * 3, i * 3 + 3), i * 4);
                    out[i * 4 + 3] = 255;
                }
            } else if (how === 'class' && classes) {
                for (let i = 0; i < count; i++) out.set(classes[i] === 2 ? byHeight(i) : (CLASS_COLORS[classes[i]] ?? GREY), i * 4);
            } else {
                for (let i = 0; i < count; i++) out.set(byHeight(i), i * 4);
            }
            // A new data object, so deck.gl sees the change.
            m.cloud = { ...m.cloud, colorKey: key, attributes: { ...m.cloud.attributes, getColor: { value: out, size: 4, normalized: true } } };
        }
    }

    /**
     * The drawn height to aim the camera at over scene point (x, y): the typical ground height of
     * the point clouds there (lidar is often 100 m or more up), else 0.
     */
    function groundAt(x, y) {
        for (const m of models.values()) {
            const b = modelBox(m);
            if (x >= b[0] && x <= b[3] && y >= b[1] && y <= b[4]) {
                const [lo, hi] = m.cloud.sceneGround;
                return ((lo + hi) / 2) * exaggeration;
            }
        }
        return 0;
    }

    /** A point cloud's scene box as drawn (it stretches with the exaggeration slider). */
    function modelBox(m) {
        const b = m.cloud.box;
        return [b[0], b[1], b[2] * exaggeration, b[3], b[4], b[5] * exaggeration];
    }

    /** NZTM2000 (EPSG:2193) easting/northing in metres to lon/lat (GRS80 transverse Mercator inverse). */
    function nztmToLonLat(e, nn) {
        const a = 6378137;
        const f = 1 / 298.257222101;
        const e2 = f * (2 - f);
        const ep2 = e2 / (1 - e2);
        const [k0, lon0, fe, fn] = [0.9996, (173 * Math.PI) / 180, 1600000, 10000000];
        const mu = (nn - fn) / k0 / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
        const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
        const phi1 = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
            ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) + ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
        const s = Math.sin(phi1);
        const n1 = a / Math.sqrt(1 - e2 * s * s);
        const t1 = Math.tan(phi1) ** 2;
        const c1 = ep2 * Math.cos(phi1) ** 2;
        const r1 = (a * (1 - e2)) / (1 - e2 * s * s) ** 1.5;
        const dd = (e - fe) / (n1 * k0);
        const lat = phi1 - ((n1 * Math.tan(phi1)) / r1) * ((dd * dd) / 2 - ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * dd ** 4) / 24 +
            ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * dd ** 6) / 720);
        const lon = lon0 + (dd - ((1 + 2 * t1 + c1) * dd ** 3) / 6 + ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * dd ** 5) / 120) / Math.cos(phi1);
        return { lon: (lon * 180) / Math.PI, lat: (lat * 180) / Math.PI };
    }

    /** Columns of the matrix for a cloud's scale and rotation ([pitch, yaw, roll], deck.gl's order). */
    function modelColumns(def) {
        const [pitch, yaw, roll] = def.rotation.map((d) => (d * Math.PI) / 180);
        const [sx, sy, sz] = def.scale;
        const [sp, cp, sw, cw, sr, cr] = [Math.sin(pitch), Math.cos(pitch), Math.sin(yaw), Math.cos(yaw), Math.sin(roll), Math.cos(roll)];
        return [
            [sx * cw * cp, sx * sw * cp, sx * -sp],
            [sy * (-sw * cr + cw * sp * sr), sy * (cw * cr + sw * sp * sr), sy * cp * sr],
            [sz * (sw * sr + cw * sp * cr), sz * (-cw * sr + sw * sp * cr), sz * cp * cr],
        ];
    }

    // ---- map tiles ----
    // The tiles of one zoom level that cover the part of the data's area around the camera
    // target, at about the screen's resolution there. Images are kept once loaded.
    const tileImages = new Map(); // "z/x/y" -> ImageBitmap, or null while loading / failed

    function renderTiles() {
        tileLayers = base.osm ? wantedTiles().filter((t) => tileImages.get(t.key)).map(tileLayer) : [];
        draw();
    }

    function tileLayer(t) {
        const [x0, y1] = project(t.west, t.north);
        const [x1, y0] = project(t.east, t.south);
        return new BitmapLayer({
            id: `tile:${t.key}`,
            image: tileImages.get(t.key),
            bounds: [x0, y0, x1, y1],
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            opacity: tileOpacity,
            // No offset; the data is pulled forward instead (see dataLayer). Pushing tiles back
            // sent them past the far plane in tilted views.
            getPolygonOffset: () => [0, 0],
        });
    }

    function wantedTiles() {
        const [ew, es, ee, en] = tileExtent();
        // Around the camera target: a few screen sizes, as a tilted view sees further.
        const { width, height } = size();
        const reach = (2 * Math.max(width, height)) / 2 ** viewState.zoom;
        const sw = unproject(viewState.target[0] - reach, viewState.target[1] - reach);
        const ne = unproject(viewState.target[0] + reach, viewState.target[1] + reach);
        const [w, s, e, n] = [Math.max(ew, sw.lon), Math.max(es, sw.lat), Math.min(ee, ne.lon), Math.min(en, ne.lat)];
        if (w >= e || s >= n) return [];
        // A tile about 256 screen pixels wide, fewer if that needs too many.
        let z = Math.max(0, Math.min(19, Math.round(viewState.zoom + mapZoomOffset())));
        let range;
        for (;;) {
            range = tileRange(z, w, s, e, n);
            if (z === 0 || (range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1) <= MAX_TILES) break;
            z--;
        }
        const tiles = [];
        for (let x = range.x0; x <= range.x1; x++) {
            for (let y = range.y0; y <= range.y1; y++) {
                const key = `${z}/${x}/${y}`;
                if (!tileImages.has(key)) loadTile(key, z, x, y);
                tiles.push({ key, west: tileLon(x, z), east: tileLon(x + 1, z), north: tileLat(y, z), south: tileLat(y + 1, z) });
            }
        }
        return tiles;
    }

    function loadTile(key, z, x, y) {
        tileImages.set(key, null);
        fetch(TILE_URL(z, x, y))
            .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .then((b) => createImageBitmap(b))
            .then((img) => {
                tileImages.set(key, img);
                renderTiles();
            })
            .catch((e) => console.warn(`tile ${key}: ${e.message}`));
    }

    const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
    const tileLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
    function tileRange(z, w, s, e, n) {
        const n2 = 2 ** z;
        const tx = (lon) => Math.min(n2 - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n2)));
        const ty = (lat) => {
            const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
            return Math.min(n2 - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n2)));
        };
        return { x0: tx(w), x1: tx(e), y0: ty(n), y1: ty(s) };
    }

    /** The visible layers' bounding box with a margin, or New Zealand when there are none. */
    function tileExtent() {
        const boxes = [...layers.values()].filter((l) => l.visible && l.bbox).map((l) => l.bbox);
        for (const m of models.values()) {
            if (!m.visible) continue;
            const b = m.cloud.box;
            const sw = unproject(b[0], b[1]);
            const ne = unproject(b[3], b[4]);
            boxes.push([sw.lon, sw.lat, ne.lon, ne.lat]);
        }
        if (!boxes.length) return NZ_BBOX;
        const [w, s, e, n] = boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
        const pad = Math.max(0.5, 0.25 * Math.max(e - w, n - s));
        return [Math.max(-180, w - pad), Math.max(-85, s - pad), Math.min(180, e + pad), Math.min(85, n + pad)];
    }

    // ---- layers from the main process ----
    function setLayer(def) {
        const old = layers.get(def.id);
        const { bbox, zRange } = extentOf(def.geojson);
        if (!PLAIN && isEmpty() && bbox) setOrigin((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2);
        const l = { def, visible: old?.visible ?? true, bbox, zRange };
        projectLayer(l);
        // A layer replaces a point cloud with its id.
        if (models.delete(def.id)) recolorClouds();
        layers.set(def.id, l);
        // A selection survives a restyle, but not a change to the feature at that index.
        const same = (i) => old && JSON.stringify(old.def.geojson.features[i]) === JSON.stringify(def.geojson.features[i]);
        setSelected(selected.filter((s) => s.layerId !== def.id || same(s.index)));
        if (def.fit) fitBbox(bbox, zRangeOf(l));
        renderAll();
        return { featureCount: def.geojson.features.length };
    }

    // Removes layers and point clouds by id.
    function removeLayers(ids) {
        let clouds = false;
        for (const id of ids) {
            layers.delete(id);
            if (models.delete(id)) clouds = true;
        }
        // The remaining clouds' shared colour ranges may have changed.
        if (clouds) recolorClouds();
        setSelected(selected.filter((s) => !ids.includes(s.layerId)));
        renderAll();
    }

    function clearAll() {
        layers.clear();
        models.clear();
        setSelected([]);
        renderAll();
    }

    function renderAll() {
        render();
        renderLayerList();
        renderSelection();
        showStatus();
    }

    // ---- selection ----
    function setSelected(next) {
        selected = next;
        selectionVersion++;
    }

    function onFeatureClick(id, index, shift) {
        if (shift) {
            const at = selected.findIndex((s) => s.layerId === id && s.index === index);
            setSelected(at >= 0 ? selected.filter((_, i) => i !== at) : [...selected, { layerId: id, index }]);
        } else {
            setSelected([{ layerId: id, index }]);
        }
        render();
        changed();
    }

    function renderSelection() {
        const click = lastClick && (PLAIN ? `${fmt(lastClick.x)}, ${fmt(lastClick.y)}, ${fmt(lastClick.z)}` : `${lastClick.lat.toFixed(4)}, ${lastClick.lon.toFixed(4)}`);
        document.getElementById('selection').innerHTML = selectionHtml(selected, layers, click);
    }

    // ---- side panel: layer switches and sliders ----
    function renderLayerList() {
        const el = document.getElementById('layers');
        el.replaceChildren();
        const row = (label, checked, onChange) => {
            const lab = document.createElement('label');
            lab.className = 'layer-toggle';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = checked;
            box.onchange = () => {
                onChange(box.checked);
                render();
            };
            lab.append(box, ` ${label}`);
            el.append(lab);
        };
        for (const l of layers.values()) row(l.def.name, l.visible, (on) => (l.visible = on));
        for (const m of models.values()) row(m.def.name, m.visible, (on) => (m.visible = on));
        if (PLAIN) return;
        row('OpenStreetMap tiles (online)', base.osm, (on) => (base.osm = on));
        row('NZ coastline', base.coastline, (on) => (base.coastline = on));
    }

    // redraw: what to redraw on a change.
    function slider(id, apply, format, redraw) {
        const input = document.getElementById(id);
        const label = document.getElementById(`${id}Value`);
        const update = () => {
            apply(Number(input.value));
            label.textContent = format(Number(input.value));
        };
        input.oninput = () => {
            update();
            redraw();
        };
        update();
    }
    slider('exaggeration', (v) => (exaggeration = v), (v) => `×${v}`, () => render());
    slider('tileOpacity', (v) => (tileOpacity = v), (v) => `${Math.round(v * 100)}%`, () => renderTiles());

    // ---- legend ----
    function renderLegend() {
        renderLegendInto(document.getElementById('legend'), [...layers.values()].filter((l) => l.visible).map((l) => l.def));
    }

    // ---- status bar ----
    const status = document.getElementById('status');
    function showStatus() {
        const p = mousePos;
        let pos = '';
        if (p && PLAIN) pos = `x ${fmt(p.lon)}, y ${fmt(p.lat)}${p.z != null ? `, z ${fmt(p.z)}` : ''}`;
        else if (p) pos = `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}${p.z != null ? `, z ${fmt(p.z / 1000)} km` : ''}`;
        const v = viewInfo();
        status.textContent = `${pos}   zoom ${v.zoom.toFixed(2)}   pitch ${Math.round(v.pitch)}°   bearing ${Math.round(v.bearing)}°   ${layers.size} layer(s)${models.size ? `   ${models.size} point cloud(s)` : ''}   ${selected.length} selected`;
    }

    // ---- view ----
    function size() {
        // A window created hidden may not have been measured yet.
        return { width: container.clientWidth || 1000, height: container.clientHeight || 700 };
    }

    function setViewState(patch) {
        applyViewState({ ...viewState, ...patch });
    }

    function applyViewState(vs) {
        viewState = vs;
        updateFar(viewState);
        deckgl.setProps({ viewState });
        renderTiles();
        showStatus();
    }

    // Fits a box, keeping the camera angle: [west, south, east, north] on the ground and heights
    // zRange (drawn metres, after zScale and exaggeration). The camera aims at the box's centre
    // and comes as close as it can with all 8 corners on screen. A small box (e.g. one point) is
    // shown at map zoom 12, not closer.
    function fitBbox(b, zRange = [0, 0]) {
        if (!b) return;
        const [x0, y0] = project(b[0], b[1]);
        const [x1, y1] = project(b[2], b[3]);
        fitBox([x0, y0, zRange[0], x1, y1, zRange[1]]);
    }

    // Fits a scene box [x0, y0, z0, x1, y1, z1]; maxMapZoom limits how close it comes in map mode.
    function fitBox([x0, y0, z0, x1, y1, z1], maxMapZoom = 12) {
        const target = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
        const corners = [];
        for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) corners.push([x, y, z]);
        const { width, height } = size();
        const pad = 40;
        const fits = (zoom) => {
            const vp = viewportOf({ ...viewState, target, zoom });
            const eye = vp.cameraPosition;
            const look = target.map((t, i) => t - eye[i]);
            return corners.every((c) => {
                // In front of the camera, and inside the window less the padding.
                if (c.reduce((sum, v, i) => sum + (v - eye[i]) * look[i], 0) <= 0) return false;
                const [px, py] = vp.project(c);
                return px >= pad && px <= width - pad && py >= pad && py <= height - pad;
            });
        };
        // The closest zoom that fits: no closer than the footprint seen from above (or map zoom 12).
        const span = Math.max(1, x1 - x0, y1 - y0, z1 - z0);
        let hi = Math.min(Math.log2(Math.min(width, height) / span), PLAIN ? Infinity : maxMapZoom - mapZoomOffset());
        let lo = hi - 12;
        if (fits(hi)) lo = hi;
        for (let i = 0; i < 30 && hi - lo > 0.01; i++) {
            const mid = (lo + hi) / 2;
            if (fits(mid)) lo = mid;
            else hi = mid;
        }
        setViewState({ target, zoom: lo });
    }

    /** Drawn heights [min, max] of a layer: z coordinates and extrusions, times zScale and exaggeration. */
    function zRangeOf(l) {
        const k = (l.def.style.zScale ?? 1) * exaggeration;
        let [lo, hi] = l.zRange;
        if (l.def.style.extrudeBy) {
            for (const f of l.def.geojson.features) {
                const h = Number(f.properties?.[l.def.style.extrudeBy]);
                if (Number.isFinite(h)) hi = Math.max(hi, h), lo = Math.min(lo, h);
            }
        }
        return [lo * k, hi * k].sort((a, b) => a - b);
    }

    function viewInfo() {
        const { width, height } = size();
        const [tx, ty] = viewState.target;
        const hw = width / 2 / 2 ** viewState.zoom;
        const hh = height / 2 / 2 ** viewState.zoom;
        // The area around the target as seen from straight above (larger when tilted).
        const sw = unproject(tx - hw, ty - hh);
        const ne = unproject(tx + hw, ty + hh);
        const c = unproject(tx, ty);
        return {
            center: [c.lat, c.lon],
            zoom: viewState.zoom + mapZoomOffset(),
            bounds: [[sw.lat, sw.lon], [ne.lat, ne.lon]],
            pitch: 90 - viewState.rotationX,
            bearing: ((-viewState.rotationOrbit % 360) + 360) % 360,
        };
    }

    function setView({ center, zoom, bounds, layerId, pitch, bearing }) {
        if (layerId && models.has(layerId)) {
            fitBox(modelBox(models.get(layerId)), 20);
        } else if (layerId) {
            const l = layers.get(layerId);
            if (!l) throw new Error(`No layer "${layerId}" on the map.`);
            fitBbox(l.bbox, zRangeOf(l));
        } else if (bounds) {
            const [[s, w], [n, e]] = bounds;
            fitBbox([w, s, e, n]);
        } else if (center) {
            const [x, y] = project(center[1], center[0]);
            setViewState({ target: [x, y, groundAt(x, y)], ...(zoom != null && { zoom: zoom - mapZoomOffset() }) });
        }
        if (pitch != null) setViewState({ rotationX: 90 - Math.max(0, Math.min(180, pitch)) });
        if (bearing != null) setViewState({ rotationOrbit: -bearing });
        return viewInfo();
    }

    // ---- requests from the main process ----
    const handlers = {
        setLayer,
        setModel,
        removeLayers: ({ ids }) => removeLayers(ids),
        clear: clearAll,
        setView,
        // A selection set by the server (map_select). The server starts the links itself, so
        // this does not report a change.
        setSelection: ({ selected: next }) => {
            setSelected(next.map(({ layerId, index }) => ({ layerId, index })));
            render();
            renderSelection();
            showStatus();
            return { selectedCount: selected.length };
        },
        notice: (params) => window.Notices.set(params),
        // Resolves once deck.gl has drawn pending changes. Returns the map's rectangle so
        // screenshots leave out the side panel.
        flush: () =>
            new Promise((resolve) => {
                deckgl.redraw(true);
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        const r = container.getBoundingClientRect();
                        resolve({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) });
                    }),
                );
            }),
        // No drawing tools in 3D, so nothing is ever drawn.
        getState: () => ({ view: viewInfo(), selected, drawn: { type: 'FeatureCollection', features: [] }, lastClick }),
    };

    window.host.onRequest((method, params) => {
        const h = handlers[method];
        if (!h) throw new Error(`Unknown map method "${method}"`);
        return h(params);
    });
    if (PLAIN) {
        // No map: hide its controls.
        for (const id of ['tileOpacityControl', 'attribution']) document.getElementById(id).hidden = true;
    } else fitBbox(NZ_BBOX);
    renderAll();
    window.host.ready();

    // ---- helpers ----
    /**
     * Extent of a FeatureCollection: bbox [west, south, east, north] (null when it has no
     * coordinates) and zRange [min, max] of its z coordinates (0 where there is none, and always included).
     */
    function extentOf(fc) {
        const b = [Infinity, Infinity, -Infinity, -Infinity];
        const zRange = [0, 0];
        const walk = (c) => {
            if (typeof c[0] === 'number') {
                if (c[0] < b[0]) b[0] = c[0];
                if (c[1] < b[1]) b[1] = c[1];
                if (c[0] > b[2]) b[2] = c[0];
                if (c[1] > b[3]) b[3] = c[1];
                const z = c[2] ?? 0;
                if (z < zRange[0]) zRange[0] = z;
                if (z > zRange[1]) zRange[1] = z;
            } else for (const x of c) walk(x);
        };
        const geom = (g) => {
            if (!g) return;
            if (g.type === 'GeometryCollection') g.geometries.forEach(geom);
            else if (g.coordinates) walk(g.coordinates);
        };
        for (const f of fc.features) geom(f.geometry);
        return { bbox: Number.isFinite(b[0]) ? b : null, zRange };
    }

    // CSS colour -> [r, g, b, a], parsed by the browser (so names like "red" work).
    const ctx = document.createElement('canvas').getContext('2d');
    const parsed = new Map();
    function rgba(css, alpha = 1) {
        let rgb = parsed.get(css);
        if (!rgb) {
            ctx.fillStyle = '#000';
            ctx.fillStyle = css;
            const v = ctx.fillStyle; // "#rrggbb" or "rgba(r, g, b, a)"
            rgb = v.startsWith('#') ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) : v.match(/[\d.]+/g).slice(0, 3).map(Number);
            parsed.set(css, rgb);
        }
        return [rgb[0], rgb[1], rgb[2], Math.round(255 * Math.min(1, Math.max(0, alpha ?? 1)))];
    }
})();
