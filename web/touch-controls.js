// On-screen touch controls for the Stella WASM port, so games are playable on
// phones/tablets. Auto-switches layout by controller type:
//   • joystick games -> an 8-way thumb D-pad + a fire button
//   • paddle games   -> a horizontal swipe "wheel" (spin to aim) + a fire button
//
// Self-contained: it builds its own DOM and a class-scoped <style>, so appending
// `tc.el` works in light DOM (the full-page app) or a shadow root (the custom
// element). Uses Pointer Events with per-control pointer capture, so holding a
// direction while tapping fire works (independent touches). Shown automatically
// on coarse-pointer (touch) devices.

import { Input } from './app.js';

const STYLE = `
.stella-touch {
  width: 100%; max-width: 760px; margin: 10px auto 0; box-sizing: border-box;
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 8px 4px; touch-action: none; user-select: none; -webkit-user-select: none;
}
.stella-touch[hidden] { display: none; }
.st-pad {
  position: relative; width: 132px; height: 132px; flex: 0 0 auto;
  border-radius: 50%; background: #1e2129; border: 1px solid #333845;
  touch-action: none;
}
.st-pad::before, .st-pad::after {
  content: ""; position: absolute; background: #333845;
}
.st-pad::before { left: 50%; top: 12%; width: 2px; height: 76%; transform: translateX(-50%); }
.st-pad::after  { top: 50%; left: 12%; height: 2px; width: 76%; transform: translateY(-50%); }
.st-knob {
  position: absolute; left: 50%; top: 50%; width: 52px; height: 52px;
  margin: -26px 0 0 -26px; border-radius: 50%;
  background: #3a4150; border: 1px solid #4a5160; transition: background .1s;
}
.st-pad.active .st-knob { background: var(--stella-accent, #e8821e); }
.st-wheel {
  position: relative; flex: 1 1 auto; height: 64px; border-radius: 32px;
  background: #1e2129; border: 1px solid #333845; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  color: #9aa0ad; font: 13px system-ui, sans-serif; touch-action: none;
}
.st-wheel-marker {
  position: absolute; top: 4px; bottom: 4px; width: 40px; margin-left: -20px;
  border-radius: 20px; background: #3a4150; left: 50%;
}
.st-wheel.active .st-wheel-marker { background: var(--stella-accent, #e8821e); }
.st-wheel span { position: relative; pointer-events: none; }
.st-fire {
  flex: 0 0 auto; width: 92px; height: 92px; border-radius: 50%;
  background: #b3402a; border: 2px solid #d4593f; color: #fff;
  font: 600 16px system-ui, sans-serif; letter-spacing: .5px;
  touch-action: none; cursor: pointer;
}
.st-fire.active { background: var(--stella-accent, #e8821e); border-color: var(--stella-accent, #e8821e); }
`;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class TouchControls {
  constructor(stella) {
    this.stella = stella;
    this.mode = 'joystick';
    this.paddleValue = 0;
    this.visible = 'auto';

    this.el = document.createElement('div');
    this.el.className = 'stella-touch';
    const style = document.createElement('style');
    style.textContent = STYLE;
    this.el.appendChild(style);

    this._buildJoystick();
    this._buildPaddle();
    this.setMode('joystick');
    this.setVisible('auto');
  }

  // ---- layout ------------------------------------------------------------
  _buildJoystick() {
    this.pad = el('div', 'st-pad');
    this.knob = el('div', 'st-knob');
    this.pad.appendChild(this.knob);
    this.joyFire = el('button', 'st-fire', 'FIRE');
    this.joyRow = [this.pad, this.joyFire];
    for (const n of this.joyRow) this.el.appendChild(n);

    bindPress(this.joyFire, on => this._fire(on));

    const onMove = (e) => this._padMove(e);
    this.pad.addEventListener('pointerdown', (e) => {
      this._padId = e.pointerId; try { this.pad.setPointerCapture(e.pointerId); } catch {}
      this.pad.classList.add('active'); onMove(e); e.preventDefault();
    });
    this.pad.addEventListener('pointermove', (e) => {
      if (e.pointerId === this._padId) { onMove(e); e.preventDefault(); }
    });
    const end = (e) => {
      if (e.pointerId !== this._padId) return;
      this._padId = null; this.pad.classList.remove('active');
      this.knob.style.transform = '';
      for (const a of [Input.P0_UP, Input.P0_DOWN, Input.P0_LEFT, Input.P0_RIGHT])
        this.stella.input(a, 0);
    };
    this.pad.addEventListener('pointerup', end);
    this.pad.addEventListener('pointercancel', end);
  }

  _buildPaddle() {
    this.wheel = el('div', 'st-wheel');
    this.marker = el('div', 'st-wheel-marker');
    this.wheel.appendChild(this.marker);
    this.wheel.appendChild(el('span', '', '◀  spin to aim  ▶'));
    this.padFire = el('button', 'st-fire', 'FIRE');
    this.paddleRow = [this.wheel, this.padFire];
    for (const n of this.paddleRow) this.el.appendChild(n);

    bindPress(this.padFire, on => this._fire(on));

    this.wheel.addEventListener('pointerdown', (e) => {
      this._wheelId = e.pointerId; try { this.wheel.setPointerCapture(e.pointerId); } catch {}
      this._wheelX = e.clientX; this.wheel.classList.add('active'); e.preventDefault();
    });
    this.wheel.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this._wheelId) return;
      const w = this.wheel.getBoundingClientRect().width || 1;
      // Relative swipe: one wheel-width drag ≈ the full paddle range; lift and
      // re-drag to keep spinning. Captures "speed of rotation" like a real dial.
      this.paddleValue = clamp(this.paddleValue + (e.clientX - this._wheelX) * (65535 / w), -32767, 32767);
      this._wheelX = e.clientX;
      this.stella.paddle(0, Math.round(this.paddleValue));
      this._updateMarker();
      e.preventDefault();
    });
    const end = (e) => {
      if (e.pointerId !== this._wheelId) return;
      this._wheelId = null; this.wheel.classList.remove('active');
    };
    this.wheel.addEventListener('pointerup', end);
    this.wheel.addEventListener('pointercancel', end);
  }

  _updateMarker() {
    const w = this.wheel.getBoundingClientRect().width || 1;
    const frac = (this.paddleValue + 32767) / 65535;       // 0..1
    this.marker.style.left = (frac * (w - 40) + 20) + 'px';
  }

  // ---- input -------------------------------------------------------------
  _fire(on) {
    // Fire maps to the paddle button in paddle mode, joystick fire otherwise;
    // the core routes Input.P0_FIRE to whichever controller is active.
    this.stella.input(Input.P0_FIRE, on ? 1 : 0);
  }

  _padMove(e) {
    const r = this.pad.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const dx = e.clientX - cx, dy = e.clientY - cy;
    const dead = r.width * 0.16, max = r.width / 2;
    this.stella.input(Input.P0_UP, dy < -dead);
    this.stella.input(Input.P0_DOWN, dy > dead);
    this.stella.input(Input.P0_LEFT, dx < -dead);
    this.stella.input(Input.P0_RIGHT, dx > dead);
    const m = Math.min(1, Math.hypot(dx, dy) / max);
    const ang = Math.atan2(dy, dx);
    this.knob.style.transform = `translate(${Math.cos(ang) * m * max * 0.5}px, ${Math.sin(ang) * m * max * 0.5}px)`;
  }

  // ---- mode / visibility -------------------------------------------------
  setMode(mode) {
    this.mode = mode === 'paddle' ? 'paddle' : 'joystick';
    const paddle = this.mode === 'paddle';
    for (const n of this.joyRow) n.style.display = paddle ? 'none' : '';
    for (const n of this.paddleRow) n.style.display = paddle ? '' : 'none';
    if (paddle) { this.paddleValue = 0; this._updateMarker(); }
  }

  // Pick the layout from the loaded game's controller type.
  update() { this.setMode(this.stella.usesPaddles ? 'paddle' : 'joystick'); }

  // v: true | false | 'auto' (auto = only on coarse-pointer / touch devices)
  setVisible(v) {
    this.visible = v;
    const coarse = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    this.el.hidden = !(v === true || (v === 'auto' && coarse));
  }
}

// ---- tiny DOM helpers ------------------------------------------------------
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
// Press-and-hold binding that survives the pointer leaving the element.
function bindPress(node, cb) {
  node.addEventListener('pointerdown', (e) => {
    try { node.setPointerCapture(e.pointerId); } catch {} node.classList.add('active');
    cb(true); e.preventDefault();
  });
  const up = (e) => { node.classList.remove('active'); cb(false); };
  node.addEventListener('pointerup', up);
  node.addEventListener('pointercancel', up);
}
