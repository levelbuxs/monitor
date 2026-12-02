// Pure geometry for the Windows 10 native window clip. Windows 11 rounds
// frameless `roundedCorners` windows itself, so main.js only uses this on older
// Windows builds. Keeping the math separate makes the signature rounded shell
// testable without launching Electron.

const WINDOW_RADIUS = 16;
// Electron's window bounds stop a few DIPs short of the hidden resize border;
// include that edge so the native clip never shaves the page's right edge.
const EDGE_ALLOWANCE = 4;

function roundedWindowRects(width, height, radius = WINDOW_RADIUS) {
  const r = Math.max(0, Math.min(radius, Math.floor(Math.min(width, height) / 2)));
  if (!r) return [];
  const rects = [];
  for (let y = 0; y < r; y++) {
    const dy = r - y - 0.5;
    const inset = Math.round(r - Math.sqrt(Math.max(0, r * r - dy * dy)));
    const w = Math.max(1, width - inset * 2);
    rects.push({ x: inset, y, width: w, height: 1 });
    rects.push({ x: inset, y: height - y - 1, width: w, height: 1 });
  }
  rects.push({ x: 0, y: r, width, height: Math.max(1, height - r * 2) });
  return rects;
}

function windowShapeForBounds(bounds, radius = WINDOW_RADIUS) {
  return {
    width: Math.max(1, Math.round(bounds.width + EDGE_ALLOWANCE)),
    height: Math.max(1, Math.round(bounds.height + EDGE_ALLOWANCE)),
    radius,
  };
}

module.exports = { WINDOW_RADIUS, EDGE_ALLOWANCE, roundedWindowRects, windowShapeForBounds };
