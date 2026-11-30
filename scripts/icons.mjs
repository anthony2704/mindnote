// Generate our own small bookmark icon; no build tool or downloaded assets.
import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, bytes) {
  const tag = Buffer.from(type);
  const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, bytes])));
  return Buffer.concat([size, tag, bytes, crc]);
}
function pixel(x, y) {
  const outside = (x < 0.22 && y < 0.22 && Math.hypot(x - .22, y - .22) > .19) ||
    (x > .78 && y < .22 && Math.hypot(x - .78, y - .22) > .19) ||
    (x < .22 && y > .78 && Math.hypot(x - .22, y - .78) > .19) ||
    (x > .78 && y > .78 && Math.hypot(x - .78, y - .78) > .19);
  if (outside) return [0, 0, 0, 0];
  const bookmark = x > .29 && x < .71 && y > .21 && y < .79 && (y < .65 || Math.abs(x - .5) > (y - .65) * 1.5);
  const line = (y > .34 && y < .395 || y > .46 && y < .515) && x > .38 && x < .62;
  if (line) return [40, 92, 69, 255];
  return bookmark ? [240, 241, 208, 255] : [40, 92, 69, 255];
}
await mkdir(`${root}/icons`, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const sum = [0, 0, 0, 0];
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const color = pixel((x + (sx + .5) / 4) / size, (y + (sy + .5) / 4) / size);
      color.forEach((v, c) => sum[c] += v);
    }
    const offset = y * (1 + size * 4) + 1 + x * 4;
    sum.forEach((v, c) => raw[offset + c] = Math.round(v / 16));
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  await writeFile(`${root}/icons/icon${size}.png`, png);
}
console.log('Created 4 MindNote icons.');
