// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a dark gradient, a flat TV on
// its stand showing a sunset with a volume bar, and a network link to a small
// house. Plain Node (zlib), no dependency. Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));
/** Antialiased coverage of a signed distance (negative inside). */
const inside = (distance) => Math.min(1, Math.max(0, 0.5 - distance));

/** Signed distance to a rounded rectangle centred on (cx, cy). */
function roundRect(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - halfW + radius;
  const qy = Math.abs(y - cy) - halfH + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/** Distance to the segment (ax, ay)-(bx, by). */
function segment(x, y, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

const DARK = [10, 10, 18];
const DEEP = [40, 22, 30];
const BEZEL = [22, 22, 26];
const BEZEL_EDGE = [80, 80, 90];
const SKY_TOP = [255, 120, 90];
const SKY_LOW = [70, 40, 120];
const SUN = [255, 210, 120];
const HILL = [30, 20, 50];
const STAND = [60, 60, 68];
const LED = [255, 80, 70];
const LINK = [255, 180, 160];

const SCREEN = { cx: 360, cy: 230, w: 250, h: 145 };

function pixel(x, y) {
  let color = mix(DARK, DEEP, (x / WIDTH) * 0.5 + (y / HEIGHT) * 0.5);
  // Soft shadow under the stand.
  const shadow = Math.hypot((x - SCREEN.cx) / 200, (y - 440) / 12);
  color = mix(color, [0, 0, 0], (1 - shadow) * 0.7);
  // The stand: a neck and a foot.
  color = mix(color, STAND, inside(roundRect(x, y, 360, 400, 14, 24, 3)));
  color = mix(color, STAND, inside(roundRect(x, y, 360, 428, 90, 7, 6)));
  // The thin bezel and the screen: a sunset over hills.
  const frame = roundRect(x, y, SCREEN.cx, SCREEN.cy, SCREEN.w + 10, SCREEN.h + 10, 8);
  color = mix(color, BEZEL_EDGE, inside(frame));
  color = mix(color, BEZEL, inside(frame + 2));
  const screen = roundRect(x, y, SCREEN.cx, SCREEN.cy, SCREEN.w, SCREEN.h, 2);
  if (screen < 1) {
    const t = (y - (SCREEN.cy - SCREEN.h)) / (2 * SCREEN.h);
    let picture = mix(SKY_TOP, SKY_LOW, t * 1.3);
    picture = mix(picture, SUN, inside(Math.hypot(x - 430, y - 250) - 48));
    const hill = 300 + 28 * Math.sin((x - 110) / 70) + 12 * Math.sin((x - 110) / 23);
    picture = mix(picture, HILL, inside(hill - y));
    // A volume bar at the bottom of the picture.
    picture = mix(picture, [240, 240, 250], inside(roundRect(x, y, 230, 345, 90, 5, 4)) * 0.9);
    picture = mix(picture, [90, 90, 100], inside(roundRect(x, y, 300, 345, 20, 5, 4)) * 0.9);
    color = mix(color, picture, inside(screen));
  }
  // The power led under the screen.
  color = mix(color, LED, inside(Math.hypot(x - 360, y - 382) - 3));
  // A dotted network link to a small house, bottom right.
  const link = segment(x, y, 640, 330, 700, 420);
  const along = Math.hypot(x - 640, y - 330) % 22;
  color = mix(color, LINK, inside(link - 3) * (along < 12 ? 0.9 : 0));
  const roof = Math.max(segment(x, y, 670, 440, 700, 412), 0) - 4;
  const roof2 = segment(x, y, 700, 412, 730, 440) - 4;
  color = mix(color, LINK, Math.max(inside(roof), inside(roof2)));
  color = mix(color, LINK, inside(roundRect(x, y, 700, 462, 24, 20, 3)));
  color = mix(color, DEEP, inside(roundRect(x, y, 700, 468, 8, 14, 2)));
  return color;
}

const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
