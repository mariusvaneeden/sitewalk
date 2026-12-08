// Shared SVG markup for markups and placed items.
// Used by the live viewer and when flattening drawings for the report.
import { getStroke } from '../vendor/perfect-freehand.mjs';
import { symById, symbolMarkup, catColor, DEFAULT_SYMBOL_COLOR, NO_CATEGORY_COLOR } from './symbols.js';

export const PEN_COLORS = ['#d62828', '#1f6feb', '#1a7f37', '#111111', '#c2410c', '#8250df'];
export const HL_COLORS = ['#ffd60a', '#4ade80', '#f472b6', '#38bdf8'];

export function strokeOptions(mark, last = true) {
  if (mark.kind === 'hl') {
    return { size: mark.size, thinning: 0, smoothing: 0.5, streamline: 0.4, simulatePressure: false, last,
      start: { cap: false }, end: { cap: false } };
  }
  return { size: mark.size, thinning: mark.pressure ? 0.55 : 0.4, smoothing: 0.5, streamline: 0.45,
    simulatePressure: !mark.pressure, last };
}

const avg = (a, b) => (a + b) / 2;
export function outlineToPath(points) {
  const len = points.length;
  if (len < 4) {
    if (!len) return '';
    // tiny dot
    const [x, y] = points[0];
    return `M${x} ${y}Z`;
  }
  let a = points[0], b = points[1];
  const c = points[2];
  let d = `M${a[0].toFixed(2)},${a[1].toFixed(2)} Q${b[0].toFixed(2)},${b[1].toFixed(2)} ${avg(b[0], c[0]).toFixed(2)},${avg(b[1], c[1]).toFixed(2)} T`;
  for (let i = 2, max = len - 1; i < max; i++) {
    a = points[i]; b = points[i + 1];
    d += `${avg(a[0], b[0]).toFixed(2)},${avg(a[1], b[1]).toFixed(2)} `;
  }
  return d + 'Z';
}

export function markPath(mark, last = true) {
  return outlineToPath(getStroke(mark.pts, strokeOptions(mark, last)));
}

export function markSVG(mark) {
  const d = markPath(mark);
  if (mark.kind === 'hl') return `<path data-mark="${mark.id}" d="${d}" fill="${mark.color}" opacity="0.38" style="mix-blend-mode:multiply"/>`;
  return `<path data-mark="${mark.id}" d="${d}" fill="${mark.color}"/>`;
}

export function unitSize(W, H, scale = 1) {
  // ~same size as typical device symbols already on CAD drawings
  return (Math.max(W, H) / 150) * scale;
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const CAMERA_GLYPH = `<path d="M-20 -9 h9 l4 -6 h14 l4 6 h9 a3 3 0 0 1 3 3 v21 a3 3 0 0 1 -3 3 h-40 a3 3 0 0 1 -3 -3 v-21 a3 3 0 0 1 3 -3 z" fill="#fff"/><circle cy="3" r="8" fill="currentColor"/><circle cy="3" r="4.5" fill="#fff"/>`;

// Check stamps: the glyph follows the item's status
export const CHECK_MARKS = [
  { id: 'ok', name: 'OK', cat: 'existing' },
  { id: 'bad', name: 'Deficient', cat: 'deficiency' },
  { id: 'issue', name: 'Issue', cat: 'incomplete' },
  { id: 'verify', name: 'Verify / RFI', cat: 'followup' },
];
export function checkGlyph(category) {
  if (category === 'deficiency' || category === 'damaged' || category === 'lifesafety') return 'bad';
  if (category === 'incomplete' || category === 'relocate') return 'issue';
  if (category === 'followup' || category === 'observation' || !category) return 'verify';
  return 'ok';
}
export function checkGlyphSVG(g) {
  if (g === 'ok') return '<path d="M-22 2 L-7 17 L23 -15" fill="none" stroke="#fff" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>';
  if (g === 'bad') return '<path d="M-16 -16 L16 16 M16 -16 L-16 16" fill="none" stroke="#fff" stroke-width="13" stroke-linecap="round"/>';
  if (g === 'issue') return '<path d="M0 -22 L0 4" stroke="#fff" stroke-width="13" stroke-linecap="round"/><circle cx="0" cy="20" r="7" fill="#fff"/>';
  return '<text x="0" y="3" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,Helvetica,Arial,sans-serif" font-weight="800" font-size="52" fill="#fff">?</text>';
}

export function itemColor(item) {
  if (item.kind === 'symbol') return item.category ? catColor(item.category) : DEFAULT_SYMBOL_COLOR;
  return item.category ? catColor(item.category) : NO_CATEGORY_COLOR;
}

function label(n, x, y, U, color) {
  const t = String(n);
  const fs = U * 0.34;
  const w = fs * (0.62 * t.length + 0.9);
  const h = fs * 1.35;
  return `<g transform="translate(${x},${y})"><rect x="0" y="${-h / 2}" width="${w}" height="${h}" rx="${h / 2}" fill="#fff" stroke="${color}" stroke-width="${U * 0.05}"/><text x="${w / 2}" y="0" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,Helvetica,Arial,sans-serif" font-weight="700" font-size="${fs}" fill="${color}">${t}</text></g>`;
}

export function itemSVG(item, U0, selected = false, opacity = 1) {
  const color = itemColor(item);
  const { x, y } = item;
  const U = U0 * (item.scale || 1);
  let s = `<g data-item="${item.id}" style="color:${color}"><g${opacity < 1 ? ` opacity="${opacity}"` : ''}>`;
  // generous invisible touch target (constant on-screen size, even for tiny symbols)
  s += `<circle cx="${x}" cy="${item.kind === 'note' ? y - U * 0.72 : y}" r="${U * 0.6}" fill="transparent" stroke="transparent" stroke-width="40" vector-effect="non-scaling-stroke"/>`;
  const r = U * 0.45;
  if (item.kind === 'symbol') {
    const sym = symById(item.symbol);
    const rot = item.rotation || 0;
    if (item.fov && sym?.camera) {
      const R = U * 4.5, half = ((item.fovAngle || 60) / 2) * Math.PI / 180, a = rot * Math.PI / 180;
      const x1 = x + R * Math.cos(a - half), y1 = y + R * Math.sin(a - half);
      const x2 = x + R * Math.cos(a + half), y2 = y + R * Math.sin(a + half);
      s += `<path d="M${x},${y} L${x1},${y1} A${R},${R} 0 0 1 ${x2},${y2} Z" fill="${color}" fill-opacity="0.13" stroke="${color}" stroke-opacity="0.6" stroke-width="${U * 0.04}" stroke-dasharray="${U * 0.15} ${U * 0.1}"/>`;
    }
    s += `<circle cx="${x}" cy="${y}" r="${U * 0.6}" fill="transparent"/>`;
    s += `<g transform="translate(${x},${y}) scale(${U / 100})">${symbolMarkup(sym, rot)}</g>`;
    if (item.number && (item.category || item.note || item.photoIds?.length || item.ink?.strokes?.length)) {
      s += label(item.number, x + U * 0.42, y + U * 0.5, U, color);
    }
  } else if (item.kind === 'check') {
    const rr = U * 0.42;
    s += `<circle cx="${x}" cy="${y}" r="${rr}" fill="${color}" stroke="#fff" stroke-width="${U * 0.07}"/>`;
    s += `<g transform="translate(${x},${y}) scale(${rr / 38})">${checkGlyphSVG(checkGlyph(item.category))}</g>`;
    if (item.number && (item.note || item.photoIds?.length || item.ink?.strokes?.length || item.issues?.length)) {
      s += label(item.number, x + rr * 0.8, y - rr * 1.0, U, color);
    }
  } else if (item.kind === 'photo') {
    s += `<circle cx="${x}" cy="${y}" r="${r * 1.35}" fill="transparent"/>`;
    s += `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="#fff" stroke-width="${U * 0.07}"/>`;
    s += `<g transform="translate(${x},${y}) scale(${r / 30})">${CAMERA_GLYPH}</g>`;
    s += label(item.number, x + r * 0.85, y - r * 0.95, U, color);
  } else {
    // note pin: teardrop whose tip marks the exact spot
    const cy = y - r * 1.6;
    s += `<circle cx="${x}" cy="${cy}" r="${r * 1.4}" fill="transparent"/>`;
    s += `<path d="M${x},${y} L${x - r * 0.75},${cy + r * 0.66} A${r},${r} 0 1 1 ${x + r * 0.75},${cy + r * 0.66} Z" fill="${color}" stroke="#fff" stroke-width="${U * 0.06}" stroke-linejoin="round"/>`;
    s += `<text x="${x}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,Helvetica,Arial,sans-serif" font-weight="700" font-size="${U * 0.36}" fill="#fff">${item.number}</text>`;
  }
  s += '</g>';
  if (selected) {
    s += `<circle cx="${x}" cy="${item.kind === 'note' ? y - r * 1.6 : y}" r="${U * 0.85}" fill="none" stroke="#0a84ff" stroke-width="${U * 0.08}" stroke-dasharray="${U * 0.2} ${U * 0.12}"/>`;
  }
  return s + '</g>';
}

export function overlaySVG(W, H, marks, items, U, opts = {}) {
  const w = opts.width || W, h = opts.height || H;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${w}" height="${h}">${marks.map(markSVG).join('')}${items.map((i) => itemSVG(i, U, false, i.opacity ?? opts.opacity ?? 1)).join('')}</svg>`;
}

export { esc };
