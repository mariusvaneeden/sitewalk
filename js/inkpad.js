// Small handwriting pad used for notes on a finding.
import { getStroke } from '../vendor/perfect-freehand.mjs';
import { outlineToPath } from './overlay.js';

const OPTS = (pressure) => ({ size: 3.2, thinning: pressure ? 0.6 : 0.35, smoothing: 0.5, streamline: 0.4, simulatePressure: !pressure });

export function inkToPathStrings(ink) {
  return (ink?.strokes || []).map((s) => outlineToPath(getStroke(s.pts, OPTS(s.pressure))));
}

// Render handwriting to a canvas (used by the report). Returns a PNG blob.
export async function inkToPNG(ink, width = 900) {
  if (!ink?.strokes?.length) return null;
  // crop to content
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of ink.strokes) for (const [x, y] of s.pts) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const pad = 8;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad); maxX = Math.min(ink.w, maxX + pad); maxY = Math.min(ink.h, maxY + pad);
  const bw = ink.w, bh = maxY - minY;
  const k = width / bw;
  const c = document.createElement('canvas');
  c.width = Math.round(bw * k); c.height = Math.max(1, Math.round(bh * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(k, 0, 0, k, 0, -minY * k);
  ctx.fillStyle = '#10204a';
  for (const d of inkToPathStrings(ink)) ctx.fill(new Path2D(d));
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return { blob, w: c.width, h: c.height };
}

export class InkPad {
  constructor(canvas, ink, onChange) {
    this.c = canvas;
    this.onChange = onChange;
    const r = canvas.getBoundingClientRect();
    this.w = r.width || 380; this.h = r.height || 190;
    this.ink = ink && ink.strokes ? JSON.parse(JSON.stringify(ink)) : { w: this.w, h: this.h, strokes: [] };
    // older ink drawn on a different-width pad is scaled to fit
    this.k = this.w / (this.ink.w || this.w);
    this.cur = null;
    this.dirty = false;
    const dpr = Math.min(devicePixelRatio || 1, 3);
    canvas.width = Math.round(this.w * dpr); canvas.height = Math.round(this.h * dpr);
    this.ctx = canvas.getContext('2d');
    this.ctx.scale(dpr, dpr);
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    for (const ev of ['touchstart', 'touchmove']) canvas.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
    this.draw();
  }
  pt(e) {
    const r = this.c.getBoundingClientRect();
    return [(e.clientX - r.left) / this.k, (e.clientY - r.top) / this.k, e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5];
  }
  down(e) {
    if (this.cur) return;
    e.preventDefault();
    try { this.c.setPointerCapture(e.pointerId); } catch {}
    this.cur = { id: e.pointerId, s: { pressure: e.pointerType === 'pen', pts: [this.pt(e)] } };
    this.ink.strokes.push(this.cur.s);
    this.draw();
  }
  move(e) {
    if (!this.cur || this.cur.id !== e.pointerId) return;
    const evs = e.getCoalescedEvents?.() || [e];
    for (const ev of evs.length ? evs : [e]) this.cur.s.pts.push(this.pt(ev));
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }
  up(e) {
    if (!this.cur || this.cur.id !== e.pointerId) return;
    this.cur = null;
    this.draw();
    this.changed();
  }
  changed() {
    clearTimeout(this.t);
    this.dirty = true;
    this.t = setTimeout(() => this.flush(), 400);
  }
  flush() {
    clearTimeout(this.t);
    if (!this.dirty) return;
    this.dirty = false;
    this.onChange(this.ink.strokes.length ? this.ink : null);
  }
  undo() { this.ink.strokes.pop(); this.draw(); this.changed(); }
  clear() { this.ink.strokes = []; this.draw(); this.changed(); }
  draw() {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.save();
    ctx.scale(this.k, this.k);
    ctx.fillStyle = '#10204a';
    for (const d of inkToPathStrings(this.ink)) ctx.fill(new Path2D(d));
    ctx.restore();
  }
}
