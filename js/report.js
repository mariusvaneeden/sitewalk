// Builds the Word (.docx) site visit report.
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, Table, TableRow, TableCell,
  WidthType, AlignmentType, PageOrientation, Footer, Header, PageNumber, ShadingType, BorderStyle,
  TableLayoutType, VerticalAlign, PageBreak,
} from '../vendor/docx.mjs';
import { overlaySVG, unitSize, itemColor } from './overlay.js';
import { CATEGORIES, SYMBOLS, catById, symById, PRIORITIES } from './symbols.js';
import { inkToPNG } from './inkpad.js';

const FONT = 'Calibri';
const INK = '1F2937';
const MUTED = '6B7280';
const LINE = 'D1D5DB';
// US Letter, 0.75" margins
const PORTRAIT = { width: 12240, height: 15840, margin: 1080 };
const CONTENT_W_PX = Math.round((PORTRAIT.width - 2 * PORTRAIT.margin) / 15); // twips → px @96dpi
const LAND_W_PX = Math.round((PORTRAIT.height - 2 * 900) / 15);
const LAND_H_PX = Math.round((PORTRAIT.width - 2 * 900) / 15) - 110;

const hex = (c) => (c || '#334155').replace('#', '').toUpperCase();
const fmtDate = (d) => { try { return new Date(d + 'T12:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }); } catch { return d || ''; } };

async function blobToU8(blob) { return new Uint8Array(await blob.arrayBuffer()); }
const canvasBlob = (c, type = 'image/jpeg', q = 0.82) => new Promise((r) => c.toBlob(r, type, q));

async function svgImage(svg) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
}

// Render one drawing page with its markups and items into a canvas.
const PHONE = Math.min(screen.width, screen.height) < 600;
async function flattenPage(ctx, d, p, maxSide = PHONE ? 2000 : 2600) {
  const pdf = await ctx.getPdf(d.id);
  const page = await pdf.getPage(p);
  const v1 = page.getViewport({ scale: 1 });
  let k = maxSide / Math.max(v1.width, v1.height);
  k = Math.min(k, Math.sqrt((PHONE ? 5e6 : 9e6) / (v1.width * v1.height)));
  const v = page.getViewport({ scale: k });
  const c = document.createElement('canvas');
  c.width = Math.round(v.width); c.height = Math.round(v.height);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, canvas: c, viewport: v }).promise;
  const on = (o) => o.drawingId === d.id && o.page === p;
  const U = unitSize(v1.width, v1.height, ctx.project.symbolScale || 1);
  const svg = overlaySVG(v1.width, v1.height, ctx.marks.filter(on), ctx.items.filter(on), U, { width: c.width, height: c.height, opacity: ctx.project.symbolOpacity ?? 1 });
  const img = await svgImage(svg);
  g.drawImage(img, 0, 0, c.width, c.height);
  return { canvas: c, k, W: v1.width, H: v1.height, U };
}

function cropAround(flat, item, outW = 900, outH = 600) {
  const { canvas, k, W, H, U } = flat;
  const span = Math.max(U * 14, Math.min(W, H) * 0.16); // page units across
  const sw = span * k, sh = sw * outH / outW;
  let cx = item.x * k, cy = item.y * k;
  if (item.kind === 'note') cy -= U * 0.5 * k;
  let sx = Math.max(0, Math.min(canvas.width - sw, cx - sw / 2));
  let sy = Math.max(0, Math.min(canvas.height - sh, cy - sh / 2));
  const c = document.createElement('canvas');
  c.width = outW; c.height = outH;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, outW, outH);
  g.drawImage(canvas, sx, sy, sw, sh, 0, 0, outW, outH);
  // highlight ring
  const z = outW / sw;
  g.strokeStyle = '#0a84ff'; g.lineWidth = 5; g.setLineDash([14, 9]);
  g.beginPath();
  const Ui = U * (item.scale || 1);
  g.arc((cx - sx) * z, (item.kind === 'note' ? (item.y * k - Ui * 0.72 * k) - sy : cy - sy) * z, Math.max(Ui * 1.05, U * 0.9) * k * z, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([]);
  g.strokeStyle = '#9ca3af'; g.lineWidth = 2; g.strokeRect(1, 1, outW - 2, outH - 2);
  return c;
}

// ---------- docx helpers ----------
const run = (text, o = {}) => new TextRun({ text: String(text ?? ''), font: FONT, color: o.color || INK, size: o.size || 21, bold: o.bold, italics: o.italics,
  shading: o.shade ? { type: ShadingType.CLEAR, fill: o.shade, color: 'auto' } : undefined });
const para = (children, o = {}) => new Paragraph({ children: Array.isArray(children) ? children : [children], spacing: { after: o.after ?? 100, before: o.before ?? 0 }, alignment: o.align, keepNext: o.keepNext, keepLines: o.keepLines });
const h1 = (text, o = {}) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run(text, { size: 32, bold: true })], spacing: { before: 120, after: 160 }, pageBreakBefore: o.pageBreak, keepNext: true });
const h2 = (children) => new Paragraph({ heading: HeadingLevel.HEADING_2, children, spacing: { before: 280, after: 100 }, keepNext: true, keepLines: true });

const border = { style: BorderStyle.SINGLE, size: 4, color: LINE };
const borders = { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border };
const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const noBorders = { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder, insideHorizontal: noBorder, insideVertical: noBorder };

function cell(children, o = {}) {
  return new TableCell({
    children: (Array.isArray(children) ? children : [children]).map((c) => (typeof c === 'string' ? para(run(c, o.run), { after: 0 }) : c)),
    width: o.width ? { size: o.width, type: WidthType.DXA } : undefined,
    shading: o.fill ? { type: ShadingType.CLEAR, fill: o.fill, color: 'auto' } : undefined,
    margins: { top: 70, bottom: 70, left: 110, right: 110 },
    verticalAlign: o.vAlign || VerticalAlign.TOP,
    columnSpan: o.span,
  });
}

function table(rows, widths, o = {}) {
  return new Table({
    rows: rows.map((r, ri) => new TableRow({
      cantSplit: true,
      tableHeader: o.header && ri === 0,
      children: r.map((c, ci) => (c instanceof TableCell ? c : cell(c, {
        width: widths[ci],
        fill: o.header && ri === 0 ? 'F3F4F6' : undefined,
        run: o.header && ri === 0 ? { bold: true, size: 19 } : { size: 20 },
      }))),
    })),
    width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: o.noBorders ? noBorders : borders,
  });
}

const image = (data, type, w, h) => new ImageRun({ type, data, transformation: { width: Math.round(w), height: Math.round(h) } });

// ---------- main ----------
export async function buildReport(ctx, opts, progress = () => {}) {
  const { project, drawings, items, isFinding, pageLabel, itemTitle } = ctx;
  const findings = items.filter(isFinding);
  const pageOrder = [];
  for (const d of drawings) for (let p = 1; p <= d.pageCount; p++) pageOrder.push({ d, p });
  const orderIdx = new Map(pageOrder.map((x, i) => [x.d.id + ':' + x.p, i]));
  findings.sort((a, b) => a.number - b.number);
  const locLabel = (it) => {
    const d = drawings.find((x) => x.id === it.drawingId);
    if (!d) return '';
    const l = pageLabel(d, it.page);
    return drawings.length > 1 || d.pageCount === 1 ? `${d.name} — ${l}` : l;
  };

  // which pages need flattening
  const usedKeys = new Set([...items, ...ctx.marks].map((o) => o.drawingId + ':' + o.page));
  const pagesForAppendix = opts.drawings ? pageOrder.filter((x) => opts.allPages || usedKeys.has(x.d.id + ':' + x.p)) : [];
  const findingPages = opts.crops ? pageOrder.filter((x) => findings.some((f) => f.drawingId === x.d.id && f.page === x.p)) : [];
  const flatKeys = [...new Set([...pagesForAppendix, ...findingPages].map((x) => x.d.id + ':' + x.p))];
  const totalSteps = flatKeys.length + findings.length + 2;
  let step = 0;
  const tick = (t) => progress(++step / totalSteps, t);

  const appendixImgs = new Map();
  const crops = new Map();
  for (const key of flatKeys) {
    const { d, p } = pageOrder[orderIdx.get(key)];
    tick(`Rendering ${d.name} · ${pageLabel(d, p)}…`);
    const flat = await flattenPage(ctx, d, p);
    if (pagesForAppendix.some((x) => x.d.id === d.id && x.p === p)) {
      const blob = await canvasBlob(flat.canvas, 'image/jpeg', 0.85);
      appendixImgs.set(key, { data: await blobToU8(blob), w: flat.canvas.width, h: flat.canvas.height });
    }
    if (opts.crops) {
      for (const f of findings.filter((f) => f.drawingId === d.id && f.page === p)) {
        const c = cropAround(flat, f);
        crops.set(f.id, await blobToU8(await canvasBlob(c, 'image/jpeg', 0.85)));
        c.width = c.height = 0;
      }
    }
    flat.canvas.width = flat.canvas.height = 0;
    await new Promise((r) => setTimeout(r, 0));
  }

  // ---------- cover ----------
  const body = [];
  body.push(para(run(project.company || '', { size: 22, color: MUTED, bold: true }), { after: 1600 }));
  body.push(para(run(opts.title, { size: 56, bold: true }), { after: 200 }));
  body.push(para(run(project.name, { size: 34 }), { after: 600 }));
  const coverRows = [
    ['Client', project.client], ['Site', project.site], ['Date of visit', fmtDate(project.date)],
    ['Prepared by', [project.preparedBy, project.company].filter(Boolean).join(', ')],
    ['Report date', fmtDate(new Date().toISOString().slice(0, 10))],
  ].filter((r) => r[1]);
  body.push(table(coverRows.map(([k, v]) => [cell(k, { width: 2200, run: { color: MUTED, size: 22 } }), cell(v, { width: 6000, run: { size: 22 } })]), [2200, 6000], { noBorders: true }));
  if (project.purpose) {
    body.push(para(run('Purpose / scope', { bold: true, color: MUTED }), { before: 400, after: 60 }));
    body.push(para(run(project.purpose)));
  }

  // ---------- summary ----------
  tick('Writing summary…');
  body.push(h1('Summary', { pageBreak: true }));
  if (opts.summary) for (const line of opts.summary.split(/\n+/)) body.push(para(run(line)));
  const photoCount = items.reduce((n, i) => n + (i.photoIds?.length || 0), 0);
  body.push(para([run(`${findings.length} findings recorded`, { bold: true }), run(` · ${photoCount} photos · ${items.filter((i) => i.kind === 'symbol').length} devices marked on ${usedKeys.size} drawing page${usedKeys.size === 1 ? '' : 's'}`)], { after: 200 }));

  const catRows = [['', 'Status', 'High', 'Medium', 'Low', 'Total']];
  const cats = [...CATEGORIES, { id: null, name: 'Uncategorized', color: '#334155' }];
  for (const c of cats) {
    const list = findings.filter((f) => (f.category || null) === c.id);
    if (!list.length) continue;
    catRows.push([
      cell('', { width: 400, fill: hex(c.color) }), c.name,
      ...PRIORITIES.map((p) => String(list.filter((f) => f.priority === p).length || '')),
      String(list.length),
    ]);
  }
  if (catRows.length > 1) {
    catRows.push([cell('', { width: 400 }), cell('Total', { width: 3700, run: { bold: true } }),
      ...PRIORITIES.map((p) => cell(String(findings.filter((f) => f.priority === p).length || ''), { width: 1150, run: { bold: true } })),
      cell(String(findings.length), { width: 1150, run: { bold: true } })]);
    body.push(table(catRows, [400, 3700, 1150, 1150, 1150, 1150], { header: true }));
  }

  // issue summary (punch-list style counts)
  const issueCounts = new Map();
  for (const f of findings) for (const l of f.issues || []) issueCounts.set(l, (issueCounts.get(l) || 0) + 1);
  if (issueCounts.size) {
    body.push(para(run('Issue summary', { bold: true, size: 24 }), { before: 360, after: 120, keepNext: true }));
    const rows = [['Issue', 'Count', 'Finding #']];
    for (const [l, n] of [...issueCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      rows.push([l, String(n), findings.filter((f) => (f.issues || []).includes(l)).map((f) => f.number).join(', ')]);
    }
    body.push(table(rows, [5200, 1100, 4180], { header: true }));
  }

  // findings index
  if (findings.length) {
    body.push(para(run('Index of findings', { bold: true, size: 24 }), { before: 360, after: 120, keepNext: true }));
    const idx = [['#', 'Status', 'Issues / item', 'Priority', 'Location']];
    for (const f of findings) idx.push([String(f.number), catById(f.category)?.name || '—', (f.issues || []).length ? f.issues.join(', ') : itemTitle(f), f.priority || '—', locLabel(f)]);
    body.push(table(idx, [600, 2200, 2300, 1100, 3880], { header: true }));
  }

  // ---------- findings ----------
  if (findings.length) {
    body.push(h1('Findings', { pageBreak: true }));
    for (const f of findings) {
      tick(`Finding #${f.number}…`);
      const cat = catById(f.category);
      const color = hex(itemColor(f));
      body.push(h2([
        run(` #${f.number} `, { bold: true, color: 'FFFFFF', size: 24, shade: color }),
        run(`  ${cat?.name || 'Finding'}`, { bold: true, size: 26, color }),
        run(f.kind === 'symbol' ? `  ·  ${itemTitle(f)}` : '', { size: 24, color: MUTED }),
      ]));

      const details = [['Location', locLabel(f)]];
      if (f.issues?.length) details.push(['Issues', f.issues.join('\n')]);
      details.push(['Type', f.kind === 'symbol' ? `Device added (not on drawings) — ${itemTitle(f)}` : f.kind === 'check' ? 'Device check' : f.kind === 'photo' ? 'Photo' : 'Note']);
      if (f.priority) details.push(['Priority', f.priority]);
      if (f.note) details.push(['Notes', f.note]);
      const W1 = 1700, W2 = Math.round(CONTENT_W_PX * 15) - W1;
      body.push(table(details.map(([k, v]) => [
        cell(k, { width: W1, fill: 'F9FAFB', run: { color: MUTED, size: 19, bold: true } }),
        cell(String(v).split(/\n/).map((l) => para(run(l, { size: 21 }), { after: 0 })), { width: W2 }),
      ]), [W1, W2]));

      if (f.ink?.strokes?.length) {
        const png = await inkToPNG(f.ink, 1000);
        if (png) {
          const w = Math.min(CONTENT_W_PX * 0.8, 520);
          body.push(para(run('Handwritten note', { color: MUTED, size: 18, bold: true }), { before: 120, after: 40, keepNext: true }));
          body.push(para(image(await blobToU8(png.blob), 'png', w, w * png.h / png.w), { after: 120 }));
        }
      }

      // images grid: location crop + photos, 2 per row
      const pics = [];
      if (crops.has(f.id)) pics.push({ data: crops.get(f.id), w: 900, h: 600, cap: 'Location on drawing' });
      for (let i = 0; i < (f.photoIds?.length || 0); i++) {
        const ph = await ctx.getPhoto(f.photoIds[i]);
        if (!ph) continue;
        const r = await ctx.resizeImage(ph.blob, 1600, 0.8);
        pics.push({ data: await blobToU8(r.blob), w: r.w, h: r.h, cap: `Photo ${i + 1}${ph.takenAt ? ' · ' + new Date(ph.takenAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''}` });
      }
      if (pics.length) {
        const colW = Math.floor((CONTENT_W_PX - 16) / 2);
        const colTw = Math.round(CONTENT_W_PX * 15 / 2);
        const rows = [];
        for (let i = 0; i < pics.length; i += 2) {
          rows.push([pics[i], pics[i + 1]].map((pic) => {
            if (!pic) return cell('', { width: colTw });
            let w = colW - 10, h = w * pic.h / pic.w;
            const maxH = 300;
            if (h > maxH) { h = maxH; w = h * pic.w / pic.h; }
            return cell([
              para(image(pic.data, 'jpg', w, h), { after: 30, align: AlignmentType.CENTER }),
              para(run(pic.cap, { size: 16, color: MUTED }), { after: 0, align: AlignmentType.CENTER }),
            ], { width: colTw });
          }));
        }
        body.push(para(run(''), { after: 60 }));
        body.push(table(rows, [colTw, colTw], { noBorders: true }));
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // ---------- device schedule ----------
  const devices = items.filter((i) => i.kind === 'symbol');
  if (opts.devices && devices.length) {
    body.push(h1('Device count', { pageBreak: true }));
    body.push(para(run('Count of security devices marked on the drawings, by category.', { color: MUTED })));
    const cols = [{ id: 'existing', name: 'Existing' }, { id: 'proposed', name: 'Proposed' }, { id: 'relocate', name: 'Remove / Relocate' }, { id: '_other', name: 'Other / none' }];
    const rows = [['Device', ...cols.map((c) => c.name), 'Total']];
    const totals = cols.map(() => 0);
    for (const s of SYMBOLS) {
      const list = devices.filter((d) => d.symbol === s.id);
      if (!list.length) continue;
      const counts = cols.map((c) => list.filter((d) => (c.id === '_other' ? !['existing', 'proposed', 'relocate'].includes(d.category) : d.category === c.id)).length);
      counts.forEach((n, i) => (totals[i] += n));
      rows.push([s.name, ...counts.map((n) => (n ? String(n) : '')), String(list.length)]);
    }
    const W = [3400, 1300, 1300, 1500, 1400, 1180];
    rows.push([
      cell('Total', { width: W[0], run: { bold: true } }),
      ...totals.map((n, i) => cell(n ? String(n) : '', { width: W[i + 1], run: { bold: true } })),
      cell(String(devices.length), { width: W[5], run: { bold: true } }),
    ]);
    body.push(table(rows, W, { header: true }));

    // per page breakdown
    body.push(para(run('Devices per drawing', { bold: true, size: 24 }), { before: 360, after: 120, keepNext: true }));
    const pr = [['Drawing / sheet', 'Devices']];
    for (const { d, p } of pageOrder) {
      const list = devices.filter((x) => x.drawingId === d.id && x.page === p);
      if (!list.length) continue;
      const bySym = {};
      for (const x of list) bySym[x.symbol] = (bySym[x.symbol] || 0) + 1;
      pr.push([`${drawings.length > 1 ? d.name + ' — ' : ''}${pageLabel(d, p)}`, Object.entries(bySym).map(([k, n]) => `${symById(k)?.name || k} × ${n}`).join(', ')]);
    }
    body.push(table(pr, [3400, 7080], { header: true }));
  }

  // category legend
  body.push(para(run('Legend', { bold: true, size: 24 }), { before: 360, after: 120, keepNext: true }));
  body.push(table(CATEGORIES.map((c) => [cell('', { width: 400, fill: hex(c.color) }), cell(c.name, { width: 3000 })]), [400, 3000]));

  const footer = new Footer({
    children: [new Paragraph({
      alignment: AlignmentType.RIGHT,
      children: [
        new TextRun({ text: `${project.name} — ${opts.title}    `, font: FONT, size: 16, color: MUTED }),
        new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], font: FONT, size: 16, color: MUTED }),
      ],
    })],
  });

  const sections = [{
    properties: { page: { size: { width: PORTRAIT.width, height: PORTRAIT.height }, margin: { top: PORTRAIT.margin, bottom: PORTRAIT.margin, left: PORTRAIT.margin, right: PORTRAIT.margin } } },
    footers: { default: footer },
    children: body,
  }];

  // ---------- drawings appendix (landscape) ----------
  if (pagesForAppendix.length) {
    tick('Adding drawings…');
    const ch = [];
    pagesForAppendix.forEach(({ d, p }, i) => {
      const im = appendixImgs.get(d.id + ':' + p);
      if (!im) return;
      ch.push(new Paragraph({
        children: [run(`Drawing ${i + 1}: `, { bold: true, size: 24 }), run(`${drawings.length > 1 || d.pageCount === 1 ? d.name + ' — ' : ''}${pageLabel(d, p)}`, { size: 24 })],
        spacing: { after: 80 }, pageBreakBefore: i > 0, keepNext: true,
      }));
      let w = LAND_W_PX, h = w * im.h / im.w;
      if (h > LAND_H_PX) { h = LAND_H_PX; w = h * im.w / im.h; }
      ch.push(para(image(im.data, 'jpg', w, h), { after: 0, align: AlignmentType.CENTER }));
    });
    sections.push({
      properties: { page: { size: { width: PORTRAIT.width, height: PORTRAIT.height, orientation: PageOrientation.LANDSCAPE }, margin: { top: 900, bottom: 900, left: 900, right: 900 } } },
      footers: { default: footer },
      children: [new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run('Appendix — Marked-up drawings', { size: 28, bold: true })], spacing: { after: 120 } }), ...ch],
    });
  }

  const doc = new Document({
    creator: project.preparedBy || 'SiteWalk',
    title: `${project.name} — ${opts.title}`,
    styles: { default: { document: { run: { font: FONT, size: 21, color: INK } } } },
    sections,
  });
  tick('Saving document…');
  const blob = await Packer.toBlob(doc);
  progress(1, 'Done');
  return blob;
}
