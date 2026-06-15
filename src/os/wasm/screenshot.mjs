// Render a PNG screenshot of a ROM, headless under Node.
//
//   node src/os/wasm/screenshot.mjs <rom-file> <out.png> [frames]
//
// Reuses the same WASM boot path as headless-test.mjs: it boots the ROM,
// taps the Reset switch to start games that need it, runs a couple of seconds
// of frames, then writes the final video frame to a PNG. The frame is
// nearest-neighbour upscaled to the emulator's display aspect ratio (2600
// pixels are non-square) so the proportions match what you see on screen.
//
// No external deps — PNG is encoded here (zlib is built into Node).

import createStellaModule from '../../../web/stella.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const romPath = process.argv[2];
const outPath = process.argv[3];
const FRAMES  = Number(process.argv[4] || 240);
if (!romPath || !outPath) {
  console.error('usage: node screenshot.mjs <rom> <out.png> [frames]');
  process.exit(2);
}

const rom = readFileSync(romPath);
const M = await createStellaModule();
const c = (n, r, a) => M.cwrap(n, r, a);
const loadRom     = c('stella_load_rom', 'number', ['number', 'number']);
const runFrame    = c('stella_run_frame', null, []);
const frameBuffer = c('stella_frame_buffer', 'number', []);
const frameWidth  = c('stella_frame_width', 'number', []);
const frameHeight = c('stella_frame_height', 'number', []);
const aspect      = c('stella_aspect', 'number', []);
const setInput    = c('stella_set_input', null, ['number', 'number']);

const ptr = M._malloc(rom.length);
M.HEAPU8.set(rom, ptr);
const ok = loadRom(ptr, rom.length);
M._free(ptr);
if (!ok) { console.error('FAIL: stella_load_rom returned 0'); process.exit(1); }

setInput(11, 1);                              // press Reset (action 11)
for (let i = 0; i < FRAMES; i++) {
  if (i === 5) setInput(11, 0);              // release it
  runFrame();
}

const w = frameWidth(), h = frameHeight();
const src = new Uint8Array(M.HEAPU8.buffer, frameBuffer(), w * h * 4);

// Upscale to the display aspect with crisp integer block scaling.
const sy = 2;
const sx = Math.max(1, Math.round(aspect() * h * sy / w));
const outW = w * sx, outH = h * sy;
const rgb = Buffer.alloc(outH * (1 + outW * 3));   // PNG rows: 1 filter byte + RGB
for (let oy = 0; oy < outH; oy++) {
  const rowStart = oy * (1 + outW * 3);
  rgb[rowStart] = 0;                                // filter: none
  const sRow = (oy / sy | 0) * w * 4;
  for (let ox = 0; ox < outW; ox++) {
    const s = sRow + (ox / sx | 0) * 4;
    const d = rowStart + 1 + ox * 3;
    rgb[d] = src[s]; rgb[d + 1] = src[s + 1]; rgb[d + 2] = src[s + 2];
  }
}

// --- minimal PNG encoder (8-bit RGB) ---
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(outW, 0); ihdr.writeUInt32BE(outH, 4);
ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;  // 8-bit, RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(rgb, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(outPath, png);
console.log(`Wrote ${outPath}: ${outW}x${outH} (from ${w}x${h}, aspect ${aspect().toFixed(3)}), ${png.length} bytes`);
