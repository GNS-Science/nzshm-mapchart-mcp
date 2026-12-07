// MCP tool results shared by the map and chart tools.

// Non-integer numbers are sent with 8 significant digits, to save tokens.
const round = (_, v) => (typeof v === 'number' && !Number.isInteger(v) && Number.isFinite(v) ? Number(v.toPrecision(8)) : v);

export function json(value) {
    return { content: [{ type: 'text', text: JSON.stringify(value, round) }] };
}

/** A PNG, and "info" (e.g. which window it shows) as text after it. */
export function image(png, info) {
    return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }, ...(info ? [{ type: 'text', text: JSON.stringify(info) }] : [])] };
}
