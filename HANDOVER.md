# Handover — Stella WebAssembly / browser port

**Status: complete and working.** This document hands over a WebAssembly port of
the Stella Atari 2600 emulator that runs in any modern browser — canvas video,
Web Audio sound, and keyboard / pointer / gamepad input — plus a drop-in
`<stella-emulator>` custom element, documentation, and tests.

Last updated: 2026-06-13.

---

## 1. What was built

The upstream Stella 7.0 source is unchanged except for **one small, guarded
edit** (see §6). Everything else is additive:

| Area | Files | Notes |
|---|---|---|
| C++ Emscripten glue | `src/os/wasm/wasm_main.cxx` | Replaces libretro's `libretro.cxx`; drives `StellaLIBRETRO`, exposes a C ABI |
| Build | `src/os/wasm/build.sh` | Incremental `em++` build; source list auto-synced from libretro's `Makefile.common` |
| Tests | `src/os/wasm/headless-test.mjs`, `src/os/wasm/input-test.mjs` | Node smoke tests (video/audio, input-to-hardware) |
| Web app | `web/index.html`, `web/app.js`, `web/stella-audio-worklet.js` | Full-page emulator UI |
| Custom element | `web/stella-element.js`, `web/example.html` | `<stella-emulator>` drop-in component + demo |
| Touch controls | `web/touch-controls.js` | On-screen D-pad/paddle-wheel + fire for mobile |
| Docs | `web/stella-emulator.md`, `web/stella-emulator.html`, `web/README.md` | Component docs (markdown + standalone HTML) |
| Build output (generated) | `web/stella.js`, `web/stella.wasm` | Committed so `web/` is directly deployable |

---

## 2. How it works (architecture)

Stella already abstracts its platform layer behind a `MediaFactory`, and ships a
non-SDL **libretro** backend (`src/os/libretro/`) that produces a raw pixel
buffer, an audio sample queue, and accepts injected input events. This port
**reuses that backend wholesale** (compiled with `-D__LIB_RETRO__`) and only
swaps the frontend:

```
Browser:  index.html / app.js / stella-audio-worklet.js   (or <stella-emulator>)
            canvas ◀ RGBA frame      Web Audio ◀ resampled PCM     input ▶ actions
                         │  cwrap (C ABI)
          src/os/wasm/wasm_main.cxx        ← the only new "frontend"
                         │
          src/os/libretro/StellaLIBRETRO + FB/Sound/EventHandler/FSNode LIBRETRO
                         │
          Stella core: emucore/, common/, tia/   (unchanged)
```

`wasm_main.cxx` adds only: XRGB8888→RGBA conversion, a stable integer input API
(so JS never touches the `Event::Type` enum), controller queries, and debug
read-backs for the tests.

---

## 3. Build

Requires the Emscripten SDK.

- emsdk is installed at **`/Users/jalex/Downloads/emsdk`** (outside the repo).
  `build.sh` sources it automatically, or set `EMSDK` to an emsdk checkout.

```sh
# from the repo root
./src/os/wasm/build.sh            # release build (default)
DEBUG=1 ./src/os/wasm/build.sh    # adds -sASSERTIONS for debugging
```

- Objects are cached in `build/wasm/` (gitignored). First build compiles ~148
  TUs (a few minutes); later builds recompile only what changed.
- After changing compiler flags/includes in `build.sh`, `rm -rf build/wasm` to
  force a clean rebuild.
- Output: `web/stella.js` + `web/stella.wasm`.

---

## 4. Run

Serve `web/` over HTTP (ES modules + AudioWorklet do not work from `file://`):

```sh
cd web && python3 -m http.server 8000
```

- Full app: <http://localhost:8000/>
- Component demo: <http://localhost:8000/example.html>
- Rendered docs: <http://localhost:8000/stella-emulator.html>

Load a `.a26` / `.bin` / `.zip` (zips are extracted in-browser). Click the
screen to focus, then play. **Most games start with the on-screen “Reset
(start)” button, or `Enter` / `F2`.**

No COOP/COEP headers are required (the build is single-threaded), so it deploys
to any static host.

---

## 5. Test

```sh
node src/os/wasm/headless-test.mjs <rom>   # boots a ROM, asserts video+audio
node src/os/wasm/input-test.mjs   <rom>    # asserts keyboard/paddle reach the hardware
```

Browser behaviour was verified throughout with headless Chrome
(`--headless=new --dump-dom`/`--screenshot`). Verified across NTSC, PAL, 32K
bankswitched, and ARM/DPC+ (Champ Games) cartridges.

Test ROMs: `test/roms/profile/*.bin` in-repo; zipped ROMs in `~/Downloads`
(e.g. `pitfall.zip`). ROMs are **not** committed.

---

## 6. Key design decisions & gotchas

- **Single-threaded (no `-pthread`).** Avoids `SharedArrayBuffer` and
  cross-origin-isolation headers, so it runs on any static host. The core only
  spawns threads in paths the libretro driver never enters — except
  `TimerManager`, which is lazily threaded.
- **`TimerManager` change (one of two upstream edits).** `src/common/TimerManager.{hxx,cxx}`
  gained an `#if defined(__EMSCRIPTEN__)` path: no worker thread is started;
  instead `serviceTimers()` is pumped once per frame from `wasm_main.cxx`.
  Guarded, so other ports are unaffected.
- **Cartridge switching (the other upstream edit).** `StellaLIBRETRO` cached the
  TIA-surface pointer in `render_surface` and only fetched it when null, but
  `destroy()` never cleared it — so loading a 2nd ROM rendered from the freed
  old surface (garbled). Fixed by nulling `render_surface`/`render_width`/
  `render_height` in `StellaLIBRETRO::destroy()` (a latent libretro bug too).
- **Filesystem = MEMFS (do NOT use `-sFILESYSTEM=0`).** `FSNodeLIBRETRO::exists()`
  always returns true, so the core probes optional files (`.pro`, palette,
  nvram); they must fail *cleanly* (a missing-file `ifstream`), which needs a
  real (empty) in-memory FS.
- **Audio resampler must keep `resamplePos >= 0`** (`app.js _pumpAudio`). A
  negative carry indexed `src[-2]` → `NaN` at every chunk boundary → constant
  static/hum. Fixed.
- **Don't queue audio while the `AudioContext` is suspended** (`_pumpAudio`
  guards on `state === 'running'`). On autoplay-blocked autoload (a ROM loaded
  via `src=` with no user gesture) the context starts suspended; pumping anyway
  fills the worklet ring with a ~0.5s backlog that never drains once resumed →
  a permanent audio delay. A `statechange→running` listener also flushes the
  ring (`_flushAudio`) so playback always resumes in sync.
- **Console switches start games.** Most games begin on the `ConsoleReset`
  *switch*, not a power-cycle. The UI exposes separate SELECT / “Reset (start)”
  / Power buttons (`gameReset()`/`select()`/`powerCycle()`), plus `Enter`=Reset
  (browsers swallow F-keys).
- **Paddles are pointer-driven.** Pointer X over the canvas → analog dial
  (−32768..32767); a keyboard can't model rotation speed. Auto-enabled via
  `stella_uses_paddles()`.
- **Canvas sizing is viewport-bounded.** `app.js` sets `--stella-ar` (display
  aspect); `index.html` caps width by `calc((100vh - 200px) * var(--stella-ar))`
  so tall games (e.g. Demon Attack) are fully visible without fullscreen. The
  game wrapper must be `flex-shrink:0` and `body` `min-height:100vh` (not
  `height:100%`), or the flex column squashes the game and `overflow:hidden`
  clips it. Fullscreen sizes the canvas by `min(100vw, calc(100vh * --stella-ar))`
  (plain `width:auto` falls back to the tiny native backing size).
- **Overscan / authentic borders (per-side crop).** Games output black margins
  that real CRTs overscanned off-screen, and *every cartridge frames its picture
  differently* (Pitfall: 8px left; Kaboom!: 8px left **and** right; plus top/
  bottom blanking), so a one-size crop can't work. `stella_set_crop(l,r,t,b)`
  trims each side independently (source-frame px); `convertFrame()` offsets by
  l/t and shrinks by l+r / t+b; `stella_aspect()` derives the ratio from the
  cropped vs full dimensions. The full-page app has a **⚙ Crop…** settings panel
  (4 live sliders) that remembers a crop **per cartridge** (keyed by the ROM's
  MD5 from `stella_rom_md5()`) plus a resettable global default, in
  `localStorage`. The component exposes a programmatic API — `el.setCrop(rect|
  bool)`, `el.resetCrop()`, `el.crop`, `el.romMD5` — and `crop` /
  `crop-left/right/top/bottom` attributes.
- **Template-literal gotcha.** The element's big `TEMPLATE` is a JS template
  literal — never put backticks in comments inside it (silently closes the
  literal; `node --check` tolerates it, browsers throw).

---

## 7. Known limitations / deferred

- **No persistence.** SaveKey/AtariVox EEPROM, high scores, and save-states use
  MEMFS and are lost on reload. A future enhancement could persist them via
  Emscripten `IDBFS` (IndexedDB).
- **PlusROM networking disabled** (`HTTP_LIB_SUPPORT` not defined) — PlusROM
  high-score uploads won't work in-browser; the carts otherwise run.
- **Save-state API exists in the core but isn't wired to the UI.**
- **Second paddle / 2-player paddle** isn't pointer-mapped (only paddle 0).
- **Paddle direction** maps pointer-left → one dial end; flip in `app.js`
  `_pointerPaddle` if a game feels inverted.
- **One harmless console line per load:** `File open/read error` (the `.pro`
  probe described in §6); cosmetic.
- **On-screen touch controls** (`web/touch-controls.js`) provide a D-pad+fire
  (joysticks) / iPod-style circular spin-wheel+fire (paddles), auto-shown on
  touch devices and in both the app and the component (`touch` attribute). The
  movement control is on the right by default (Fire left); `setLefty(true)` /
  the `lefty` attribute flips it. D-pad dead-zone is tunable via
  `dpad-sensitivity` (0–1, default 0.7) / `setDpadSensitivity()`. The wheel is
  relative angular (≈0.75 turn = full dial, `PADDLE_SENS`); only paddle 0 is
  mapped. No on-screen Select/Reset (use the toolbar) and no 2nd-fire/booster
  button yet.

---

## 8. Suggested next steps

1. **Persistent saves** via `IDBFS` (mount at the nvram/save path; `FS.syncfs`).
2. **Save-state UI** — the core already supports it (`Serializer`/`StateManager`).
3. **Touch-control polish** — on-screen Select/Reset, a second fire/booster
   button, and an absolute-position paddle option (see `web/touch-controls.js`).
4. **Settings UI** — palette, TV filter, phosphor, region, stereo are all
   exposed in the C ABI (`stella_set_*`) but only partly surfaced.
5. **Controller-remap UI** (keymap is in `app.js DEFAULT_KEYMAP`).
6. **Host config** — serve `stella.wasm` gzipped/brotli + `application/wasm`.

---

## 9. File inventory (this port)

New:
```
src/os/wasm/wasm_main.cxx         C++ Emscripten glue / C ABI
src/os/wasm/build.sh              build script
src/os/wasm/headless-test.mjs     node: video/audio smoke test
src/os/wasm/input-test.mjs        node: input-to-hardware test
web/index.html                    full-page app
web/app.js                        Stella driver class
web/stella-audio-worklet.js       audio ring-buffer worklet
web/touch-controls.js             on-screen touch controls (mobile)
web/stella-element.js             <stella-emulator> custom element
web/example.html                  component demo (with live event log)
web/stella-emulator.md            component documentation (markdown)
web/stella-emulator.html          component documentation (standalone HTML)
web/README.md                     web/ overview
web/stella.js, web/stella.wasm    generated build output
HANDOVER.md                       this file
```

Modified (upstream):
```
src/common/TimerManager.hxx       + serviceTimers() declaration (__EMSCRIPTEN__)
src/common/TimerManager.cxx       + thread-free Emscripten timer path
src/os/libretro/StellaLIBRETRO.cxx  reset cached video pointers in destroy()
                                    (fixes garbled cartridge switching)
```

---

## 10. C ABI quick reference (`wasm_main.cxx`)

Exported `stella_*` functions (see `EXPORTED_FUNCTIONS` in `build.sh`):
`load_rom`, `run_frame`, `reset`, `video_ready`, `frame_buffer`,
`frame_width`/`frame_height`, `aspect`, `fps`, `is_ntsc`, `audio_buffer`,
`audio_samples`, `sample_rate`, `set_input`, `set_paddle`, `set_console_format`,
`set_stereo`, `set_filter`, `set_phosphor`, `set_crop` (l,r,t,b), `uses_paddles`,
`rom_md5`, `force_controllers`, and debug read-backs `debug_pin` /
`debug_paddle` / `debug_swchb`.

Input action codes (the JS↔C contract) live in `StellaInputAction`
(`wasm_main.cxx`) mirrored by `Input` in `web/app.js`.
