# Stella in the browser — Atari 2600, in WebAssembly

[![License: GPL v2](https://img.shields.io/badge/License-GPL%20v2-blue.svg)](License.txt)

A WebAssembly port of [**Stella**](https://stella-emu.github.io/), the venerable
Atari 2600 VCS emulator. It runs entirely in the browser — video on a
`<canvas>`, sound through the Web Audio API, input from keyboard, gamepad,
pointer/touch — and ships as a drop-in `<stella-emulator>` web component you can
embed in any page with two lines of HTML. **ROMs never leave the browser.**

### ▶ [**Play it live → jmckalex.org/software/Stella/**](https://jmckalex.org/software/Stella/)

[![Oystron running in the browser](web/oystron-demo.png)](https://jmckalex.org/software/Stella/)

> *Above: the homebrew game **Oystron** running in the emulator.* GitHub renders
> this README as static markdown and strips out scripts, so the emulator can't
> run *inside* this page — click the screenshot (or the link above) to play it
> live, or [embed it yourself](#drop-it-into-your-own-page) in seconds.

---

## What this is

Stella already abstracts its platform layer behind a `MediaFactory` and ships a
non-SDL **libretro** backend. This port **reuses that emulation core unmodified**
and only swaps in a small Emscripten glue layer (`src/os/wasm/wasm_main.cxx`) as
the frontend — so it tracks upstream Stella rather than forking the core.

A few things that make it pleasant to host and embed:

- **Single-threaded** — the build omits `-pthread`, so it needs **no**
  `SharedArrayBuffer` and **no** cross-origin-isolation (COOP/COEP) headers. It
  runs from any plain static host.
- **Zero dependencies on the page** — one ES module. ZIP cartridges are
  unpacked in-browser with the native `DecompressionStream`.
- **Scoped input** — the component captures the keyboard only while focused, so
  several emulators can coexist on one page.
- **Mobile-ready** — on-screen D-pad / fire and an iPod-style circular paddle
  wheel appear automatically on touch devices.

## Drop it into your own page

The entire emulator is one custom element. Include the module and add the tag:

```html
<script type="module" src="stella-element.js"></script>

<!-- auto-load a ROM and play -->
<stella-emulator src="oystron.bin" controls></stella-emulator>

<!-- or just the screen + toolbar; user loads their own .a26/.bin/.zip -->
<stella-emulator controls></stella-emulator>
```

Common attributes: `src`, `controls`, `bare` (screen only), `muted`,
`crop`/`crop-left`/`crop-right`/`crop-top`/`crop-bottom` (trim overscan so games
fill the frame "as seen on TV"), `touch`, `lefty`, `dpad-sensitivity`, `width`.
With `controls`, the toolbar's **⚙** button opens a settings panel with live
crop sliders that are **remembered per cartridge** in the browser. Methods
include `loadURL()`, `play()`, `pause()`, `gameReset()`, `powerCycle()`, and
`forceControllers()`; it emits `stella-ready` / `stella-load` / `stella-error`.
Full reference: **[web/stella-emulator.md](web/stella-emulator.md)**.

## Try it locally

A built `web/` directory is included (the bundled demo ROM, **Oystron**, is
freeware — see [Credits](#credits--license)). Serve it over HTTP (ES modules and
`AudioWorklet` won't load from `file://`):

```sh
cd web
python3 -m http.server 8000
# then open:
#   http://localhost:8000/oystron.html   ← plays Oystron out of the box
#   http://localhost:8000/index.html     ← full app: load your own ROM
#   http://localhost:8000/example.html   ← minimal <stella-emulator> demo
```

## Controls

| | |
|---|---|
| **Joystick (P1)** | Arrow keys to move, `Space` to fire |
| **Joystick (P2)** | `W`/`A`/`S`/`D`, `F` to fire |
| **Paddles** (auto-detected) | move the mouse/trackpad over the screen to rotate the dial; click to fire |
| **Select / Reset / Color** | `F1` / `F2` (or `Enter`) / `F3` |
| **Gamepad** | D-pad / left stick + face buttons; Start = Reset, Back = Select |

Most games begin on the **Reset** switch (`Enter` or the on-screen button), not a
power cycle.

## Building

You need the [Emscripten SDK](https://emscripten.org/) (tested with **emcc
6.0.0**). With `em++` on your `PATH` (or `EMSDK` pointing at a checkout):

```sh
./src/os/wasm/build.sh            # release build → web/stella.js + web/stella.wasm
DEBUG=1 ./src/os/wasm/build.sh    # add -sASSERTIONS for debugging
```

The build reuses the libretro source manifest, so it stays in lock-step with
upstream. Headless tests:

```sh
node src/os/wasm/headless-test.mjs <rom>   # boots a ROM, checks video + audio
node src/os/wasm/input-test.mjs   <rom>    # checks keyboard/paddle reach the hardware
```

More detail on architecture, design decisions, and gotchas:
**[web/README.md](web/README.md)** and **[HANDOVER.md](HANDOVER.md)**.

## Credits & license

- **Stella** © the Stella Team — [stella-emu/stella](https://github.com/stella-emu/stella),
  released under the **GNU GPL v2** ([License.txt](License.txt)). This port is
  GPL v2 as well. It is an independent browser frontend and is **not** an
  official Stella project; please don't file browser-port issues on the upstream
  tracker.
- **Oystron** (bundled demo) © 1997 **Piero Cavina** — freeware, freely
  distributable provided it ships with its documentation, which it does
  ([web/oystron.txt](web/oystron.txt)). Not part of Stella; included only as a
  playable, legally-redistributable demo. Please do **not** add copyrighted
  commercial ROMs to this repository.
