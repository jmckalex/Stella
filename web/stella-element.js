// <stella-emulator> — a drop-in custom element for the Stella Atari 2600 core.
//
// Usage (just include this module; everything else is co-located and resolved
// relative to it, so it works wherever you host the files):
//
//   <script type="module" src="path/to/stella-element.js"></script>
//   <stella-emulator src="games/pitfall.bin"></stella-emulator>
//   <stella-emulator controls></stella-emulator>   <!-- with a load/file UI -->
//
// Attributes:
//   src       URL of a ROM (.a26/.bin/.rom/.zip) to fetch and run
//   controls  show the built-in toolbar (Load / Pause / Reset / Fullscreen / Mute)
//   bare      render only the screen (no toolbar, no overlay hint)
//   muted     start with audio muted
//   width     CSS width of the screen (default 100%)
//
// Methods:  loadURL(url), loadROM(Uint8Array|ArrayBuffer), play(), pause(),
//           reset(), forceControllers(left,right);  property: .stella
//
// Input is scoped to the element: it grabs the keyboard only while focused
// (click it), so multiple emulators can live on one page. Paddle games are
// auto-detected and driven by moving the pointer over the screen.

import { Stella } from './app.js';
import { TouchControls } from './touch-controls.js';

const TEMPLATE = `
  <style>
    :host {
      display: inline-block;
      width: var(--stella-width, 100%);
      max-width: 100%;
      font-family: system-ui, sans-serif;
      /* Override from the host page with the --stella-accent CSS variable. */
      --accent: var(--stella-accent, #e8821e);
    }
    .wrap {
      position: relative;
      background: #000;
      border-radius: 8px;
      overflow: hidden;
      outline: none;
      line-height: 0;
    }
    :host(:focus-within) .wrap { box-shadow: 0 0 0 2px var(--accent); }
    canvas {
      display: block; width: 100%; height: auto;
      image-rendering: pixelated; background: #000;
      aspect-ratio: 4 / 3;
    }
    /* Fullscreen: scale up preserving aspect, bounded by both dimensions
       (width:auto would fall back to the tiny native backing-store size). */
    .wrap:fullscreen {
      display: flex; align-items: center; justify-content: center; background: #000;
    }
    .wrap:fullscreen canvas {
      width: min(100vw, calc(100vh * var(--stella-ar, 1.333)));
      height: auto;
    }
    .overlay {
      position: absolute; inset: 0; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 8px;
      color: #cfd3da; background: rgba(0,0,0,.55); text-align: center;
      font-size: 14px; line-height: 1.4; padding: 16px; cursor: pointer;
    }
    .overlay[hidden] { display: none; }
    .overlay b { color: #fff; font-size: 16px; }
    .bar {
      display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
      justify-content: center;          /* centre the toolbar under the screen */
      padding: 8px; background: #1e2129;
    }
    .bar[hidden] { display: none; }
    button, label.file {
      background: #2a2e38; color: #e8e8ea; border: 1px solid #3a4150;
      border-radius: 6px; padding: 6px 10px; font-size: 13px; cursor: pointer; line-height: 1;
    }
    button:hover, label.file:hover { border-color: var(--accent); }
    label.file input { display: none; }
    /* status sits on its own centred line below the buttons */
    .status { color: #9aa0ad; font-size: 12px; flex-basis: 100%; text-align: center; }
    .status:empty { display: none; }
    .dragover { outline: 2px dashed var(--accent); outline-offset: -6px; }
  </style>
  <div class="wrap" part="screen" tabindex="0">
    <canvas></canvas>
    <div class="overlay"><b>Atari 2600</b><span class="hint">Click to load a ROM</span></div>
  </div>
  <div class="bar" part="controls" hidden>
    <label class="file">📂 Load<input type="file" accept=".a26,.bin,.rom,.zip"></label>
    <button class="pause">⏸ Pause</button>
    <button class="select" title="Console Select switch">Select</button>
    <button class="gamereset" title="Console Reset switch — starts most games">▶ Reset</button>
    <button class="power" title="Power-cycle">⟲</button>
    <button class="fs">⛶</button>
    <button class="mute">🔊</button>
    <span class="status"></span>
  </div>
`;

class StellaEmulator extends HTMLElement {
  static get observedAttributes() { return ['src']; }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = TEMPLATE;
    this._wrap = this.shadowRoot.querySelector('.wrap');
    this._canvas = this.shadowRoot.querySelector('canvas');
    this._overlay = this.shadowRoot.querySelector('.overlay');
    this._hint = this.shadowRoot.querySelector('.hint');
    this._bar = this.shadowRoot.querySelector('.bar');
    this._statusEl = this.shadowRoot.querySelector('.status');
    this._ready = null;
    this.stella = null;
  }

  async connectedCallback() {
    if (this._connected) return;
    this._connected = true;

    if (this.hasAttribute('width'))
      this.style.setProperty('--stella-width', this.getAttribute('width'));
    if (this.hasAttribute('bare')) { this._overlay.hidden = true; }
    if (this.hasAttribute('controls')) this._bar.hidden = false;

    this.stella = new Stella(this._canvas, this._statusEl);
    // Keyboard is scoped to the focusable wrapper; paddles use the canvas.
    this.stella.bindKeyboard(this._wrap);
    this.stella.bindPointer(this._canvas);
    if (this.hasAttribute('muted')) this.stella.muted = true;

    // On-screen touch controls (just below the screen). `touch` attribute:
    // auto (default, show on touch devices) | on | off.
    this._touch = new TouchControls(this.stella);
    this._wrap.insertAdjacentElement('afterend', this._touch.el);
    const t = this.getAttribute('touch');
    this._touch.setVisible(t === 'on' ? true : t === 'off' ? false : 'auto');
    if (this.hasAttribute('lefty')) this._touch.setLefty(true);   // movement control on the left
    if (this.hasAttribute('dpad-sensitivity'))
      this._touch.setDpadSensitivity(parseFloat(this.getAttribute('dpad-sensitivity')));

    this._wireUI();

    this._ready = this.stella.init();
    await this._ready;
    this._applyCropAttrs();
    this._emit('stella-ready');

    const src = this.getAttribute('src');
    if (src) this.loadURL(src);
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  // Overscan crop from attributes: `crop` (boolean = classic 8px left) and/or
  // per-side `crop-left` / `crop-right` / `crop-top` / `crop-bottom` (pixels).
  _applyCropAttrs() {
    const sides = ['left', 'right', 'top', 'bottom'];
    const hasAny = this.hasAttribute('crop') || sides.some(s => this.hasAttribute('crop-' + s));
    if (!hasAny) return;
    const base = this.hasAttribute('crop') ? { left: 8, right: 0, top: 0, bottom: 0 }
                                           : { left: 0, right: 0, top: 0, bottom: 0 };
    const rect = {};
    for (const s of sides) {
      const v = parseInt(this.getAttribute('crop-' + s), 10);
      rect[s] = Number.isFinite(v) ? v : base[s];
    }
    this.stella.setCropRect(rect);
  }

  disconnectedCallback() { if (this.stella) this.stella.destroy(); }

  attributeChangedCallback(name, oldV, newV) {
    if (name === 'src' && newV && this._ready) this._ready.then(() => this.loadURL(newV));
  }

  // ---- public API --------------------------------------------------------
  async loadURL(url) {
    await this._ready;
    this._setHint('Loading…');
    const name = url.split('/').pop();
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const ok = await this.stella.loadFile(await resp.arrayBuffer(), name);
      this._afterLoad(ok, name);
      return ok;
    } catch (e) {
      this._setHint('Failed to load ROM');
      this._emit('stella-error', { message: String(e.message || e) });
      return false;
    }
  }

  async loadROM(data, name = 'rom') {
    await this._ready;
    const buf = data instanceof Uint8Array ? data.buffer : data;
    const ok = await this.stella.loadFile(buf, name);
    this._afterLoad(ok, name);
    return ok;
  }

  play() { this.stella?.start(); this._resumeAudio(); this._syncPause(); }
  pause() { this.stella?.pause(); this._syncPause(); }
  select() { this.stella?.select(); }            // Console Select switch
  gameReset() { this.stella?.gameReset(); }      // Console Reset switch (starts games)
  powerCycle() { this.stella?.powerCycle(); }    // cold reset of the machine
  reset() { this.powerCycle(); }                 // back-compat
  forceControllers(l, r) { this.stella?.forceControllers(l, r); }

  // ---- crop (overscan) API ----------------------------------------------
  // Current crop as {left,right,top,bottom} (source-frame pixels).
  get crop() { return { ...(this.stella?.cropRect ?? { left: 0, right: 0, top: 0, bottom: 0 }) }; }
  // Set the crop: pass a partial {left,right,top,bottom}, or a boolean
  // (true = the classic 8px-left preset, false = none).
  setCrop(v) {
    if (typeof v === 'boolean') this.stella?.setCrop(v);
    else this.stella?.setCropRect(v || {});
  }
  resetCrop() { this.stella?.setCropRect({ left: 0, right: 0, top: 0, bottom: 0 }); }
  // The loaded cartridge's MD5 (stable per-ROM id).
  get romMD5() { return this.stella?.romMD5 ?? ''; }

  // On-screen D-pad responsiveness: 0..1 (higher = registers sooner).
  setDpadSensitivity(s) { this._touch?.setDpadSensitivity(s); }
  setLefty(on) { this._touch?.setLefty(on); }

  // ---- internals ---------------------------------------------------------
  _afterLoad(ok, name) {
    if (!ok) {
      this._setHint('Could not load ROM');
      this._emit('stella-error', { message: 'Could not load ROM', name });
      return;
    }
    this._overlay.hidden = true;
    this._resumeAudio();
    this._wrap.focus();
    this._syncPause();
    this._touch?.update();   // D-pad vs paddle wheel for this game
    this._emit('stella-load', { name, paddles: this.stella.usesPaddles });
  }

  _setHint(t) { if (this._hint) this._hint.textContent = t; this._overlay.hidden = false; }
  _resumeAudio() { if (this.stella?.audioCtx?.state === 'suspended') this.stella.audioCtx.resume(); }
  _syncPause() {
    const b = this.shadowRoot.querySelector('.pause');
    if (b) b.textContent = this.stella?.running ? '⏸ Pause' : '▶ Resume';
  }

  _wireUI() {
    const $ = (s) => this.shadowRoot.querySelector(s);
    const openFile = (file) => file && file.arrayBuffer().then(b => this.loadROM(new Uint8Array(b), file.name));

    // Resume audio + focus on first interaction (autoplay-policy gesture).
    this._wrap.addEventListener('pointerdown', () => { this._resumeAudio(); this._wrap.focus(); });
    this._overlay.addEventListener('click', () => {
      if (!this.stella?.loaded) $('input[type=file]')?.click();
    });

    $('input[type=file]')?.addEventListener('change', (e) => openFile(e.target.files[0]));
    $('.pause')?.addEventListener('click', () => { this.stella?.togglePause(); this._syncPause(); });
    $('.select')?.addEventListener('click', () => this.select());
    $('.gamereset')?.addEventListener('click', () => this.gameReset());
    $('.power')?.addEventListener('click', () => this.powerCycle());
    $('.fs')?.addEventListener('click', () => this._wrap.requestFullscreen?.());
    $('.mute')?.addEventListener('click', (e) => {
      const m = !this.stella.muted; this.stella.setMuted(m); e.target.textContent = m ? '🔇' : '🔊';
    });

    // Drag & drop onto the screen.
    ['dragenter', 'dragover'].forEach(ev => this._wrap.addEventListener(ev, (e) => {
      e.preventDefault(); this._wrap.classList.add('dragover');
    }));
    ['dragleave', 'drop'].forEach(ev => this._wrap.addEventListener(ev, (e) => {
      e.preventDefault(); this._wrap.classList.remove('dragover');
    }));
    this._wrap.addEventListener('drop', (e) => openFile(e.dataTransfer?.files?.[0]));
  }
}

customElements.define('stella-emulator', StellaEmulator);
export { StellaEmulator };
