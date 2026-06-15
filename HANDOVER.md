# Handover — Stella WebAssembly / browser port

**Status: complete and working.** This document hands over a WebAssembly port of
the Stella Atari 2600 emulator that runs in any modern browser — canvas video,
Web Audio sound, and keyboard / pointer / gamepad input — plus a drop-in
`<stella-emulator>` custom element, documentation, and tests.

Last updated: 2026-06-15.

**New since the last handover:** live deployment to a static host (§7), a
permissively-licensed demo ROM so the project can ship something playable
without bundling copyrighted carts (§7), the emsdk toolchain relocated to a
global install (§3), and a publishing/upstreaming guide for taking this to
GitHub and the Stella project (§12).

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

Requires the Emscripten SDK (currently emcc **6.0.0**).

- emsdk is installed at **`~/Applications/emsdk`** and is now on `PATH` globally
  (sourced from `~/.zprofile`), so `em++`/`emcc` are available in any fresh
  terminal — no manual sourcing needed.
- If `em++` is *not* on `PATH`, `build.sh` auto-discovers an emsdk checkout,
  trying `$EMSDK` → `~/Applications/emsdk` → `../emsdk` (sibling of the repo).
  Set `EMSDK` to override.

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
  cropped vs full dimensions. **Both** the full-page app *and* the
  `<stella-emulator>` component (with `controls`) have a **⚙** settings panel
  (4 live sliders) that remembers a crop **per cartridge** (keyed by the ROM's
  MD5 from `stella_rom_md5()`) plus a resettable global default, in
  `localStorage`. The two share the same keys (`stella.crop.rom.<md5>`,
  `stella.crop.global`) so adjustments carry across both. The component also
  exposes a programmatic API — `el.setCrop(rect|bool)`, `el.resetCrop()`,
  `el.crop`, `el.romMD5` — and `crop` / `crop-left/right/top/bottom` attributes.
  Effective-crop precedence in the component: per-ROM saved → host attributes →
  global default → none.
- **Keyboard `preventDefault` must run on auto-repeat too** (`app.js`
  `bindKeyboard`). The keydown handler must `preventDefault()` on *every* keydown
  for a key it owns, **including OS auto-repeat events** (fired while a key is
  held) — only the *input* is sent once (on the non-repeat press). An earlier
  `if (!e.repeat && handle(...))` short-circuit skipped `preventDefault` on
  repeats, so holding Arrow/Space scrolled the page.
- **Focus ring must match the keyboard scope** (`stella-element.js`). The toolbar
  buttons are siblings of `.wrap` (where the keyboard listener lives), so a
  `:host(:focus-within)` ring lit up even when a button was focused — but keys
  don't reach the game from there. Fixed: the ring is `.wrap:focus` (honest), and
  clicking any toolbar button hands focus back to `.wrap` so play resumes without
  a second click.
- **Template-literal gotcha.** The element's big `TEMPLATE` is a JS template
  literal — never put backticks in comments inside it (silently closes the
  literal; `node --check` tolerates it, browsers throw).

---

## 7. Deployment & demo ROM

The build is a pile of static files (no server-side code, no special headers),
so deploying is just copying `web/` to any static host.

- **Live demo.** A copy is deployed to
  <https://jmckalex.org/software/Stella/>. The deploy lives outside this repo at
  `~/Sites/jmckalex/software/Stella/` (a plain working copy, not git) with a
  `Makefile` that rsyncs over SSH:
  ```sh
  make            # dry run — preview what would upload (default target)
  make sync       # upload
  make sync ARGS=--delete   # also prune remote files removed locally
  ```
  `--chmod=D755,F644` forces web-safe permissions on the server; `Makefile` and
  `.DS_Store` are excluded. **Do not run `make sync` without being asked.**
- **MIME types matter.** The host must serve `.wasm` as `application/wasm` and
  `.js`/`.mjs` as `text/javascript`; verified live (200s, correct types). If a
  host mislabels `.wasm`, instantiation falls back to a slow path or fails.
- **Demo ROM (publishable).** Copyrighted carts (Pitfall!, Kaboom!, …) **must
  not** be committed or redistributed. For a playable out-of-the-box demo,
  **Pipes 2600** is bundled on the live site — it's an original homebrew released
  under the **MIT license** (`pipe2600.bin` + `pipe2600-LICENSE.txt`). It's a
  paddle/joystick puzzle game and is safe to publish. (The live page currently
  auto-loads Pitfall for the author's own use; for the public repo/site, point
  the demo at the MIT ROM — see §12.)

---

## 8. Known limitations / deferred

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

## 9. Suggested next steps

1. **Persistent saves** via `IDBFS` (mount at the nvram/save path; `FS.syncfs`).
2. **Save-state UI** — the core already supports it (`Serializer`/`StateManager`).
3. **Touch-control polish** — on-screen Select/Reset, a second fire/booster
   button, and an absolute-position paddle option (see `web/touch-controls.js`).
4. **More settings UI** — the component's **⚙** panel now covers overscan crop
   (per-ROM, persisted in `localStorage`); palette, TV filter, phosphor, region
   and stereo are exposed in the C ABI (`stella_set_*`) but not yet surfaced.
5. **Controller-remap UI** (keymap is in `app.js DEFAULT_KEYMAP`).
6. **Host config** — serve `stella.wasm` gzipped/brotli + `application/wasm`.

---

## 10. File inventory (this port)

New:
```
src/os/wasm/wasm_main.cxx         C++ Emscripten glue / C ABI
src/os/wasm/build.sh              build script
src/os/wasm/headless-test.mjs     node: video/audio smoke test
src/os/wasm/input-test.mjs        node: input-to-hardware test
src/os/wasm/screenshot.mjs        node: render a ROM frame to PNG (headless)
web/index.html                    full-page app
web/app.js                        Stella driver class
web/stella-audio-worklet.js       audio ring-buffer worklet
web/touch-controls.js             on-screen touch controls (mobile)
web/stella-element.js             <stella-emulator> custom element (incl. ⚙ crop panel)
web/example.html                  component demo (with live event log)
web/oystron.html                  bundled playable demo page (Oystron)
web/oystron.bin, web/oystron.txt  Oystron ROM (freeware) + its required docs/license
web/oystron-demo.png              README screenshot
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

## 11. C ABI quick reference (`wasm_main.cxx`)

Exported `stella_*` functions (see `EXPORTED_FUNCTIONS` in `build.sh`):
`load_rom`, `run_frame`, `reset`, `video_ready`, `frame_buffer`,
`frame_width`/`frame_height`, `aspect`, `fps`, `is_ntsc`, `audio_buffer`,
`audio_samples`, `sample_rate`, `set_input`, `set_paddle`, `set_console_format`,
`set_stereo`, `set_filter`, `set_phosphor`, `set_crop` (l,r,t,b), `uses_paddles`,
`rom_md5`, `force_controllers`, and debug read-backs `debug_pin` /
`debug_paddle` / `debug_swchb`.

Input action codes (the JS↔C contract) live in `StellaInputAction`
(`wasm_main.cxx`) mirrored by `Input` in `web/app.js`.

---

## 12. Publishing to GitHub & upstreaming to Stella

The goal: push this to GitHub and share it with the Stella project. The work is
in good shape for that — here's the state and the checklist.

### License & redistribution — already clean
- This repo is a fork of **Stella, GPLv2** (`License.txt`, `Copyright.txt`).
  The port is all GPLv2-compatible additions, so the whole thing can be
  published as-is under GPLv2. Keep the existing license/copyright files.
- **No copyrighted ROMs are tracked** — verified: `test/roms/` is gitignored and
  `git ls-files` shows zero `.bin`/`.a26`/`.zip`. Keep it that way. The only ROM
  safe to commit/ship is the **MIT-licensed Pipes 2600** (`pipe2600.bin` +
  `pipe2600-LICENSE.txt`); include its license file alongside it.
- Credit Champ Games etc. only as *test targets* — do not bundle their carts.

### Repo state
- Branch **`main`**, **no git remote yet** (this is a fresh local repo, not a
  GitHub clone of upstream Stella).
- **2 uncommitted changes** from the toolchain move: `src/os/wasm/build.sh`
  (emsdk auto-discovery) and `web/README.md` (build docs). Commit these before
  pushing.
- History is a clean series of feature commits (crop, touch controls, audio
  fixes, …). Note the repo was `git init`'d locally on 2026-06-13 over a
  pristine Stella 7.0 tree — it is **not** connected to upstream Stella's git
  history, so a PR to Stella should be assembled from the diff (below), not a
  branch push.

### Before the first public push
1. **Commit the 2 pending files.**
2. **Point the demo at the MIT ROM** (not a copyrighted cart): set
   `web/example.html` / any landing page to auto-load `pipe2600.bin`, and copy
   `pipe2600.bin` + `pipe2600-LICENSE.txt` into `web/`. (The author's private
   site can keep auto-loading Pitfall; the public repo should not.)
3. **Scrub personal absolute paths** if you'd rather not publish them — this
   `HANDOVER.md` mentions `~/Applications/emsdk`, `~/Sites/...`, and
   `jmckalex.org`. Harmless, but consider whether HANDOVER.md belongs in the
   public repo at all (it's a working doc; `web/README.md` is the user-facing
   one). Easiest: add `HANDOVER.md` to `.gitignore`, or keep it — your call.
4. **Add a top-level `README`** (or symlink/point to `web/README.md`) framing it
   as "Stella, in the browser (WebAssembly)" with the live-demo link and a
   screenshot/GIF. This is what the Stella maintainers will see first.
5. `gh repo create` (public), `git push -u origin main`.

### Sharing with the Stella project
Two cleanly separable contributions — keep them distinct when you reach out:

- **(a) Two small core fixes worth a real PR upstream.** These are not
  WASM-specific and stand on their own merit:
  - `StellaLIBRETRO::destroy()` not clearing the cached `render_surface` /
    `render_width` / `render_height` — a latent **libretro bug** (garbled video
    after loading a second ROM). Good standalone PR.
  - `TimerManager` gaining a thread-free, pump-from-the-frame path under
    `__EMSCRIPTEN__` (`serviceTimers()`), fully guarded so no other platform is
    affected. Frame this as "enables single-threaded/Emscripten builds."
- **(b) The browser frontend itself** (`src/os/wasm/` + `web/`). This is larger
  and more opinionated; the maintainers may prefer it as a companion repo or a
  `contrib/` addition rather than core. Best opened as a discussion/issue first
  ("WebAssembly port — interested in hosting it?") linking the live demo, rather
  than a giant unsolicited PR.
- Stella dev channels: the **GitHub repo `stella-emu/stella`** (issues /
  discussions) and the AtariAge Stella thread. Lead with the live demo URL — a
  working link does more than a diff.

### Build reproducibility for outside contributors
`build.sh` derives its source list from `src/os/libretro/Makefile.common`, so it
tracks upstream automatically. A contributor only needs emsdk on `PATH` (or
`$EMSDK` set) and `./src/os/wasm/build.sh`. Worth stating the tested toolchain
(emcc 6.0.0) in the README so version drift is diagnosable.
