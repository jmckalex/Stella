// Verifies that keyboard (joystick + fire) and pointer (paddle) input actually
// reaches the emulated Atari hardware, by reading controller pins/resistance
// straight from the core after injecting input.
//
//   node src/os/wasm/input-test.mjs <rom>

import createStellaModule from '../../../web/stella.js';
import { readFileSync } from 'node:fs';

const rom = readFileSync(process.argv[2]);
const M = await createStellaModule();
const c = (n, r, a) => M.cwrap(n, r, a);
const loadRom = c('stella_load_rom', 'number', ['number', 'number']);
const runFrame = c('stella_run_frame', null, []);
const setInput = c('stella_set_input', null, ['number', 'number']);
const setPaddle = c('stella_set_paddle', null, ['number', 'number']);
const usesPaddles = c('stella_uses_paddles', 'number', []);
const forceControllers = c('stella_force_controllers', null, ['string', 'string']);
const debugPin = c('stella_debug_pin', 'number', ['number', 'number']);
const debugPaddle = c('stella_debug_paddle', 'number', ['number']);

const ptr = M._malloc(rom.length);
M.HEAPU8.set(rom, ptr);
if (!loadRom(ptr, rom.length)) { console.error('load failed'); process.exit(1); }
M._free(ptr);

let failed = false;
const check = (cond, msg) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}: ${msg}`); if (!cond) failed = true; };

// --- Keyboard as joystick (action code -> pin index) ----------------------
// Input actions: UP=0 DOWN=1 LEFT=2 RIGHT=3 FIRE=4 ; pins: Up0 Down1 Left2 Right3 Fire4
console.log('Keyboard → joystick (left/P1), reading emulated controller pins:');
const dirs = [['Up', 0, 0], ['Down', 1, 1], ['Left', 2, 2], ['Right', 3, 3], ['Fire (Space)', 4, 4]];
for (const [name, action, pin] of dirs) {
  setInput(action, 1); runFrame();               // press
  const pressed = debugPin(0, pin);
  setInput(action, 0); runFrame();               // release
  const released = debugPin(0, pin);
  check(pressed === 0 && released === 1, `${name}: pin low when pressed, high when released (got ${pressed}/${released})`);
}

// --- Pointer as paddle ----------------------------------------------------
// Force paddles so we can exercise the analog path without a paddle ROM.
console.log('\nPointer → paddle (forcing PADDLES controller):');
forceControllers('PADDLES', 'PADDLES');
check(usesPaddles() === 1, `controller reports paddles (uses_paddles=${usesPaddles()})`);

// Sweep the analog value (as a pointer X would) and read the dial resistance.
const samples = [];
for (const v of [-32000, -16000, 0, 16000, 32000]) {
  setPaddle(0, v);
  for (let i = 0; i < 4; i++) runFrame();        // let the dial settle
  samples.push(debugPaddle(0));
}
console.log('  resistances across sweep:', samples.join(', '));
const monotonic = samples.every((r, i) => i === 0 || r >= samples[i - 1]) ||
                  samples.every((r, i) => i === 0 || r <= samples[i - 1]);
check(samples[0] !== samples[samples.length - 1], 'paddle resistance changes as pointer position changes');
check(monotonic, 'paddle resistance tracks pointer position monotonically');

// Paddle fire (pointer button / space) -> paddle A fire pin (Four = index 3).
setInput(4, 1); runFrame(); const pf = debugPin(0, 3);
setInput(4, 0); runFrame(); const pr = debugPin(0, 3);
check(pf === 0 && pr === 1, `paddle fire: pin low when pressed, high when released (got ${pf}/${pr})`);

console.log(failed ? '\nRESULT: FAILED' : '\nRESULT: PASSED');
process.exit(failed ? 1 : 0);
