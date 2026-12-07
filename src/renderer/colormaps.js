// Colour maps as evenly spaced stops, interpolated linearly in RGB.
(function () {
    const STOPS = {
        viridis: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
        magma: ['#000004', '#180f3d', '#440f76', '#721f81', '#9e2f7f', '#cd4071', '#f1605d', '#fd9668', '#feca8d', '#fcfdbf'],
        plasma: ['#0d0887', '#46039f', '#7201a8', '#9c179e', '#bd3786', '#d8576b', '#ed7953', '#fb9f3a', '#fdca26', '#f0f921'],
        inferno: ['#000004', '#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4'],
        // Diverging: blue (low) through white to red (high).
        rdbu: ['#2166ac', '#4393c3', '#92c5de', '#d1e5f0', '#f7f7f7', '#fddbc7', '#f4a582', '#d6604d', '#b2182b'],
        turbo: ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c8ef34', '#faba39', '#f66b19', '#ca2a04', '#7a0403'],
    };
    const CATEGORICAL = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac'];
    const MISSING = '#9aa3ad';

    const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const rgbToHex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const RGB_STOPS = Object.fromEntries(Object.entries(STOPS).map(([name, stops]) => [name, stops.map(hexToRgb)]));

    /** [r, g, b] (0-255, not rounded) at t in [0, 1] along a colour map. */
    function sampleRgb(name, t) {
        const stops = RGB_STOPS[name] || RGB_STOPS.viridis;
        const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
        const i = Math.min(Math.floor(x), stops.length - 2);
        const a = stops[i];
        const b = stops[i + 1];
        const f = x - i;
        return a.map((v, k) => v + (b[k] - v) * f);
    }

    /** Colour at t in [0, 1] along a colour map, as "#rrggbb". */
    const sample = (name, t) => rgbToHex(sampleRgb(name, t));

    /** Position of a value on the style's scale, in [0, 1]; null when it cannot be placed. */
    function position(style, v) {
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        if (style.scale === 'log') {
            if (v <= 0) return null;
            const lo = Math.log10(style.min);
            const hi = Math.log10(style.max);
            return hi === lo ? 0.5 : (Math.log10(v) - lo) / (hi - lo);
        }
        return style.max === style.min ? 0.5 : (v - style.min) / (style.max - style.min);
    }

    /** Category -> index, built once per style. */
    const categoryIndex = new WeakMap();
    function categoryOf(style, v) {
        let index = categoryIndex.get(style);
        if (!index) {
            index = new Map(style.categories.map((c, i) => [c, i]));
            categoryIndex.set(style, index);
        }
        return index.get(String(v));
    }

    /** Colour of one feature's value under a resolved style. */
    function colorFor(style, v) {
        if (!style.colorBy) return style.color;
        if (style.mode === 'categorical') {
            const i = categoryOf(style, v);
            return i === undefined ? MISSING : CATEGORICAL[i % CATEGORICAL.length];
        }
        const t = position(style, v);
        return t == null ? MISSING : sample(style.colormap, t);
    }

    /** CSS linear-gradient for a legend bar. */
    function gradient(name) {
        return `linear-gradient(to right, ${(STOPS[name] || STOPS.viridis).join(', ')})`;
    }

    window.Colormaps = { colorFor, gradient, sampleRgb, CATEGORICAL };
})();
