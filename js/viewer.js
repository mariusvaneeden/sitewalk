// Drawing viewer: renders a PDF page, handles pan/zoom with fingers,
// drawing with Apple Pencil, and tapping to place items.
import { markSVG, markPath, itemSVG, unitSize } from './overlay.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const TAP_SLOP = 10;      // px of movement still counted as a tap
const TAP_TIME = 1200;    // ms (generous: firm Pencil taps while walking)
// pixel budget for the always-present base render (smaller on phones: less memory)
const BASE_PIXELS = Math.min(screen.width, screen.height) < 600 ? 5e6 : 9e6;

export class Viewer {
  constructor(stage, hooks) {
    this.stage = stage;
    this.hooks = hooks;
    this.tool = 'select';
    this.opts = { color: '#d62828', size: 4, hlColor: '#ffd60a', hlSize: 16 };
    this.fingerDraw = false;
    this.marks = [];
    this.items = [];
    this.selectedId = null;
    this.U = 20;
    this.opacity = 1;
    this.lockAll = false;
    this.view = { s: 1, tx: 0, ty: 0 };
    this.pointers = new Map();
    this.gesture = null;
    this.page = null;

    this.world = document.createElement('div');
    this.world.className = 'world';
    this.base = document.createElement('canvas');
    this.base.className = 'base';
    this.detail = null;
    this.svg = document.createElementNS(SVGNS, 'svg');
    this.svg.classList.add('overlay');
    this.gMarks = document.createElementNS(SVGNS, 'g');
    this.gItems = document.createElementNS(SVGNS, 'g');
    this.gLive = document.createElementNS(SVGNS, 'g');
    this.svg.append(this.gMarks, this.gItems, this.gLive);
    this.world.append(this.base, this.svg);
    stage.append(this.world);

    this.eraserDot = document.createElement('div');
    this.eraserDot.className = 'eraser-dot';
    stage.append(this.eraserDot);

    // Buttons/messages shown on top of the drawing (e.g. "Add PDF drawings")
    // must get normal taps, so the drawing ignores touches on them.
    const onUI = (e) => !!e.target.closest?.('.empty-stage, button, a, input');
    for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      stage.addEventListener(ev, (e) => { if (ev === 'pointerdown' && onUI(e)) return; this['on_' + ev](e); }, { passive: false });
    }
    stage.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    // Block iOS native gestures / callouts on the stage
    for (const ev of ['gesturestart', 'gesturechange', 'touchstart', 'touchmove', 'contextmenu', 'selectstart']) {
      stage.addEventListener(ev, (e) => { if (!onUI(e)) e.preventDefault(); }, { passive: false });
    }
    new ResizeObserver(() => { if (this.page && this._atFit) this.fit(); else if (this.page) this.setView(this.view.s, this.view.tx, this.view.ty); }).observe(stage);
  }

  // ---------- loading & rendering ----------
  async load(page, { marks, items, symbolScale = 1, keepView = false }) {
    this.renderToken = (this.renderToken || 0) + 1;
    const token = this.renderToken;
    this.cancelDetail();
    this.page = page;
    const vp = page.getViewport({ scale: 1 });
    this.W = vp.width; this.H = vp.height;
    this.U = unitSize(this.W, this.H, symbolScale);
    this.marks = marks; this.items = items;
    this.selectedId = null;
    this.world.style.width = this.W + 'px';
    this.world.style.height = this.H + 'px';
    this.svg.setAttribute('viewBox', `0 0 ${this.W} ${this.H}`);
    this.svg.setAttribute('width', this.W);
    this.svg.setAttribute('height', this.H);
    this.renderMarks();
    this.renderItems();
    if (this.detail) { this.detail.remove(); this.detail = null; }
    if (!keepView) this.fit();

    // base render
    const bs = Math.min(3, Math.sqrt(BASE_PIXELS / (this.W * this.H)));
    this.baseScale = bs;
    const canvas = document.createElement('canvas');
    const v = page.getViewport({ scale: bs });
    canvas.width = Math.floor(v.width); canvas.height = Math.floor(v.height);
    canvas.className = 'base';
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    // show a white sheet immediately
    this.base.replaceWith(canvas); this.base = canvas;
    try {
      await page.render({ canvasContext: ctx, canvas, viewport: v, annotationMode: 1 }).promise;
    } catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn(e); }
    if (token !== this.renderToken) return;
    this.scheduleDetail(50);
  }

  setSymbolScale(scale) {
    this.U = unitSize(this.W, this.H, scale);
    this.renderItems();
  }

  renderMarks() {
    this.gMarks.innerHTML = this.marks.map(markSVG).join('');
  }
  renderItems() {
    this.gItems.innerHTML = this.items.map((i) => itemSVG(i, this.U, i.id === this.selectedId, i.id === this.selectedId ? Math.max(this.opacity, 0.85) : this.opacity)).join('');
  }
  select(id) { this.selectedId = id; this.renderItems(); }

  // ---------- view transform ----------
  get rect() { return this.stage.getBoundingClientRect(); }
  fitScale() {
    const r = this.rect;
    return Math.min((r.width - 24) / this.W, (r.height - 24) / this.H);
  }
  fit() {
    const r = this.rect;
    if (!r.width || !this.W) return;
    const s = this.fitScale();
    this.setView(s, (r.width - this.W * s) / 2, (r.height - this.H * s) / 2);
    this._atFit = true;
  }
  clampView(s, tx, ty) {
    const r = this.rect;
    const fs = this.fitScale();
    s = Math.max(fs * 0.5, Math.min(s, 14));
    // keep at least some of the page on screen
    const m = 80;
    tx = Math.min(r.width - m, Math.max(m - this.W * s, tx));
    ty = Math.min(r.height - m, Math.max(m - this.H * s, ty));
    return { s, tx, ty };
  }
  setView(s, tx, ty, schedule = true) {
    this._atFit = false;
    this.view = this.clampView(s, tx, ty);
    const { s: S, tx: X, ty: Y } = this.view;
    this.world.style.transform = `translate(${X}px,${Y}px) scale(${S})`;
    if (schedule) this.scheduleDetail();
  }
  centerOn(x, y, minScale) {
    const r = this.rect;
    const s = Math.max(this.view.s, minScale || this.fitScale() * 2.5);
    this.setView(s, r.width / 2 - x * s, r.height / 2 - y * s);
  }
  toPage(clientX, clientY) {
    const r = this.rect;
    return { x: (clientX - r.left - this.view.tx) / this.view.s, y: (clientY - r.top - this.view.ty) / this.view.s };
  }

  // ---------- high-res detail render of the visible area ----------
  scheduleDetail(delay = 180) {
    clearTimeout(this._detailTimer);
    this._detailTimer = setTimeout(() => this.renderDetail(), delay);
  }
  cancelDetail() {
    clearTimeout(this._detailTimer);
    if (this._detailTask) { try { this._detailTask.cancel(); } catch {} this._detailTask = null; }
  }
  async renderDetail() {
    if (!this.page || this.gesture) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { s, tx, ty } = this.view;
    const r = this.rect;
    const scale = s * dpr;
    if (scale <= this.baseScale * 1.1) {
      if (this.detail) { this.detail.remove(); this.detail = null; }
      return;
    }
    const x0 = Math.max(0, -tx / s), y0 = Math.max(0, -ty / s);
    const x1 = Math.min(this.W, (r.width - tx) / s), y1 = Math.min(this.H, (r.height - ty) / s);
    if (x1 <= x0 || y1 <= y0) return;
    const pw = Math.ceil((x1 - x0) * scale), ph = Math.ceil((y1 - y0) * scale);
    if (pw * ph > 16e6) return;
    this.cancelDetail();
    const token = this.renderToken;
    const canvas = document.createElement('canvas');
    canvas.width = pw; canvas.height = ph;
    canvas.className = 'detail';
    Object.assign(canvas.style, { left: x0 + 'px', top: y0 + 'px', width: (x1 - x0) + 'px', height: (y1 - y0) + 'px' });
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, pw, ph);
    const viewport = this.page.getViewport({ scale });
    const task = this.page.render({ canvasContext: ctx, canvas, viewport, transform: [1, 0, 0, 1, -x0 * scale, -y0 * scale], annotationMode: 1 });
    this._detailTask = task;
    try { await task.promise; } catch { return; }
    if (this._detailTask !== task || token !== this.renderToken) return;
    this._detailTask = null;
    if (this.detail) this.detail.replaceWith(canvas); else this.base.after(canvas);
    this.detail = canvas;
  }

  // ---------- input ----------
  isDrawTool() { return this.tool === 'pen' || this.tool === 'hl' || this.tool === 'eraser'; }

  on_pointerdown(e) {
    e.preventDefault();
    const isPen = e.pointerType === 'pen';
    const isMouse = e.pointerType === 'mouse';
    // While the Pencil is drawing, ignore palms / fingers
    if (this.gesture && (this.gesture.type === 'draw' || this.gesture.type === 'erase') && !isPen && !isMouse) return;
    try { this.stage.setPointerCapture(e.pointerId); } catch {}
    const p = { x: e.clientX, y: e.clientY, type: e.pointerType };
    this.pointers.set(e.pointerId, p);
    const itemEl = e.target.closest?.('[data-item]');
    const itemId = itemEl?.getAttribute('data-item');

    const drawingInput = isPen || isMouse || (this.fingerDraw && this.pointers.size === 1);
    if (drawingInput && this.isDrawTool() && !(isMouse && e.button !== 0)) {
      if (this.tool === 'eraser') {
        this.gesture = { type: 'erase', id: e.pointerId, erased: new Set() };
        this.eraseAt(e);
      } else {
        this.startStroke(e);
      }
      return;
    }

    if (this.pointers.size === 2 && !isPen) {
      // second finger → pinch
      const pts = [...this.pointers.values()];
      this.gesture = this.pinchStart(pts);
      return;
    }
    if (this.pointers.size > 2) return;

    // single pointer: maybe tap, maybe drag item (select tool), else pan
    const g = { type: 'pan', id: e.pointerId, sx: e.clientX, sy: e.clientY, t: performance.now(),
      v0: { ...this.view }, itemId, moved: false, pointerType: e.pointerType };
    if (itemId && !this.isDrawTool()) {
      const it = this.items.find((i) => i.id === itemId);
      if (it && !(it.locked || this.lockAll)) { g.type = 'item'; g.item = it; g.ix = it.x; g.iy = it.y; }
      else if (it) g.lockedItem = true; // locked: a drag pans the drawing instead
    }
    this.gesture = g;
  }

  on_pointermove(e) {
    const p = this.pointers.get(e.pointerId);
    if (e.pointerType === 'pen' && this.tool === 'eraser') this.showEraser(e);
    if (!p) return;
    e.preventDefault();
    p.x = e.clientX; p.y = e.clientY;
    const g = this.gesture;
    if (!g) return;
    if (g.type === 'draw' && g.id === e.pointerId) return this.extendStroke(e);
    if (g.type === 'erase' && g.id === e.pointerId) return this.eraseAt(e);
    if (g.type === 'pinch') return this.pinchMove();
    if ((g.type === 'pan' || g.type === 'item') && g.id === e.pointerId) {
      const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
      if (!g.moved && Math.hypot(dx, dy) > TAP_SLOP) { g.moved = true; if (g.lockedItem) this.hooks.onLockedDrag?.(); }
      if (!g.moved) return;
      if (g.type === 'item') {
        // long-press-free drag: item follows pointer
        g.item.x = g.ix + dx / this.view.s;
        g.item.y = g.iy + dy / this.view.s;
        this.renderItems();
      } else {
        this.setView(g.v0.s, g.v0.tx + dx, g.v0.ty + dy, false);
      }
    }
  }

  on_pointerup(e) { this.endPointer(e, false); }
  on_pointercancel(e) { this.endPointer(e, true); }

  endPointer(e, cancelled) {
    const had = this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (e.pointerType === 'pen') this.eraserDot.style.display = 'none';
    if (!had || !g) return;
    if (g.type === 'draw' && g.id === e.pointerId) { this.endStroke(cancelled); this.gesture = null; return; }
    if (g.type === 'erase' && g.id === e.pointerId) {
      if (g.erased.size) this.hooks.onErase?.([...g.erased]);
      this.gesture = null; return;
    }
    if (g.type === 'pinch') {
      if (this.pointers.size < 2) { this.gesture = null; this.scheduleDetail(); }
      return;
    }
    if (g.id !== e.pointerId) return;
    this.gesture = null;
    if (g.type === 'item' && g.moved) {
      this.hooks.onItemMoved?.(g.item, { x: g.ix, y: g.iy });
      return;
    }
    if (!g.moved && !cancelled && performance.now() - g.t < TAP_TIME) {
      const pt = this.toPage(e.clientX, e.clientY);
      this.hooks.onTap?.({ ...pt, itemId: g.itemId, pointerType: g.pointerType, inside: pt.x >= 0 && pt.y >= 0 && pt.x <= this.W && pt.y <= this.H });
      return;
    }
    this.scheduleDetail();
  }

  pinchStart(pts) {
    const [a, b] = pts;
    return { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: { ...this.view } };
  }
  pinchMove() {
    const g = this.gesture;
    const pts = [...this.pointers.values()].slice(0, 2);
    if (pts.length < 2) return;
    const [a, b] = pts;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const r = this.rect;
    const s = this.clampView(g.v0.s * d / g.d0, 0, 0).s;
    const px = (g.m0.x - r.left - g.v0.tx) / g.v0.s, py = (g.m0.y - r.top - g.v0.ty) / g.v0.s;
    this.setView(s, m.x - r.left - px * s, m.y - r.top - py * s, false);
  }

  onWheel(e) {
    e.preventDefault();
    const r = this.rect;
    const { s, tx, ty } = this.view;
    const mouseWheel = e.deltaMode === 1 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50);
    if (e.ctrlKey || e.metaKey || mouseWheel) {
      const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      const ns = this.clampView(s * k, 0, 0).s;
      const px = (e.clientX - r.left - tx) / s, py = (e.clientY - r.top - ty) / s;
      this.setView(ns, e.clientX - r.left - px * ns, e.clientY - r.top - py * ns);
    } else {
      this.setView(s, tx - e.deltaX, ty - e.deltaY);
    }
  }

  // ---------- strokes ----------
  startStroke(e) {
    const hl = this.tool === 'hl';
    const pt = this.toPage(e.clientX, e.clientY);
    const pressure = e.pointerType === 'pen';
    const sizeScreenFix = 1; // sizes are in page units
    const mark = {
      kind: hl ? 'hl' : 'pen',
      color: hl ? this.opts.hlColor : this.opts.color,
      size: (hl ? this.opts.hlSize : this.opts.size) * sizeScreenFix * this.U / 20,
      pressure,
      pts: [[round(pt.x), round(pt.y), pressure ? e.pressure || 0.5 : 0.5]],
    };
    this.gesture = { type: 'draw', id: e.pointerId, mark };
    this.livePath = document.createElementNS(SVGNS, 'path');
    this.livePath.setAttribute('fill', mark.color);
    if (hl) { this.livePath.setAttribute('opacity', '0.38'); this.livePath.style.mixBlendMode = 'multiply'; }
    this.gLive.append(this.livePath);
    this.updateLive();
  }
  extendStroke(e) {
    const g = this.gesture;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) {
      const pt = this.toPage(ev.clientX, ev.clientY);
      g.mark.pts.push([round(pt.x), round(pt.y), g.mark.pressure ? ev.pressure || 0.5 : 0.5]);
    }
    if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.updateLive(); });
  }
  updateLive() {
    const g = this.gesture;
    if (g?.type === 'draw' && this.livePath) this.livePath.setAttribute('d', markPath(g.mark, false));
  }
  endStroke(cancelled) {
    const mark = this.gesture.mark;
    this.gLive.innerHTML = '';
    this.livePath = null;
    if (cancelled && mark.pts.length < 3) return;
    // straighten highlighter strokes held mostly straight? keep as drawn.
    this.hooks.onStroke?.(mark);
  }

  showEraser(e) {
    const r = this.rect;
    const size = 28;
    Object.assign(this.eraserDot.style, { display: 'block', width: size + 'px', height: size + 'px',
      left: (e.clientX - r.left - size / 2) + 'px', top: (e.clientY - r.top - size / 2) + 'px' });
  }
  eraseAt(e) {
    this.showEraser(e);
    const g = this.gesture;
    const pt = this.toPage(e.clientX, e.clientY);
    const rad = 14 / this.view.s;
    for (const m of this.marks) {
      if (g.erased.has(m.id)) continue;
      const pad = rad + m.size / 2;
      const pts = m.pts;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[i + 1] || a;
        if (distSeg(pt.x, pt.y, a[0], a[1], b[0], b[1]) <= pad) {
          g.erased.add(m.id);
          const el = this.gMarks.querySelector(`[data-mark="${m.id}"]`);
          if (el) el.style.display = 'none';
          break;
        }
      }
    }
  }
}

function round(v) { return Math.round(v * 100) / 100; }
function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
