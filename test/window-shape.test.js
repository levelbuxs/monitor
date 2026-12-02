const assert = require('node:assert');
const {
  WINDOW_RADIUS,
  EDGE_ALLOWANCE,
  roundedWindowRects,
  windowShapeForBounds,
} = require('../src/window-shape');

const shape = windowShapeForBounds({ width: 1182, height: 822 });
assert.strictEqual(shape.width, 1182 + EDGE_ALLOWANCE, 'shape should include the hidden resize edge');
assert.strictEqual(shape.height, 822 + EDGE_ALLOWANCE, 'shape should include the hidden bottom edge');
assert.strictEqual(shape.radius, WINDOW_RADIUS, 'native and CSS radii should stay in sync');

const rects = roundedWindowRects(shape.width, shape.height, shape.radius);
assert.ok(rects.length >= WINDOW_RADIUS * 2, 'rounded corners should use scanline rectangles');
for (const rect of rects) {
  assert.ok(Number.isInteger(rect.x) && Number.isInteger(rect.y), 'rect coordinates should be integers');
  assert.ok(rect.width >= 1 && rect.height >= 1, 'rects should not be empty');
  assert.ok(rect.x >= 0 && rect.x + rect.width <= shape.width, 'rects should stay inside the window width');
  assert.ok(rect.y >= 0 && rect.y + rect.height <= shape.height, 'rects should stay inside the window height');
}
assert.ok(rects[0].x > 0, 'the first corner scanline should be inset');
assert.ok(rects[0].width < shape.width, 'the first corner scanline should not span the whole width');
assert.ok(
  rects.some((rect) => rect.x === 0 && rect.width === shape.width),
  'the middle of the window should be full width'
);

console.log('window-shape.test.js: ALL CHECKS PASSED');
