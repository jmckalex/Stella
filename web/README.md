# Stella — WebAssembly port

This directory contains a browser front end for [Stella](https://stella-emu.github.io/),
the Atari 2600 VCS emulator, compiled to WebAssembly with
[Emscripten](https://emscripten.org/). It renders to a `<canvas>`, plays audio
through the Web Audio API, and takes input from the keyboard and gamepads —
all running entirely client-side (ROMs are never uploaded anywhere).

## How it works

The 2600 emulation core is **reused unmodified**. Stella already abstracts its
platform layer behind a `MediaFactory`, and ships a non-SDL **libretro**
backend (`src/os/libretro/`) that produces a raw pixel buffer, an audio sample
queue, and accepts injected input events. This port compiles that same backend
(`-D__LIB_RETRO__`) and simply swaps libretro's frontend (`libretro.cxx`) for a
small Emscripten glue layer:

```
┌─────────────────────────────────────────────────────────────┐
│ Browser (index.html + app.js + stella-audio-worklet.js)     │
│   canvas ◀── RGBA frame      Web Audio ◀── resampled PCM     │
│   keyboard / gamepad ──▶ logical input codes                │
└───────────────▲───────────────────────┬─────────────────────┘
                │  cwrap (C ABI)         │
┌───────────────┴───────────────────────▼─────────────────────┐
│ src/os/wasm/wasm_main.cxx   (Emscripten glue)               │
│   • XRGB8888 → RGBA conversion                               │
│   • logical input → Event::Type                             │
│   • drives StellaLIBRETRO one frame at a time               │
├──────────────────────────────────────────────────────────────┤
│ src/os/libretro/StellaLIBRETRO + libretro backend            │
│   (FBBackendLIBRETRO, SoundLIBRETRO, EventHandlerLIBRETRO…)  │
├──────────────────────────────────────────────────────────────┤
│ Stella core: emucore/, common/, tia/ … (unchanged)          │
└──────────────────────────────────────────────────────────────┘
```

Notable design points:

- **Single-threaded.** The build deliberately omits `-pthread`, so the page
  needs **no** `SharedArrayBuffer` and **no** cross-origin-isolation
  (COOP/COEP) headers — it works from any plain static host (or `file://`
  caveats aside, any simple HTTP server). The core only spawns threads in code
  paths the libretro driver never enters (`OSystem::mainLoop`,
  multi-threaded NTSC filtering, lazy timers), so nothing spawns at runtime.
- **Audio resampling** is done on the main thread (where the emulator's exact
  output rate, ~31.4 kHz, is known) and fed to a tiny ring-buffer
  `AudioWorklet` that plays at the hardware rate.
- **ZIP ROMs** are extracted in-browser using the native `DecompressionStream`,
  so zipped cartridges work without any JS library.

## Building

You need the Emscripten SDK. If `em++` isn't already on your `PATH`, the script
sources an emsdk checkout automatically — it looks at `$EMSDK`, then
`~/Applications/emsdk`, then `../emsdk` relative to the repo root. Set the
`EMSDK` environment variable to override.

```sh
# from the repo root
./src/os/wasm/build.sh
```

This compiles the libretro source manifest (kept automatically in sync with
`src/os/libretro/Makefile.common`) plus `wasm_main.cxx`, and emits:

```
web/stella.js     # ES-module loader (Emscripten)
web/stella.wasm   # the emulator
```

## Running

Serve this `web/` directory over HTTP (ES modules and `AudioWorklet` won't load
from `file://`):

```sh
cd web
python3 -m http.server 8000
# open http://localhost:8000/
```

Then **Load ROM** (or drag-and-drop) a `.a26`, `.bin`, or `.zip` cartridge.

## Drop-in custom element

For embedding in any page, use the `<stella-emulator>` web component — include
one module and drop in the tag (all assets resolve relative to the module, so
it works wherever you host the files):

```html
<script type="module" src="stella-element.js"></script>

<!-- with the built-in toolbar (load / pause / reset / fullscreen / mute) -->
<stella-emulator controls></stella-emulator>

<!-- or auto-load a ROM by URL -->
<stella-emulator src="games/yourgame.bin" width="400px"></stella-emulator>
```

Attributes: `src`, `controls`, `bare` (screen only), `muted`, `crop` /
`crop-left` / `crop-right` / `crop-top` / `crop-bottom` (trim overscan so games
fill the frame "as seen on TV"; each cartridge differs), `touch` (on-screen
controls for mobile: D-pad+fire or circular paddle wheel, auto by game; movement
on the right), `lefty` (movement on the left), `dpad-sensitivity` (0–1 D-pad
responsiveness), `width`.
Methods: `loadURL(url)`, `loadROM(bytes)`, `play()`, `pause()`, `select()`,
`gameReset()`, `powerCycle()`, `setCrop(rect|bool)`, `resetCrop()`,
`forceControllers(left, right)`; properties `crop`, `romMD5`.
Events: `stella-ready`, `stella-load`, `stella-error`.

With `controls`, the toolbar's **⚙** button opens a settings panel with live
overscan-crop sliders; adjustments are remembered **per cartridge** in the
browser (localStorage), shared with the full-page app.

Input is scoped to the element (it captures the keyboard only while focused),
so multiple emulators can coexist on one page.

📖 **Full component documentation: [stella-emulator.md](stella-emulator.md)** —
attributes, methods, events, styling (`::part`/CSS vars), framework usage, and
troubleshooting. See `example.html` for a live demo.

## Controls

The control scheme adapts to the cartridge's controller (auto-detected):

| | |
|---|---|
| **Joystick — Player 1** | Arrow keys to move, `Space` to fire |
| **Joystick — Player 2** | `W`/`A`/`S`/`D` to move, `F` to fire |
| **Paddles** | move the **mouse / trackpad** over the screen to rotate the dial, click to fire — this models a paddle's analog rotation far better than keys (paddle games are auto-detected) |
| **Select** | `F1` |
| **Reset** (game start) | `F2` |
| **Color / B-W** | `F3` |
| **Difficulty L / R** | `F4` / `F5` |
| **Gamepad** | D-pad / left stick + face buttons; Start = Reset, Back = Select (left stick X drives the paddle for paddle games) |

## Files

| File | Role |
|---|---|
| `index.html` | Full-page app shell, UI, DOM wiring |
| `example.html` | Minimal `<stella-emulator>` drop-in demo |
| `oystron.html` | Bundled playable demo (Oystron — freeware) |
| `stella-element.js` | `<stella-emulator>` custom element (Shadow DOM) |
| `app.js` | `Stella` class: module load, run loop, canvas blit, audio, input, ZIP |
| `stella-audio-worklet.js` | Ring-buffer `AudioWorklet` processor |
| `touch-controls.js` | On-screen touch controls (D-pad / paddle wheel) for mobile |
| `stella.js`, `stella.wasm` | Emscripten build output (generated) |
| `../src/os/wasm/wasm_main.cxx` | C++ Emscripten glue / C ABI |
| `../src/os/wasm/build.sh` | Build script |
| `../src/os/wasm/headless-test.mjs` | Node smoke test (boots a ROM headless) |
| `../src/os/wasm/input-test.mjs` | Node test asserting keyboard/paddle reach the hardware |
| `../src/os/wasm/screenshot.mjs` | Node: render a ROM frame to PNG (headless) |

## Testing

Headless smoke test — boots a ROM under Node and checks that video frames with
visible graphics and audio samples are produced:

```sh
node src/os/wasm/headless-test.mjs path/to/rom.bin
```

Input test — injects keyboard and paddle input and reads the emulated
controller pins/resistance back to prove the input plumbing:

```sh
node src/os/wasm/input-test.mjs path/to/rom.bin
```
