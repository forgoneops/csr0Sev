import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const size = 32;
const pixels = Buffer.alloc(size * size * 4);
for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
  const corner = !(x >= 27 && y < 5);
  const mark = x >= 9 && x < 24 && y >= 7 && y < 25 && (x < 13 || y < 11 || y > 20 || x > 19);
  const rgba = !corner ? [0, 0, 0, 0] : mark ? [255, 255, 255, 255] : [23, 91, 69, 255];
  pixels.set(rgba, (y * size + x) * 4);
}
const raw = Buffer.alloc((size * 4 + 1) * size);
for (let y = 0; y < size; y++) pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(name, data) {
  const type = Buffer.from(name), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  let checksum = 0xffffffff;
  for (const byte of Buffer.concat([type, data])) checksum = crcTable[(checksum ^ byte) & 255] ^ (checksum >>> 8);
  crc.writeUInt32BE((checksum ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, type, data, crc]);
}
const header = Buffer.alloc(13);
header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
mkdirSync(new URL("./src-tauri/icons", import.meta.url), { recursive: true });
writeFileSync(new URL("./src-tauri/icons/icon.png", import.meta.url), png);
// tauri-build on Windows embeds icons/icon.ico as the exe resource and fails without it.
// One PNG-compressed entry (valid ICO since Vista): 6-byte header + 16-byte directory entry.
const ico = Buffer.alloc(22);
ico.writeUInt16LE(0, 0); ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4);
ico[6] = size; ico[7] = size; ico[8] = 0; ico[9] = 0;
ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14); ico.writeUInt32LE(22, 18);
writeFileSync(new URL("./src-tauri/icons/icon.ico", import.meta.url), Buffer.concat([ico, png]));
