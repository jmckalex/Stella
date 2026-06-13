// Headless smoke test for the Stella WASM build, run under Node.
//
//   node src/os/wasm/headless-test.mjs <rom-file>
//
// Loads the built module, boots a ROM, runs ~2 seconds of frames and asserts
// that video frames are produced (with non-black pixels) and audio samples
// flow.  Exits non-zero on failure so it can gate CI / the build script.

import createStellaModule from '../../../web/stella.js';
import { readFileSync } from 'node:fs';

const romPath = process.argv[2];
if (!romPath) { console.error('usage: node headless-test.mjs <rom>'); process.exit(2); }

const rom = readFileSync(romPath);
console.log(`ROM: ${romPath} (${rom.length} bytes)`);

const M = await createStellaModule();
const c = (n, r, a) => M.cwrap(n, r, a);
const loadRom = c('stella_load_rom', 'number', ['number', 'number']);
const runFrame = c('stella_run_frame', null, []);
const videoReady = c('stella_video_ready', 'number', []);
const frameBuffer = c('stella_frame_buffer', 'number', []);
const frameWidth = c('stella_frame_width', 'number', []);
const frameHeight = c('stella_frame_height', 'number', []);
const aspect = c('stella_aspect', 'number', []);
const fps = c('stella_fps', 'number', []);
const isNtsc = c('stella_is_ntsc', 'number', []);
const audioSamples = c('stella_audio_samples', 'number', []);
const sampleRate = c('stella_sample_rate', 'number', []);
const setInput = c('stella_set_input', null, ['number', 'number']);

const ptr = M._malloc(rom.length);
M.HEAPU8.set(rom, ptr);
const ok = loadRom(ptr, rom.length);
M._free(ptr);
if (!ok) { console.error('FAIL: stella_load_rom returned 0'); process.exit(1); }

console.log(`Booted: ${isNtsc() ? 'NTSC' : 'PAL'} @ ${fps()}Hz, audio ${sampleRate().toFixed(1)}Hz`);

// Press RESET (Game Reset, action 11) briefly to start games that need it.
setInput(11, 1);

let videoFrames = 0, audioTotal = 0, maxNonBlack = 0, lastW = 0, lastH = 0;
const FRAMES = 150;
for (let i = 0; i < FRAMES; i++) {
  if (i === 5) setInput(11, 0);   // release reset
  runFrame();
  audioTotal += audioSamples();
  if (videoReady()) {
    videoFrames++;
    const w = frameWidth(), h = frameHeight();
    lastW = w; lastH = h;
    const view = new Uint8Array(M.HEAPU8.buffer, frameBuffer(), w * h * 4);
    let nonBlack = 0;
    for (let p = 0; p < view.length; p += 4) {
      if (view[p] | view[p + 1] | view[p + 2]) nonBlack++;
    }
    if (nonBlack > maxNonBlack) maxNonBlack = nonBlack;
  }
}

console.log(`Ran ${FRAMES} frames: ${videoFrames} video frames, last size ${lastW}x${lastH}, aspect ${aspect().toFixed(3)}`);
console.log(`Max non-black pixels in a frame: ${maxNonBlack}`);
console.log(`Total audio sample-frames: ${audioTotal}`);

let failed = false;
const check = (cond, msg) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}: ${msg}`); if (!cond) failed = true; };
check(videoFrames > 100, 'produced ~1 video frame per emulated frame');
check(lastW >= 100 && lastH >= 100, 'frame dimensions are sane');
check(maxNonBlack > 1000, 'rendered visible (non-black) graphics');
check(audioTotal > 1000, 'produced audio samples');

console.log(failed ? '\nRESULT: FAILED' : '\nRESULT: PASSED');
process.exit(failed ? 1 : 0);
