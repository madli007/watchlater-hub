// Generates the PWA icons (no dependencies): indigo rounded square with a white "play" triangle
// and a small "later" clock dot. Run: node apps/web/scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OUT = new URL('../public/', import.meta.url);
const BG = [79, 70, 229];
const FG = [255, 255, 255];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function png(size, { maskable }) {
  const ss = 4; // supersampling for smooth edges
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const radius = maskable ? 0 : size * 0.22;
  const inset = maskable ? 0.2 : 0.1; // maskable icons keep content inside the safe zone
  // Play triangle (slightly right of centre for optical balance)
  const s = size * (1 - 2 * inset);
  const cx = size / 2 + s * 0.04;
  const cy = size / 2;
  const h = s * 0.5;
  const ax = cx - h * 0.45, ay = cy - h / 2;
  const bx = cx - h * 0.45, by = cy + h / 2;
  const qx = cx + h * 0.55, qy = cy;
  const sign = (px, py, x1, y1, x2, y2) => (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
  const inTri = (px, py) => {
    const d1 = sign(px, py, ax, ay, bx, by);
    const d2 = sign(px, py, bx, by, qx, qy);
    const d3 = sign(px, py, qx, qy, ax, ay);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  };
  const inRounded = (px, py) => {
    if (radius === 0) return true;
    const rx = Math.max(radius - px, 0, px - (size - radius));
    const ry = Math.max(radius - py, 0, py - (size - radius));
    return rx * rx + ry * ry <= radius * radius;
  };
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss, py = y + (sy + 0.5) / ss;
          if (inRounded(px, py)) {
            bg++;
            if (inTri(px, py)) fg++;
          }
        }
      const n = ss * ss;
      const a = bg / n, f = bg ? fg / bg : 0;
      const o = row + 1 + x * 4;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
      raw[o + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync(new URL('pwa-192.png', OUT), png(192, { maskable: false }));
writeFileSync(new URL('pwa-512.png', OUT), png(512, { maskable: false }));
writeFileSync(new URL('pwa-maskable-512.png', OUT), png(512, { maskable: true }));
writeFileSync(new URL('apple-touch-icon.png', OUT), png(180, { maskable: true }));
writeFileSync(
  new URL('favicon.svg', OUT),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="rgb(${BG})"/><path d="M26 20 L45 32 L26 44 Z" fill="#fff" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>\n`,
);
console.log('icons written');
