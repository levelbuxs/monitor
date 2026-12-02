// Draws the Driftwatch droplet and writes assets/tray.png (64x64 RGBA).
// Dependency-free: plain pixel math plus a minimal PNG encoder.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 64;
const SS = 4; // supersampling per axis for smooth edges

const CIRCLE = { x: 32, y: 39, r: 19 };
const TRIANGLE = [
  { x: 32, y: 3 },
  { x: 9, y: 43 },
  { x: 55, y: 43 },
];

function inTriangle(px, py) {
  const [a, b, c] = TRIANGLE;
  const d1 = (px - b.x) * (a.y - b.y) - (a.x - b.x) * (py - b.y);
  const d2 = (px - c.x) * (b.y - c.y) - (b.x - c.x) * (py - c.y);
  const d3 = (px - a.x) * (c.y - a.y) - (c.x - a.x) * (py - a.y);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inCircle(px, py) {
  const dx = px - CIRCLE.x;
  const dy = py - CIRCLE.y;
  return dx * dx + dy * dy <= CIRCLE.r * CIRCLE.r;
}

function coverage(x, y) {
  let hits = 0;
  for (let sy = 0; sy < SS; sy++) {
    for (let sx = 0; sx < SS; sx++) {
      const px = x + (sx + 0.5) / SS;
      const py = y + (sy + 0.5) / SS;
      if (inCircle(px, py) || inTriangle(px, py)) hits++;
    }
  }
  return hits / (SS * SS);
}

function colorAt(y) {
  const t = Math.min(1, Math.max(0, (y - 4) / 50));
  return {
    r: Math.round(59 + (99 - 59) * t),
    g: Math.round(130 + (102 - 130) * t),
    b: Math.round(246 + (241 - 246) * t),
  };
}

function crcTable() {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
}

const TABLE = crcTable();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ buffer[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const alpha = coverage(x, y);
      const offset = (y * SIZE + x) * 4;
      if (alpha === 0) continue;
      const color = colorAt(y);
      rgba[offset] = color.r;
      rgba[offset + 1] = color.g;
      rgba[offset + 2] = color.b;
      rgba[offset + 3] = Math.round(alpha * 255);
    }
  }

  const outPath = path.join(__dirname, '..', 'assets', 'tray.png');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, encodePng(SIZE, SIZE, rgba));
  console.log('Wrote ' + outPath + ' (' + SIZE + 'x' + SIZE + ')');
}

main();
