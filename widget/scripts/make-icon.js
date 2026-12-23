'use strict';
// Draws the app and tray icons from Potluck's own pixel icon (../public/icon.svg). Run: npm run icon
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const svg = fs.readFileSync(path.join(root, '..', 'public', 'icon.svg'), 'utf8');
const N = 16;

// The icon is made only of rectangles: <path fill="#rrggbb" d="Mx yhWvHhWz…">
const grid = Array.from({ length: N * N }, () => null);
for (const [, fill, d] of svg.matchAll(/fill="#(\w+)" d="([^"]+)"/g)) {
  const hex = fill.length === 3 ? [...fill].map((c) => c + c).join('') : fill;
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  for (const [, x, y, w, h] of d.matchAll(/M(\d+) (\d+)h(\d+)v(\d+)/g))
    for (let j = +y; j < +y + +h; j++) for (let i = +x; i < +x + +w; i++) grid[j * N + i] = rgb;
}
const sea = String(grid[0]);

function render(size, { silhouette = false } = {}) {
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const c = grid[Math.floor((y * N) / size) * N + Math.floor((x * N) / size)];
      // macOS colours menu-bar icons itself, so those are only a shape.
      px.set(silhouette ? [0, 0, 0, String(c) === sea ? 0 : 255] : [...c, 255], (y * size + x) * 4);
    }
  return px;
}

function crc32(buf) {
  let crc = ~0;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
function chunk(type, body) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = (rel, size, options) => {
  fs.writeFileSync(path.join(root, rel), png(size, render(size, options)));
  console.log('Wrote', rel);
};
out('assets/icon.png', 512);
out('build/icon.png', 1024);
out('assets/tray.png', 32);
out('assets/trayTemplate.png', 16, { silhouette: true });
out('assets/trayTemplate@2x.png', 32, { silhouette: true });
