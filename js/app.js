import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import * as db from './db.js';
import { Viewer } from './viewer.js';
import { CATEGORIES, PRIORITIES, SYMBOLS, ISSUE_GROUPS, issueByLabel, symById, symbolSVG, catColor, catById, DEFAULT_SYMBOL_COLOR } from './symbols.js';
import { PEN_COLORS, HL_COLORS, itemColor, esc, CHECK_MARKS, checkGlyph, checkGlyphSVG } from './overlay.js';
import { InkPad } from './inkpad.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const PDF_OPTS = {
  cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
  wasmUrl: new URL('../vendor/pdfjs/wasm/', import.meta.url).href,
  iccUrl: new URL('../vendor/pdfjs/iccs/', import.meta.url).href,
  isEvalSupported: false,
};

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---------------------------------------------------------------- state
const S = {
  project: null,
  drawings: [],
  marks: [],
  items: [],
  pdfs: new Map(),          // drawingId -> Promise<PDFDocumentProxy>
  cur: null,                // { drawingId, page }
  tool: 'select',
  symbolId: 'cam-fixed',
  checkMark: 'ok',
  recentSymbols: ['cam-fixed', 'cam-dome', 'card-reader', 'door-contact'],
  pen: { color: PEN_COLORS[0], size: 4 },
  hl: { color: HL_COLORS[0], size: 16 },
  undo: [], redo: [],
  editingId: null,
  sheet: null,              // 'editor' | 'findings'
  findFilter: 'all',
  thumbs: new Map(),
  photoURLs: new Map(),
  pendingCam: null,
  settings: {},
};

let viewer;

// ---------------------------------------------------------------- helpers
export function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}
const fmtDate = (d) => { try { return new Date(d + (d.length === 10 ? 'T12:00' : '')).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return d; } };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const pageKey = (d, p) => `${d}:${p}`;
const onPage = (o) => S.cur && o.drawingId === S.cur.drawingId && o.page === S.cur.page;

function modeHint(text) {
  const el = $('#modeHint');
  if (!text) { el.classList.add('hidden'); return; }
  el.textContent = text;
  el.classList.remove('hidden');
}

export function isFinding(it) {
  if (it.kind !== 'symbol') return true;
  return !!(it.category || it.issues?.length || it.note || it.photoIds?.length || it.ink?.strokes?.length || it.priority);
}

export function itemTitle(it) {
  if (it.kind === 'symbol') return symById(it.symbol)?.name || 'Symbol';
  if (it.kind === 'photo') return 'Photo';
  if (it.kind === 'check') return ({ ok: 'Checked — OK', bad: 'Checked — Deficient', issue: 'Checked — Issue', verify: 'Checked — Verify' })[checkGlyph(it.category)];
  return 'Note';
}

const clean = (s) => (s ? String(s).replace(/[\u0000-\u001f]/g, '').trim() : '');
export function pageLabel(d, p) {
  return clean(d.pageNames?.[p]) || clean(d.pageLabels?.[p - 1]) || `Page ${p}`;
}
function fullPageLabel(d, p) {
  const l = pageLabel(d, p);
  return S.drawings.length > 1 || d.pageCount === 1 ? `${d.name} · ${l}` : l;
}

// ---------------------------------------------------------------- modal
function openModal(html, { wide = false, onClose } = {}) {
  const m = $('#modal'), c = $('#modalCard');
  c.className = 'modal-card' + (wide ? ' wide' : '');
  c.innerHTML = html;
  m.classList.remove('hidden');
  m._onClose = onClose;
  $$('[data-close]', c).forEach((b) => b.addEventListener('click', closeModal));
  return c;
}
function closeModal() {
  const m = $('#modal');
  if (m.classList.contains('hidden')) return;
  m.classList.add('hidden');
  $('#modalCard').innerHTML = '';
  m._onClose?.();
}
$('#modal').addEventListener('pointerdown', (e) => { if (e.target.id === 'modal') closeModal(); });
const modalHead = (title) => `<div class="modal-head"><h2>${esc(title)}</h2><button class="btn ghost iconbtn" data-close aria-label="Close"><svg class="ic"><use href="#i-x"/></svg></button></div>`;

function confirmBox(title, text, okLabel = 'Delete', danger = true) {
  return new Promise((resolve) => {
    let ok = false;
    const c = openModal(`${modalHead(title)}<div class="modal-body"><p>${text}</p></div>
      <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger solid' : 'primary'}" id="cfOk">${esc(okLabel)}</button></div>`,
    { onClose: () => resolve(ok) });
    $('#cfOk', c).onclick = () => { ok = true; closeModal(); };
  });
}

// ---------------------------------------------------------------- HOME
async function showHome() {
  closeSheet();
  closeModal();
  S.project = null;
  $('#work').classList.add('hidden');
  $('#home').classList.remove('hidden');
  await renderProjects();
}

async function renderProjects() {
  const list = $('#projectList');
  const projects = (await db.all('projects')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!projects.length) {
    list.innerHTML = `<div class="empty-home" style="grid-column:1/-1"><h2>No projects yet</h2>
      <p>Create a project for a site visit, then add the PDF drawings.</p>
      <button class="btn primary" id="emptyNew"><svg class="ic"><use href="#i-plus"/></svg>New project</button></div>`;
    $('#emptyNew').onclick = () => projectForm();
  } else {
    const counts = {};
    for (const it of await db.all('items')) {
      const c = (counts[it.projectId] ||= { f: 0, p: 0 });
      if (isFinding(it)) c.f++;
      c.p += it.photoIds?.length || 0;
    }
    list.innerHTML = projects.map((p) => `
      <div class="project-card" data-id="${p.id}">
        <h3>${esc(p.name)}</h3>
        <div class="meta">${esc([p.client, p.site].filter(Boolean).join(' · ') || '—')}</div>
        <div class="meta">Visit: ${esc(fmtDate(p.date || ''))}</div>
        <div class="stats"><span>${counts[p.id]?.f || 0} findings</span><span>${counts[p.id]?.p || 0} photos</span></div>
        <div class="actions">
          <button class="btn" data-act="edit">Edit info</button>
          <button class="btn" data-act="backup">Back up</button>
          <button class="btn danger" data-act="delete">Delete</button>
        </div>
      </div>`).join('');
    $$('.project-card', list).forEach((card) => {
      card.addEventListener('click', async (e) => {
        const id = card.dataset.id;
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'edit') return projectForm(await db.get('projects', id));
        if (act === 'backup') return backupProject(id);
        if (act === 'delete') {
          const p = await db.get('projects', id);
          if (await confirmBox('Delete project?', `“${esc(p.name)}” and all its drawings, markups and photos will be permanently deleted from this device.`)) {
            await db.deleteProject(id);
            renderProjects();
          }
          return;
        }
        openProject(id);
      });
    });
  }
  updateStorageInfo();
}

async function updateStorageInfo() {
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    if (est) {
      const mb = (n) => (n / 1048576).toFixed(0);
      $('#storageInfo').textContent = `Using ${mb(est.usage)} MB on this device${persisted ? ' · storage protected' : ''}. Everything is stored offline on this device — back up projects you need to keep.`;
    }
  } catch {}
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#installHint').classList.toggle('hidden', !!standalone);
}

function projectForm(p) {
  const isNew = !p;
  p ||= { name: '', client: '', site: '', date: today(), preparedBy: S.settings.preparedBy || '', company: S.settings.company || '', purpose: '' };
  const c = openModal(`${modalHead(isNew ? 'New project' : 'Project info')}
    <div class="modal-body"><form class="form-grid" id="pf" autocomplete="off">
      <label class="full">Project name *<input name="name" required value="${esc(p.name)}" placeholder="e.g. Main Street Office – Security Assessment"></label>
      <label>Client<input name="client" value="${esc(p.client)}"></label>
      <label>Date of visit<input name="date" type="date" value="${esc(p.date)}"></label>
      <label class="full">Site address<input name="site" value="${esc(p.site)}"></label>
      <label>Prepared by<input name="preparedBy" value="${esc(p.preparedBy)}"></label>
      <label>Company<input name="company" value="${esc(p.company)}"></label>
      <label class="full">Purpose / scope of visit<textarea name="purpose" rows="2">${esc(p.purpose)}</textarea></label>
    </form>${isNew ? '<p class="muted small">Next you will pick the PDF drawings (from Files, iCloud Drive, OneDrive…).</p>' : ''}</div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="pfSave">${isNew ? 'Create & add drawings' : 'Save'}</button></div>`);
  $('#pfSave', c).onclick = async () => {
    const f = $('#pf', c);
    const data = Object.fromEntries(new FormData(f));
    if (!data.name.trim()) { f.name.focus(); toast('Please enter a project name'); return; }
    Object.assign(p, data, { updatedAt: Date.now() });
    if (isNew) { p.id = db.uid(); p.createdAt = Date.now(); p.symbolScale = 1; }
    await db.put('projects', p);
    S.settings.preparedBy = p.preparedBy; S.settings.company = p.company;
    db.setSetting('preparedBy', p.preparedBy); db.setSetting('company', p.company);
    closeModal();
    if (isNew) {
      await openProject(p.id);
      pickPdfs();
    } else if (S.project?.id === p.id) {
      S.project = p;
    } else {
      renderProjects();
    }
  };
}

// ---------------------------------------------------------------- PROJECT
async function openProject(id) {
  db.requestPersistence();
  const project = await db.get('projects', id);
  if (!project) return;
  S.project = project;
  S.drawings = (await db.byProject('drawings', id)).sort((a, b) => a.order - b.order);
  S.marks = await db.byProject('marks', id);
  S.items = await db.byProject('items', id);
  for (const p of S.pdfs.values()) p.then((d) => d.destroy()).catch(() => {});
  S.pdfs.clear();
  S.thumbs.clear();
  for (const u of S.photoURLs.values()) URL.revokeObjectURL(u);
  S.photoURLs.clear();
  S.undo = []; S.redo = [];
  S.cur = null;
  $('#home').classList.add('hidden');
  $('#work').classList.remove('hidden');
  if (!viewer) initViewer();
  viewer.opacity = project.symbolOpacity ?? 1;
  viewer.lockAll = !!project.lockAll;
  viewer.setSymbolScale?.(project.symbolScale || 1);
  updateUndoButtons();
  updateFindCount();
  setTool('select');
  const last = project.lastPage;
  if (last && S.drawings.find((d) => d.id === last.drawingId)) await gotoPage(last.drawingId, last.page);
  else if (S.drawings.length) await gotoPage(S.drawings[0].id, 1);
  else showEmptyStage();
}

function showEmptyStage() {
  $('#emptyStage').classList.remove('hidden');
  viewer.world.style.display = 'none';
  $('#pageTitle').textContent = 'No drawings';
}

function getPdf(drawingId) {
  if (!S.pdfs.has(drawingId)) {
    S.pdfs.set(drawingId, (async () => {
      const d = await db.get('drawings', drawingId);
      const data = new Uint8Array(await d.file.arrayBuffer());
      return pdfjsLib.getDocument({ ...PDF_OPTS, data }).promise;
    })());
  }
  return S.pdfs.get(drawingId);
}

async function gotoPage(drawingId, page, { keepView = false } = {}) {
  const d = S.drawings.find((x) => x.id === drawingId);
  if (!d) return;
  page = Math.max(1, Math.min(d.pageCount, page));
  $('#emptyStage').classList.add('hidden');
  viewer.world.style.display = '';
  if (S.cur?.drawingId === drawingId && S.cur.page === page && keepView) return;
  closeSheet();
  S.cur = { drawingId, page };
  $('#pageTitle').textContent = fullPageLabel(d, page);
  updatePageButtons();
  $('#loading').classList.remove('hidden');
  try {
    const pdf = await getPdf(drawingId);
    const pg = await pdf.getPage(page);
    if (S.cur.drawingId !== drawingId || S.cur.page !== page) return;
    await viewer.load(pg, {
      marks: S.marks.filter(onPage),
      items: S.items.filter(onPage),
      symbolScale: S.project.symbolScale || 1,
      keepView,
    });
  } catch (e) {
    console.error(e);
    toast('Could not open this page: ' + (e.message || e));
  } finally {
    $('#loading').classList.add('hidden');
  }
  S.project.lastPage = { drawingId, page };
  db.put('projects', S.project);
}

function allPages() {
  const out = [];
  for (const d of S.drawings) for (let p = 1; p <= d.pageCount; p++) out.push({ d, p });
  return out;
}
function stepPage(delta) {
  if (!S.cur) return;
  const pages = allPages();
  const i = pages.findIndex((x) => x.d.id === S.cur.drawingId && x.p === S.cur.page);
  const n = pages[i + delta];
  if (n) gotoPage(n.d.id, n.p);
}
function updatePageButtons() {
  const pages = allPages();
  const i = S.cur ? pages.findIndex((x) => x.d.id === S.cur.drawingId && x.p === S.cur.page) : -1;
  $('#btnPrev').disabled = i <= 0;
  $('#btnNext').disabled = i < 0 || i >= pages.length - 1;
}

function refreshPage() {
  if (!S.cur) return;
  viewer.marks = S.marks.filter(onPage);
  viewer.items = S.items.filter(onPage);
  viewer.selectedId = S.editingId;
  viewer.renderMarks();
  viewer.renderItems();
  updateFindCount();
}

function updateFindCount() {
  $('#findCount').textContent = S.items.filter(isFinding).length;
}

function touchProject() {
  S.project.updatedAt = Date.now();
  db.put('projects', S.project);
}

// ---------------------------------------------------------------- PDF import
function pickPdfs() {
  const inp = $('#pdfInput');
  inp.value = '';
  inp.click();
}
$('#pdfInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  if (!files.length || !S.project) return;
  $('#loading').textContent = 'Importing drawings…';
  $('#loading').classList.remove('hidden');
  let first = null;
  try {
    let order = S.drawings.reduce((m, d) => Math.max(m, d.order), 0);
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer());
      let pdf;
      try { pdf = await pdfjsLib.getDocument({ ...PDF_OPTS, data: buf.slice() }).promise; }
      catch { toast(`“${f.name}” is not a readable PDF`); continue; }
      let labels = null;
      try { labels = await pdf.getPageLabels(); } catch {}
      const d = {
        id: db.uid(), projectId: S.project.id, name: f.name.replace(/\.pdf$/i, ''), order: ++order,
        pageCount: pdf.numPages, pageLabels: labels, pageNames: {},
        file: new Blob([buf], { type: 'application/pdf' }), addedAt: Date.now(),
      };
      await db.put('drawings', d);
      delete d.file;
      S.drawings.push(d);
      S.pdfs.set(d.id, Promise.resolve(pdf));
      first ||= d;
    }
    touchProject();
  } finally {
    $('#loading').textContent = 'Loading…';
    $('#loading').classList.add('hidden');
  }
  if (first) {
    toast(`Added ${files.length > 1 ? files.length + ' drawings' : '“' + first.name + '”'}`);
    await gotoPage(first.id, 1);
  }
});

// ---------------------------------------------------------------- viewer + tools
function initViewer() {
  viewer = new Viewer($('#stage'), {
    onTap: handleTap,
    onStroke: async (mark) => {
      Object.assign(mark, { id: db.uid(), projectId: S.project.id, drawingId: S.cur.drawingId, page: S.cur.page, createdAt: Date.now() });
      S.marks.push(mark);
      await db.put('marks', mark);
      pushUndo({ t: 'addMarks', marks: [mark] });
      refreshPage();
      touchProject();
    },
    onErase: async (ids) => {
      const gone = S.marks.filter((m) => ids.includes(m.id));
      S.marks = S.marks.filter((m) => !ids.includes(m.id));
      for (const m of gone) await db.del('marks', m.id);
      pushUndo({ t: 'delMarks', marks: gone });
      refreshPage();
    },
    onLockedDrag: () => {
      const now = Date.now();
      if (now - (S._lockToast || 0) > 4000) { S._lockToast = now; toast(viewer.lockAll ? 'Items are locked — tap the lock in the toolbar to unlock' : 'This item is locked — open it to unlock', 2600); }
    },
    onItemMoved: async (item, from) => {
      item.updatedAt = Date.now();
      await db.put('items', item);
      pushUndo({ t: 'move', id: item.id, from, to: { x: item.x, y: item.y } });
    },
  });
}

function setTool(t) {
  S.tool = t;
  hideCamRetry();
  viewer.tool = t;
  $$('#toolbar .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  renderToolOptions();
  const hints = {
    photo: 'Tap the spot on the drawing where you are taking the photo',
    note: 'Tap the drawing to drop a note pin',
    symbol: `Add a device not shown on the drawings: tap to place ${symById(S.symbolId)?.name}`,
    check: 'Tap a device on the drawing to stamp it — tap the stamp later to add a photo or note',
    pen: S.settings.fingerDraw ? 'Draw with Pencil or finger' : 'Draw with Apple Pencil · fingers pan & zoom',
    hl: 'Highlight with Apple Pencil',
    eraser: 'Rub over a markup with Apple Pencil to erase it',
  };
  modeHint(hints[t] || '');
  clearTimeout(setTool._t);
  if (t !== 'photo') setTool._t = setTimeout(() => modeHint(''), 2600);
}

function renderToolOptions() {
  const box = $('#toolOptions');
  const t = S.tool;
  viewer.opts = { color: S.pen.color, size: S.pen.size, hlColor: S.hl.color, hlSize: S.hl.size };
  viewer.fingerDraw = !!S.settings.fingerDraw;
  if (t === 'pen' || t === 'hl') {
    const conf = t === 'pen' ? S.pen : S.hl;
    const colors = t === 'pen' ? PEN_COLORS : HL_COLORS;
    const sizes = t === 'pen' ? [2, 4, 8] : [10, 16, 26];
    box.innerHTML = `<div class="opt-label">Color</div>` +
      colors.map((c) => `<button class="swatch ${c === conf.color ? 'active' : ''}" data-color="${c}" style="background:${c}" aria-label="color"></button>`).join('') +
      `<div class="opt-label" style="margin-top:6px">Size</div>` +
      sizes.map((s, i) => `<button class="sizebtn ${s === conf.size ? 'active' : ''}" data-size="${s}"><i style="height:${[3, 6, 10][i]}px"></i></button>`).join('');
    $$('[data-color]', box).forEach((b) => b.onclick = () => { conf.color = b.dataset.color; saveToolPrefs(); renderToolOptions(); });
    $$('[data-size]', box).forEach((b) => b.onclick = () => { conf.size = +b.dataset.size; saveToolPrefs(); renderToolOptions(); });
  } else if (t === 'check') {
    const cols = { ok: '#1a7f37', bad: '#d62828', issue: '#e07b00', verify: '#0e7490' };
    box.innerHTML = `<div class="opt-label">Stamp</div>` + CHECK_MARKS.map((m) => `
      <button class="checkbtn ${S.checkMark === m.id ? 'active' : ''}" data-mark="${m.id}" title="${m.name}">
        <svg viewBox="-50 -50 100 100"><circle r="40" fill="${cols[m.id]}"/>${checkGlyphSVG(m.id)}</svg><span>${m.name.replace(' / RFI', '')}</span></button>`).join('');
    $$('[data-mark]', box).forEach((b) => b.onclick = () => { S.checkMark = b.dataset.mark; renderToolOptions(); });
    addItemControls(box);
  } else if (t === 'symbol') {
    const recents = S.recentSymbols.slice(0, 5);
    box.innerHTML = `<div class="opt-label">Recent</div>` +
      recents.map((id) => `<button class="quicksym ${id === S.symbolId ? 'active' : ''}" data-sym="${id}" title="${esc(symById(id)?.name)}">${symbolSVG(symById(id), DEFAULT_SYMBOL_COLOR, 0, 40)}</button>`).join('') +
      `<button class="quicksym" id="moreSyms" title="All symbols"><svg class="ic"><use href="#i-plus"/></svg></button>`;
    $$('[data-sym]', box).forEach((b) => b.onclick = () => chooseSymbol(b.dataset.sym));
    $('#moreSyms', box).onclick = symbolPalette;
    addItemControls(box);
  } else if (t === 'select' && !matchMedia('(max-width: 640px)').matches) {
    box.innerHTML = '';
    addItemControls(box);
  } else {
    box.innerHTML = '';
  }
}

// Size and see-through controls for all placed symbols/pins in this project
const SCALES = [0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4];
const OPACITIES = [1, 0.7, 0.45, 0.25];
function addItemControls(box) {
  if (!S.project) return;
  const sc = S.project.symbolScale || 1;
  const op = S.project.symbolOpacity ?? 1;
  const wrap = document.createElement('div');
  wrap.className = 'item-ctrls';
  wrap.innerHTML = `<div class="opt-label">Size</div>
    <div class="stepper"><button data-step="-1" aria-label="Smaller">−</button><span>${Math.round(sc * 100)}%</span><button data-step="1" aria-label="Bigger">+</button></div>
    <div class="opt-label">Lock all</div>
    <button class="lockbtn ${S.project.lockAll ? 'active' : ''}" id="lockAllBtn" aria-label="${S.project.lockAll ? 'Unlock all items' : 'Lock all items'}"><svg class="ic"><use href="#${S.project.lockAll ? 'i-lock' : 'i-unlock'}"/></svg></button>
    <div class="opt-label">See-through</div>
    <div class="opac">${OPACITIES.map((o) => `<button class="${Math.abs(o - op) < 0.01 ? 'active' : ''}" data-op="${o}" aria-label="${Math.round(o * 100)}% solid"><i style="opacity:${o}"></i></button>`).join('')}</div>`;
  box.append(wrap);
  $$('[data-step]', wrap).forEach((b) => b.onclick = () => setSymbolScale(stepScale(sc, +b.dataset.step)));
  $$('[data-op]', wrap).forEach((b) => b.onclick = () => setSymbolOpacity(+b.dataset.op));
  $('#lockAllBtn', wrap).onclick = () => {
    S.project.lockAll = !S.project.lockAll; touchProject();
    viewer.lockAll = S.project.lockAll;
    renderToolOptions();
    toast(S.project.lockAll ? 'All items locked in place' : 'Items can be moved again', 1800);
  };
}
function stepScale(cur, dir) {
  let i = SCALES.findIndex((v) => v >= cur - 0.001);
  if (i < 0) i = SCALES.length - 1;
  if (dir > 0 && SCALES[i] <= cur + 0.001) i++;
  else if (dir < 0) i--;
  return SCALES[Math.max(0, Math.min(SCALES.length - 1, i))];
}
function setSymbolScale(v) {
  S.project.symbolScale = v; touchProject();
  viewer.setSymbolScale(v);
  renderToolOptions();
  toast(`Symbol size ${Math.round(v * 100)}%`, 1200);
}
function setSymbolOpacity(v) {
  S.project.symbolOpacity = v; touchProject();
  viewer.opacity = v; viewer.renderItems();
  renderToolOptions();
  toast(v === 1 ? 'Symbols solid' : `Symbols ${Math.round(v * 100)}% solid — drawing shows through`, 1600);
}
function saveToolPrefs() {
  db.setSetting('toolPrefs', { pen: S.pen, hl: S.hl });
}

function chooseSymbol(id) {
  S.symbolId = id;
  S.recentSymbols = [id, ...S.recentSymbols.filter((x) => x !== id)].slice(0, 5);
  db.setSetting('recentSymbols', S.recentSymbols);
  if (S.tool !== 'symbol') setTool('symbol'); else { renderToolOptions(); modeHint(`Tap the drawing to place: ${symById(id)?.name}`); clearTimeout(setTool._t); setTool._t = setTimeout(() => modeHint(''), 2200); }
}

function symbolPalette() {
  const groups = [...new Set(SYMBOLS.map((s) => s.group))];
  const c = openModal(`${modalHead('Add a device not shown on the drawings')}<div class="modal-body">` + groups.map((g) => `
    <div class="sym-group"><h4>${g}</h4><div class="sym-grid">${SYMBOLS.filter((s) => s.group === g).map((s) => `
      <button class="sym-btn ${s.id === S.symbolId ? 'active' : ''}" data-sym="${s.id}">${symbolSVG(s, DEFAULT_SYMBOL_COLOR, 0, 46)}<span>${esc(s.name)}</span></button>`).join('')}
    </div></div>`).join('') + `<p class="muted small">Use these when a device is installed on site but is not on the drawings. To mark a device that IS on the drawings as good or bad, use the Check tool instead. Devices are red until you give them a status.</p></div>`, { wide: true });
  $$('[data-sym]', c).forEach((b) => b.onclick = () => { closeModal(); chooseSymbol(b.dataset.sym); });
}

$('#toolbar').addEventListener('click', (e) => {
  const b = e.target.closest('.tool');
  if (!b) return;
  const t = b.dataset.tool;
  if (t === 'symbol' && S.tool === 'symbol') return symbolPalette();
  setTool(t);
  if (t === 'symbol' && !S.settings.seenPalette) { S.settings.seenPalette = true; db.setSetting('seenPalette', true); symbolPalette(); }
});

// ---------------------------------------------------------------- tapping on the drawing
function handleTap({ x, y, itemId, inside }) {
  if (!S.cur) return;
  if (itemId && (S.tool === 'select' || S.tool === 'photo' || S.tool === 'note' || S.tool === 'symbol' || S.tool === 'check')) {
    // tapping an existing item opens it (photo tool: add photo to it)
    if (S.tool === 'photo') return startCamera({ mode: 'add', itemId });
    return openEditor(itemId);
  }
  if (S.tool === 'select') { if (S.sheet === 'editor') closeSheet(); return; }
  if (!inside) return;
  if (S.tool === 'photo') return startCamera({ mode: 'new', x, y, drawingId: S.cur.drawingId, page: S.cur.page });
  if (S.tool === 'note') return createItem({ kind: 'note', x, y }, { open: true });
  if (S.tool === 'check') {
    const m = CHECK_MARKS.find((c) => c.id === S.checkMark) || CHECK_MARKS[0];
    createItem({ kind: 'check', x, y, category: m.cat }, { open: !!S.settings.openOnCheck });
    if (!S.settings.openOnCheck) toast(`${m.name} — tap the stamp to add a photo or note`, 1600);
    return;
  }
  if (S.tool === 'symbol') {
    const sym = symById(S.symbolId);
    return createItem({ kind: 'symbol', symbol: S.symbolId, rotation: sym?.camera ? -90 : 0, fov: !!sym?.camera, x, y }, { open: !!S.settings.openOnSymbol });
  }
}

function nextNumber() {
  return S.items.reduce((m, i) => Math.max(m, i.number || 0), 0) + 1;
}

async function createItem(fields, { open = false, photos = [] } = {}) {
  const item = {
    id: db.uid(), projectId: S.project.id, drawingId: fields.drawingId || S.cur.drawingId, page: fields.page || S.cur.page,
    number: nextNumber(), category: fields.kind === 'symbol' ? (S.settings.defaultSymbolCategory || null) : null,
    priority: null, note: '', ink: null, photoIds: [], createdAt: Date.now(), updatedAt: Date.now(),
    ...fields,
  };
  delete item.drawingId_; // noop
  S.items.push(item);
  for (const ph of photos) { ph.itemId = item.id; item.photoIds.push(ph.id); await db.put('photos', ph); }
  await db.put('items', item);
  pushUndo({ t: 'addItem', item });
  refreshPage();
  touchProject();
  if (open) openEditor(item.id);
  return item;
}

async function deleteItem(item, { undoable = true } = {}) {
  const photos = [];
  for (const pid of item.photoIds || []) {
    const ph = await db.get('photos', pid);
    if (ph) photos.push(ph);
    await db.del('photos', pid);
    dropPhotoURL(pid);
  }
  await db.del('items', item.id);
  S.items = S.items.filter((i) => i.id !== item.id);
  if (undoable) pushUndo({ t: 'delItem', item, photos });
  if (S.editingId === item.id) closeSheet();
  refreshPage();
  touchProject();
  return photos;
}

async function restoreItem(item, photos = []) {
  for (const ph of photos) await db.put('photos', ph);
  await db.put('items', item);
  S.items.push(item);
}

// ---------------------------------------------------------------- camera
function startCamera(pending) {
  S.pendingCam = pending;
  const inp = $('#camInput');
  inp.value = '';
  inp.click();
  // Safety net: if the camera did not open (the page never lost focus),
  // offer a big button — a direct tap on it always opens the camera.
  let opened = false;
  const mark = () => { opened = true; hideCamRetry(); };
  window.addEventListener('blur', mark, { once: true });
  document.addEventListener('visibilitychange', mark, { once: true });
  clearTimeout(startCamera._t);
  startCamera._t = setTimeout(() => {
    window.removeEventListener('blur', mark);
    document.removeEventListener('visibilitychange', mark);
    if (!opened && S.pendingCam === pending) showCamRetry(pending);
  }, 1200);
}
function showCamRetry(pending) {
  const b = $('#camRetry');
  b.classList.remove('hidden');
  b.onclick = () => { hideCamRetry(); S.pendingCam = pending; const inp = $('#camInput'); inp.value = ''; inp.click(); };
  clearTimeout(showCamRetry._t);
  showCamRetry._t = setTimeout(hideCamRetry, 10000);
}
function hideCamRetry() { $('#camRetry')?.classList.add('hidden'); }
$('#camInput').addEventListener('change', (e) => onPhotos([...e.target.files], S.pendingCam));
$('#libInput').addEventListener('change', (e) => onPhotos([...e.target.files], S.pendingCam));

async function onPhotos(files, pending) {
  S.pendingCam = null;
  hideCamRetry();
  if (!files.length || !pending || !S.project) return;
  $('#loading').textContent = 'Saving photo…';
  $('#loading').classList.remove('hidden');
  try {
    const photos = [];
    for (const f of files) photos.push(await makePhoto(f));
    if (pending.mode === 'new') {
      await createItem({ kind: 'photo', x: pending.x, y: pending.y, drawingId: pending.drawingId, page: pending.page },
        { open: S.settings.openAfterPhoto !== false, photos });
      toast('Photo saved');
    } else {
      const item = S.items.find((i) => i.id === pending.itemId);
      if (!item) return;
      for (const ph of photos) { ph.itemId = item.id; item.photoIds.push(ph.id); await db.put('photos', ph); }
      item.updatedAt = Date.now();
      await db.put('items', item);
      refreshPage();
      touchProject();
      toast(photos.length > 1 ? `${photos.length} photos added` : 'Photo added');
      openEditor(item.id);
    }
  } catch (err) {
    console.error(err);
    toast('Could not save photo: ' + (err.message || err), 4000);
  } finally {
    $('#loading').textContent = 'Loading…';
    $('#loading').classList.add('hidden');
  }
}

async function loadImage(blob) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch {}
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

export async function resizeImage(blob, max, quality = 0.85) {
  const img = await loadImage(blob);
  const w0 = img.width, h0 = img.height;
  const k = Math.min(1, max / Math.max(w0, h0));
  const w = Math.round(w0 * k), h = Math.round(h0 * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  img.close?.();
  const out = await new Promise((res) => c.toBlob(res, 'image/jpeg', quality));
  c.width = c.height = 0;
  return { blob: out, w, h };
}

async function makePhoto(file) {
  const { blob, w, h } = await resizeImage(file, 2400, 0.85);
  return { id: db.uid(), projectId: S.project.id, itemId: null, blob, w, h, takenAt: file.lastModified || Date.now(), createdAt: Date.now() };
}

async function photoURL(id) {
  if (S.photoURLs.has(id)) return S.photoURLs.get(id);
  const ph = await db.get('photos', id);
  if (!ph) return '';
  const u = URL.createObjectURL(ph.blob);
  S.photoURLs.set(id, u);
  return u;
}
function dropPhotoURL(id) {
  const u = S.photoURLs.get(id);
  if (u) { URL.revokeObjectURL(u); S.photoURLs.delete(id); }
}

// ---------------------------------------------------------------- undo / redo
function pushUndo(a) {
  S.undo.push(a);
  if (S.undo.length > 100) S.undo.shift();
  S.redo = [];
  updateUndoButtons();
}
function updateUndoButtons() {
  $('#btnUndo').disabled = !S.undo.length;
  $('#btnRedo').disabled = !S.redo.length;
}
async function ensureOnPageOf(obj) {
  if (!onPage(obj)) await gotoPage(obj.drawingId, obj.page);
}
async function applyAction(a, reverse) {
  if (a.t === 'addMarks' || a.t === 'delMarks') {
    const add = (a.t === 'addMarks') !== reverse;
    await ensureOnPageOf(a.marks[0]);
    if (add) { for (const m of a.marks) { S.marks.push(m); await db.put('marks', m); } }
    else { const ids = a.marks.map((m) => m.id); S.marks = S.marks.filter((m) => !ids.includes(m.id)); for (const id of ids) await db.del('marks', id); }
  } else if (a.t === 'addItem' || a.t === 'delItem') {
    const add = (a.t === 'addItem') !== reverse;
    await ensureOnPageOf(a.item);
    if (add) await restoreItem(a.item, a.photos || []);
    else a.photos = await deleteItem(a.item, { undoable: false });
  } else if (a.t === 'move') {
    const it = S.items.find((i) => i.id === a.id);
    if (!it) return;
    await ensureOnPageOf(it);
    Object.assign(it, reverse ? a.from : a.to);
    await db.put('items', it);
  }
  refreshPage();
}
async function undo() { const a = S.undo.pop(); if (!a) return; await applyAction(a, true); S.redo.push(a); updateUndoButtons(); }
async function redo() { const a = S.redo.pop(); if (!a) return; await applyAction(a, false); S.undo.push(a); updateUndoButtons(); }

// ---------------------------------------------------------------- side sheet
function openSheet(kind, html) {
  const sh = $('#sheet');
  sh.innerHTML = html;
  sh.classList.add('open');
  sh.setAttribute('aria-hidden', 'false');
  S.sheet = kind;
  modeHint('');
  $$('[data-close-sheet]', sh).forEach((b) => b.onclick = closeSheet);
  return sh;
}
function closeSheet() {
  const sh = $('#sheet');
  if (S.inkpad) { S.inkpad.flush?.(); S.inkpad = null; }
  if (S._noteFlush) { S._noteFlush(); S._noteFlush = null; }
  sh.classList.remove('open');
  sh.setAttribute('aria-hidden', 'true');
  S.sheet = null;
  if (S.editingId) { S.editingId = null; if (viewer) { viewer.selectedId = null; viewer.renderItems(); } }
}

// ---------------------------------------------------------------- item editor
async function openEditor(id) {
  const item = S.items.find((i) => i.id === id);
  if (!item) return;
  if (S.inkpad) { S.inkpad.flush?.(); S.inkpad = null; }
  if (S._noteFlush) { S._noteFlush(); S._noteFlush = null; }
  S.editingId = id;
  if (viewer && onPage(item)) viewer.select(id);
  const d = S.drawings.find((x) => x.id === item.drawingId);
  const sym = item.kind === 'symbol' ? symById(item.symbol) : null;
  const color = itemColor(item);
  const sh = openSheet('editor', `
    <div class="sheet-head">
      <span class="badge" style="background:${color};color:#fff;font-weight:700;font-size:14px;padding:2px 9px">#${item.number}</span>
      <h2>${esc(itemTitle(item))}</h2>
      <button class="btn ghost iconbtn danger" id="edDel" aria-label="Delete"><svg class="ic"><use href="#i-trash"/></svg></button>
      <button class="btn primary" data-close-sheet>Done</button>
    </div>
    <div class="sheet-body">
      <div class="loc">${esc(d ? fullPageLabel(d, item.page) : '')} · ${item.locked ? 'locked in place' : 'press and drag it on the drawing to move it'}</div>
      <div class="field"><label>Status</label><div class="chips" id="edCats">${CATEGORIES.map((c) => `
        <button class="chip ${item.category === c.id ? 'active' : ''}" data-cat="${c.id}" style="${item.category === c.id ? `background:${c.color}` : ''}"><span class="dot" style="background:${c.color}"></span>${esc(c.name)}</button>`).join('')}</div></div>
      <div class="field"><label>Issues <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:500">— tap all that apply</span></label><div id="edIssues"></div></div>
      <div class="field"><label>Priority</label><div class="chips" id="edPri">${PRIORITIES.map((p) => `
        <button class="chip ${item.priority === p ? 'active' : ''}" data-pri="${p}" style="${item.priority === p ? 'background:#16181d' : ''}">${p}</button>`).join('')}</div></div>
      <div class="field"><label>Photos</label><div class="thumbs" id="edThumbs"></div></div>
      <div class="field"><label>Handwritten note</label>
        <div class="inkpad-wrap"><canvas class="inkpad" id="edInk"></canvas></div>
        <div class="inkpad-tools"><button class="btn" id="inkUndo"><svg class="ic sm"><use href="#i-undo"/></svg>Undo</button><button class="btn" id="inkClear">Clear</button><span class="muted small" style="align-self:center">Write with Apple Pencil or finger</span></div>
      </div>
      <div class="field"><button class="btn lock-item ${item.locked ? 'active' : ''}" id="edLock"><svg class="ic"><use href="#${item.locked ? 'i-lock' : 'i-unlock'}"/></svg><span>${item.locked ? 'Locked in place — tap to unlock' : 'Lock position'}</span></button></div>
      <div class="field"><label>See-through for this item</label>
        <div class="chips" id="edOpac">${[['Default', null], ['Solid', 1], ['70%', 0.7], ['45%', 0.45], ['25%', 0.25]].map(([n, v]) => { const on = (item.opacity ?? null) === v; return `<button class="chip ${on ? 'active' : ''}" data-iop="${v ?? ''}" style="${on ? 'background:#16181d' : ''}">${n}</button>`; }).join('')}</div>
        <div class="muted small" style="margin-top:5px">Default follows the See-through setting in the toolbar.</div></div>
      <div class="field"><label>Size of this item</label>
        <div class="row"><input type="range" id="edScale" min="0.3" max="4" step="0.05" value="${item.scale || 1}"><span id="edScaleV" style="min-width:48px;text-align:right">${Math.round((item.scale || 1) * 100)}%</span><button class="btn" id="edScaleReset">Reset</button></div></div>
      <div class="field"><label>Typed note</label><textarea class="note" id="edNote" placeholder="Type, or tap the 🎤 on the keyboard to dictate">${esc(item.note || '')}</textarea></div>
      ${sym ? `
      <div class="field"><label>Symbol</label>
        <div class="row" style="margin-bottom:10px">${symbolSVG(sym, color, item.rotation || 0, 56)}<button class="btn" id="edChangeSym">Change symbol</button></div>
        ${sym.camera ? `
        <div class="field-label">Direction</div>
        <div class="row"><button class="btn iconbtn" id="rotL" aria-label="Rotate left"><svg class="ic" style="transform:scaleX(-1)"><use href="#i-rotate"/></svg></button>
          <input type="range" id="edRot" min="-180" max="180" step="5" value="${item.rotation || 0}">
          <button class="btn iconbtn" id="rotR" aria-label="Rotate right"><svg class="ic"><use href="#i-rotate"/></svg></button></div>
        <label class="switch" style="margin-top:10px"><input type="checkbox" id="edFov" ${item.fov ? 'checked' : ''}> Show field of view</label>` : ''}
      </div>` : ''}
    </div>`);

  const save = async () => { item.updatedAt = Date.now(); await db.put('items', item); refreshPage(); touchProject(); };

  $('#edCats', sh).onclick = (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    item.category = item.category === b.dataset.cat ? null : b.dataset.cat;
    $$('[data-cat]', sh).forEach((x) => { const on = x.dataset.cat === item.category; x.classList.toggle('active', on); x.style.background = on ? catColor(x.dataset.cat) : ''; });
    $('.sheet-head .badge', sh).style.background = itemColor(item);
    save();
  };
  const scl = $('#edScale', sh);
  scl.oninput = () => { item.scale = +scl.value; $('#edScaleV', sh).textContent = Math.round(item.scale * 100) + '%'; refreshPage(); };
  scl.onchange = save;
  $('#edOpac', sh).onclick = (e) => {
    const b = e.target.closest('[data-iop]'); if (!b) return;
    item.opacity = b.dataset.iop === '' ? null : +b.dataset.iop;
    $$('[data-iop]', sh).forEach((x) => { const on = x === b; x.classList.toggle('active', on); x.style.background = on ? '#16181d' : ''; });
    save();
  };
  $('#edLock', sh).onclick = () => {
    item.locked = !item.locked;
    const b = $('#edLock', sh);
    b.classList.toggle('active', item.locked);
    b.innerHTML = `<svg class="ic"><use href="#${item.locked ? 'i-lock' : 'i-unlock'}"/></svg><span>${item.locked ? 'Locked in place — tap to unlock' : 'Lock position'}</span>`;
    save();
    toast(item.locked ? `#${item.number} locked in place` : `#${item.number} can be moved`, 1500);
  };
  $('#edScaleReset', sh).onclick = () => { item.scale = 1; scl.value = 1; $('#edScaleV', sh).textContent = '100%'; refreshPage(); save(); };
  // ---- issues
  const setCatChips = () => {
    $$('[data-cat]', sh).forEach((x) => { const on = x.dataset.cat === item.category; x.classList.toggle('active', on); x.style.background = on ? catColor(x.dataset.cat) : ''; });
    $('.sheet-head .badge', sh).style.background = itemColor(item);
  };
  const openGroups = new Set();
  const renderIssues = () => {
    const box = $('#edIssues', sh);
    if (!box) return;
    const sel = item.issues || [];
    const chip = (label, extra = '') => `<button class="chip issue ${sel.includes(label) ? 'active' : ''}" data-issue="${esc(label)}">${esc(label)}${extra}</button>`;
    const recent = (S.settings.recentIssues || []).filter((l) => !sel.includes(l)).slice(0, 6);
    const custom = S.settings.customIssues || [];
    let html = '';
    if (sel.length) html += `<div class="chips issue-sel">${sel.map((l) => chip(l, ' ✕')).join('')}</div>`;
    if (recent.length) html += `<div class="issue-sub">Recent</div><div class="chips">${recent.map((l) => chip(l)).join('')}</div>`;
    const groups = [...ISSUE_GROUPS, ...(custom.length ? [{ name: 'My issues', custom: true, items: custom.map((label) => ({ label })) }] : [])];
    html += groups.map((g) => {
      const n = g.items.filter((i) => sel.includes(i.label)).length;
      return `<details class="issue-group" data-g="${esc(g.name)}" ${openGroups.has(g.name) ? 'open' : ''}><summary>${esc(g.name)}${n ? ` <span class="badge">${n}</span>` : ''}</summary>
        <div class="chips">${g.items.map((i) => chip(i.label) + (g.custom ? `<button class="chip-del" data-del-issue="${esc(i.label)}" aria-label="Remove ${esc(i.label)} from my list">✕</button>` : '')).join('')}</div></details>`;
    }).join('');
    html += `<div class="row issue-add"><input id="edNewIssue" placeholder="Add your own issue…" autocomplete="off"><button class="btn" id="edAddIssue">Add</button></div>`;
    box.innerHTML = html;
    $$('details', box).forEach((d) => d.addEventListener('toggle', () => { d.open ? openGroups.add(d.dataset.g) : openGroups.delete(d.dataset.g); }));
    const add = () => {
      const v = $('#edNewIssue', box).value.trim();
      if (!v) return;
      if (!issueByLabel(v) && !(S.settings.customIssues || []).includes(v)) setSetting('customIssues', [...(S.settings.customIssues || []), v]);
      toggleIssue(v, true);
    };
    $('#edAddIssue', box).onclick = add;
    $('#edNewIssue', box).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  };
  const toggleIssue = (label, forceOn = false) => {
    const sel = item.issues || [];
    const on = forceOn || !sel.includes(label);
    item.issues = on ? [...new Set([...sel, label])] : sel.filter((l) => l !== label);
    if (on) {
      setSetting('recentIssues', [label, ...(S.settings.recentIssues || []).filter((l) => l !== label)].slice(0, 12));
      const def = issueByLabel(label)?.cat;
      if (!item.category && def) { item.category = def; setCatChips(); }
    }
    renderIssues();
    save();
  };
  $('#edIssues', sh).addEventListener('click', (e) => {
    const del = e.target.closest('[data-del-issue]');
    if (del) { setSetting('customIssues', (S.settings.customIssues || []).filter((l) => l !== del.dataset.delIssue)); renderIssues(); return; }
    const b = e.target.closest('[data-issue]');
    if (b) toggleIssue(b.dataset.issue);
  });
  renderIssues();

  $('#edPri', sh).onclick = (e) => {
    const b = e.target.closest('[data-pri]'); if (!b) return;
    item.priority = item.priority === b.dataset.pri ? null : b.dataset.pri;
    $$('[data-pri]', sh).forEach((x) => { const on = x.dataset.pri === item.priority; x.classList.toggle('active', on); x.style.background = on ? '#16181d' : ''; });
    save();
  };
  const note = $('#edNote', sh);
  let noteTimer;
  const flushNote = () => { clearTimeout(noteTimer); if (item.note !== note.value) { item.note = note.value; save(); } };
  note.addEventListener('input', () => { clearTimeout(noteTimer); noteTimer = setTimeout(flushNote, 500); });
  note.addEventListener('blur', flushNote);
  S._noteFlush = flushNote;

  $('#edDel', sh).onclick = async () => {
    const n = item.photoIds?.length || 0;
    if (await confirmBox(`Delete #${item.number}?`, `This removes the ${itemTitle(item).toLowerCase()}${n ? ` and its ${n} photo${n > 1 ? 's' : ''}` : ''}. You can undo this.`)) {
      S._noteFlush = null;
      await deleteItem(item);
      toast('Deleted — tap Undo to restore');
    }
  };

  // photos
  const renderThumbs = async () => {
    const box = $('#edThumbs', sh);
    if (!box) return;
    const urls = await Promise.all((item.photoIds || []).map(photoURL));
    box.innerHTML = urls.map((u, i) => `<img src="${u}" data-i="${i}" alt="Photo ${i + 1}">`).join('') +
      `<button class="thumb-add" id="addCam"><svg class="ic"><use href="#i-camera"/></svg>Take photo</button>
       <button class="thumb-add" id="addLib"><svg class="ic"><use href="#i-image"/></svg>From library</button>`;
    $$('img', box).forEach((im) => im.onclick = () => viewPhoto(item, +im.dataset.i, renderThumbs));
    $('#addCam', box).onclick = () => startCamera({ mode: 'add', itemId: item.id });
    $('#addLib', box).onclick = () => { S.pendingCam = { mode: 'add', itemId: item.id }; const l = $('#libInput'); l.value = ''; l.click(); };
  };
  renderThumbs();

  // handwriting
  const pad = new InkPad($('#edInk', sh), item.ink, (ink) => { item.ink = ink; save(); });
  S.inkpad = pad;
  $('#inkUndo', sh).onclick = () => pad.undo();
  $('#inkClear', sh).onclick = () => pad.clear();

  if (sym) {
    $('#edChangeSym', sh).onclick = () => {
      const groups = [...new Set(SYMBOLS.map((s) => s.group))];
      const c = openModal(`${modalHead('Change symbol')}<div class="modal-body">` + groups.map((g) => `
        <div class="sym-group"><h4>${g}</h4><div class="sym-grid">${SYMBOLS.filter((s) => s.group === g).map((s) => `
          <button class="sym-btn ${s.id === item.symbol ? 'active' : ''}" data-sym="${s.id}">${symbolSVG(s, color, 0, 46)}<span>${esc(s.name)}</span></button>`).join('')}
        </div></div>`).join('') + '</div>', { wide: true });
      $$('[data-sym]', c).forEach((b) => b.onclick = async () => {
        item.symbol = b.dataset.sym;
        const ns = symById(item.symbol);
        if (!ns.camera) item.fov = false;
        closeModal(); await save(); openEditor(item.id);
      });
    };
    if (sym.camera) {
      const rot = $('#edRot', sh);
      const setRot = (v) => { v = ((v + 540) % 360) - 180; item.rotation = v; rot.value = v; refreshPage(); };
      rot.oninput = () => setRot(+rot.value);
      rot.onchange = save;
      $('#rotL', sh).onclick = () => { setRot((item.rotation || 0) - 45); save(); };
      $('#rotR', sh).onclick = () => { setRot((item.rotation || 0) + 45); save(); };
      $('#edFov', sh).onchange = (e) => { item.fov = e.target.checked; save(); };
    }
  }
}

async function viewPhoto(item, index, after) {
  const pid = item.photoIds[index];
  const pv = $('#photoView');
  $('#photoViewImg').src = await photoURL(pid);
  $('#photoViewCap').textContent = `#${item.number} · photo ${index + 1} of ${item.photoIds.length}`;
  pv.classList.remove('hidden');
  $('#photoViewClose').onclick = () => pv.classList.add('hidden');
  $('#photoViewDel').onclick = async () => {
    if (!(await confirmBox('Delete photo?', 'This photo will be permanently removed.'))) return;
    item.photoIds.splice(index, 1);
    await db.del('photos', pid);
    dropPhotoURL(pid);
    item.updatedAt = Date.now();
    await db.put('items', item);
    pv.classList.add('hidden');
    refreshPage();
    after?.();
  };
}

// ---------------------------------------------------------------- findings list
async function openFindings() {
  const filters = [{ id: 'all', name: 'All' }, ...CATEGORIES, { id: 'none', name: 'No category' }, { id: 'devices', name: 'All devices' }];
  const sh = openSheet('findings', `
    <div class="sheet-head"><h2>Findings</h2><button class="btn" data-close-sheet>Close</button></div>
    <div class="sheet-body">
      <div class="chips filter-chips" id="fFilters">${filters.map((f) => `<button class="chip ${S.findFilter === f.id ? 'active' : ''}" data-f="${f.id}" style="${S.findFilter === f.id ? 'background:#16181d' : ''}">${esc(f.name)}</button>`).join('')}</div>
      <div id="fList"></div>
    </div>`);
  $('#fFilters', sh).onclick = (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    S.findFilter = b.dataset.f;
    openFindings();
  };
  const f = S.findFilter;
  let list = S.items.filter((it) => {
    if (f === 'devices') return it.kind === 'symbol';
    if (!isFinding(it)) return false;
    if (f === 'all') return true;
    if (f === 'none') return !it.category;
    return it.category === f;
  });
  list.sort((a, b) => a.number - b.number);
  const box = $('#fList', sh);
  if (!list.length) { box.innerHTML = `<p class="muted">Nothing here yet. Use <b>Photo</b> or <b>Note</b> to record findings while you walk the site.</p>`; return; }
  const order = new Map(allPages().map((x, i) => [pageKey(x.d.id, x.p), i]));
  list.sort((a, b) => (order.get(pageKey(a.drawingId, a.page)) - order.get(pageKey(b.drawingId, b.page))) || a.number - b.number);
  let html = '', lastKey = '';
  for (const it of list) {
    const k = pageKey(it.drawingId, it.page);
    if (k !== lastKey) {
      const d = S.drawings.find((x) => x.id === it.drawingId);
      html += `<div class="group-head">${esc(d ? fullPageLabel(d, it.page) : '')}</div>`;
      lastKey = k;
    }
    const cat = catById(it.category);
    const sub = [(it.issues || []).join(', '), it.priority ? it.priority + ' priority' : '', it.note, it.ink?.strokes?.length ? '✍︎ handwritten note' : ''].filter(Boolean).join(' · ');
    html += `<div class="finding" data-id="${it.id}"><span class="num" style="background:${itemColor(it)}">${it.number}</span>
      <div class="body"><div class="title">${esc(cat?.name || itemTitle(it))}${cat && it.kind === 'symbol' ? ` · ${esc(itemTitle(it))}` : ''}</div><div class="sub">${esc(sub || (it.photoIds?.length ? '' : 'No details yet'))}</div></div>
      ${it.photoIds?.length ? `<img data-ph="${it.photoIds[0]}" alt="">` : ''}</div>`;
  }
  box.innerHTML = html;
  $$('img[data-ph]', box).forEach(async (im) => { im.src = await photoURL(im.dataset.ph); });
  $$('.finding', box).forEach((row) => row.onclick = async () => {
    const it = S.items.find((i) => i.id === row.dataset.id);
    if (!onPage(it)) await gotoPage(it.drawingId, it.page);
    viewer.centerOn(it.x, it.y);
    openEditor(it.id);
  });
}

// ---------------------------------------------------------------- pages navigator
async function pagesModal() {
  const counts = {};
  for (const it of S.items) counts[pageKey(it.drawingId, it.page)] = (counts[pageKey(it.drawingId, it.page)] || 0) + 1;
  const c = openModal(`${modalHead('Drawings')}<div class="modal-body">` + S.drawings.map((d) => `
    <div class="drawing-head"><h3>${esc(d.name)} <span class="muted small">· ${d.pageCount} page${d.pageCount > 1 ? 's' : ''}</span></h3>
      <button class="btn ghost" data-rename-d="${d.id}">Rename</button><button class="btn ghost danger" data-del-d="${d.id}">Remove</button></div>
    <div class="page-list">${Array.from({ length: d.pageCount }, (_, i) => i + 1).map((p) => `
      <div class="page-tile ${S.cur?.drawingId === d.id && S.cur.page === p ? 'active' : ''}" data-d="${d.id}" data-p="${p}">
        <div class="th"><img data-th="${d.id}:${p}" alt=""></div>
        <div class="cap"><span>${esc(pageLabel(d, p))}</span>${counts[pageKey(d.id, p)] ? `<span class="cnt">${counts[pageKey(d.id, p)]} items</span>` : ''}</div>
      </div>`).join('')}</div>`).join('') +
    `</div><div class="modal-foot"><span class="muted small" style="margin-right:auto;align-self:center">Long-press a page to rename it (e.g. “E-101”)</span><button class="btn primary" id="pmAdd"><svg class="ic"><use href="#i-plus"/></svg>Add PDF drawings</button></div>`, { wide: true });

  $('#pmAdd', c).onclick = () => { closeModal(); pickPdfs(); };
  $$('.page-tile', c).forEach((t) => {
    let lp, longPressed = false;
    t.addEventListener('pointerdown', () => { longPressed = false; lp = setTimeout(() => { longPressed = true; renamePage(t.dataset.d, +t.dataset.p); }, 650); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) t.addEventListener(ev, () => clearTimeout(lp));
    t.addEventListener('click', () => { if (longPressed) return; closeModal(); gotoPage(t.dataset.d, +t.dataset.p); });
  });
  $$('[data-rename-d]', c).forEach((b) => b.onclick = async () => {
    const d = S.drawings.find((x) => x.id === b.dataset.renameD);
    const name = prompt('Drawing name', d.name);
    if (!name) return;
    d.name = name.trim();
    const full = await db.get('drawings', d.id); full.name = d.name; await db.put('drawings', full);
    if (S.cur?.drawingId === d.id) $('#pageTitle').textContent = fullPageLabel(d, S.cur.page);
    pagesModal();
  });
  $$('[data-del-d]', c).forEach((b) => b.onclick = async () => {
    const d = S.drawings.find((x) => x.id === b.dataset.delD);
    const n = S.items.filter((i) => i.drawingId === d.id).length;
    if (!(await confirmBox('Remove drawing?', `“${esc(d.name)}” will be removed from this project${n ? `, along with ${n} placed items/photos and all markups on it` : ''}. This cannot be undone.`, 'Remove'))) return;
    for (const it of S.items.filter((i) => i.drawingId === d.id)) await deleteItem(it, { undoable: false });
    for (const m of S.marks.filter((m) => m.drawingId === d.id)) await db.del('marks', m.id);
    S.marks = S.marks.filter((m) => m.drawingId !== d.id);
    await db.del('drawings', d.id);
    S.drawings = S.drawings.filter((x) => x.id !== d.id);
    S.pdfs.get(d.id)?.then((p) => p.destroy()).catch(() => {});
    S.pdfs.delete(d.id);
    S.undo = []; S.redo = []; updateUndoButtons();
    if (S.cur?.drawingId === d.id) { S.cur = null; if (S.drawings.length) await gotoPage(S.drawings[0].id, 1); else showEmptyStage(); }
    updateFindCount();
    pagesModal();
  });

  // thumbnails, rendered lazily one at a time
  const imgs = $$('img[data-th]', c);
  for (const im of imgs) {
    if (!document.body.contains(im)) return;
    const key = im.dataset.th;
    if (!S.thumbs.has(key)) {
      try {
        const [did, p] = key.split(':');
        const pdf = await getPdf(did);
        const pg = await pdf.getPage(+p);
        const v1 = pg.getViewport({ scale: 1 });
        const sc = 260 / Math.max(v1.width, v1.height);
        const v = pg.getViewport({ scale: sc });
        const cv = document.createElement('canvas');
        cv.width = Math.ceil(v.width); cv.height = Math.ceil(v.height);
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
        await pg.render({ canvasContext: ctx, canvas: cv, viewport: v }).promise;
        S.thumbs.set(key, cv.toDataURL('image/jpeg', 0.7));
        cv.width = cv.height = 0;
      } catch { S.thumbs.set(key, ''); }
    }
    im.src = S.thumbs.get(key);
  }
}

async function renamePage(drawingId, page) {
  const d = S.drawings.find((x) => x.id === drawingId);
  const name = prompt('Sheet name for this page (e.g. E-101 First Floor)', pageLabel(d, page));
  if (name === null) return;
  d.pageNames ||= {};
  if (name.trim()) d.pageNames[page] = name.trim(); else delete d.pageNames[page];
  const full = await db.get('drawings', d.id); full.pageNames = d.pageNames; await db.put('drawings', full);
  if (S.cur?.drawingId === d.id && S.cur.page === page) $('#pageTitle').textContent = fullPageLabel(d, page);
  pagesModal();
}

// ---------------------------------------------------------------- menu
function openMenu() {
  const sc = S.project.symbolScale || 1;
  const c = openModal(`${modalHead('Options')}<div class="modal-body">
    <div class="menu-list">
      <button id="mFit" class="phone-only">Fit drawing to screen</button>
      <button id="mRedo" class="phone-only" ${S.redo.length ? '' : 'disabled'}>Redo</button>
      <button id="mInfo">Project info</button>
      <button id="mAdd">Add PDF drawings</button>
      <button id="mBackup">Back up this project (.zip)</button>
    </div>
    <div class="field" style="margin-top:18px"><label>Symbol & pin size on drawings</label>
      <div class="chips" id="mScale">${[['Tiny', 0.5], ['Small', 0.8], ['Normal', 1], ['Large', 1.5], ['X-Large', 2.5]].map(([n, v]) => `<button class="chip ${Math.abs(sc - v) < 0.01 ? 'active' : ''}" data-v="${v}" style="${Math.abs(sc - v) < 0.01 ? 'background:#16181d' : ''}">${n}</button>`).join('')}</div></div>
    <div class="field"><label>See-through (lets the drawing show through symbols)</label>
      <div class="chips" id="mOpac">${OPACITIES.map((v) => { const on = Math.abs((S.project.symbolOpacity ?? 1) - v) < 0.01; return `<button class="chip ${on ? 'active' : ''}" data-o="${v}" style="${on ? 'background:#16181d' : ''}">${v === 1 ? 'Solid' : Math.round(v * 100) + '%'}</button>`; }).join('')}</div></div>
    <div class="field"><label>New symbols get category</label>
      <div class="chips" id="mDefCat"><button class="chip ${!S.settings.defaultSymbolCategory ? 'active' : ''}" data-c="" style="${!S.settings.defaultSymbolCategory ? 'background:#16181d' : ''}">None</button>${CATEGORIES.filter((x) => ['existing', 'proposed', 'relocate'].includes(x.id)).map((x) => `<button class="chip ${S.settings.defaultSymbolCategory === x.id ? 'active' : ''}" data-c="${x.id}" style="${S.settings.defaultSymbolCategory === x.id ? `background:${x.color}` : ''}">${x.name}</button>`).join('')}</div></div>
    <label class="switch"><input type="checkbox" id="mAfterPhoto" ${S.settings.openAfterPhoto !== false ? 'checked' : ''}> Open details after taking a photo</label><br>
    <label class="switch"><input type="checkbox" id="mOnCheck" ${S.settings.openOnCheck ? 'checked' : ''}> Open details after placing a check stamp</label><br>
    <label class="switch"><input type="checkbox" id="mOnSym" ${S.settings.openOnSymbol ? 'checked' : ''}> Open details after placing a symbol</label><br>
    <label class="switch"><input type="checkbox" id="mFinger" ${S.settings.fingerDraw ? 'checked' : ''}> Allow drawing with finger (when no Pencil)</label>
  </div>`);
  $('#mFit', c).onclick = () => { closeModal(); viewer.fit(); };
  $('#mRedo', c).onclick = () => { closeModal(); redo(); };
  $('#mInfo', c).onclick = () => { closeModal(); projectForm(S.project); };
  $('#mAdd', c).onclick = () => { closeModal(); pickPdfs(); };
  $('#mBackup', c).onclick = () => { closeModal(); backupProject(S.project.id); };
  $('#mScale', c).onclick = (e) => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    setSymbolScale(+b.dataset.v);
    openMenu();
  };
  $('#mOpac', c).onclick = (e) => {
    const b = e.target.closest('[data-o]'); if (!b) return;
    setSymbolOpacity(+b.dataset.o); openMenu();
  };
  $('#mDefCat', c).onclick = (e) => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    setSetting('defaultSymbolCategory', b.dataset.c || null); openMenu();
  };
  $('#mAfterPhoto', c).onchange = (e) => setSetting('openAfterPhoto', e.target.checked);
  $('#mOnSym', c).onchange = (e) => setSetting('openOnSymbol', e.target.checked);
  $('#mOnCheck', c).onchange = (e) => setSetting('openOnCheck', e.target.checked);
  $('#mFinger', c).onchange = (e) => { setSetting('fingerDraw', e.target.checked); viewer.fingerDraw = e.target.checked; };
}
function setSetting(k, v) { S.settings[k] = v; db.setSetting(k, v); }

// ---------------------------------------------------------------- report & backup (lazy-loaded)
async function reportDialog() {
  if (!S.project) return;
  if (S._noteFlush) S._noteFlush();
  const findings = S.items.filter(isFinding);
  const c = openModal(`${modalHead('Create report')}<div class="modal-body">
    <p>Creates a Word document (.docx) with a cover page, summary, every finding with its photos and notes, a device count, and the marked-up drawings.</p>
    <div class="form-grid">
      <label class="full">Report title<input id="rTitle" value="${esc(S.project.reportTitle || 'Site Visit Report')}"></label>
      <label class="full">Summary / general comments (optional)<textarea id="rSummary" rows="3">${esc(S.project.summary || '')}</textarea></label>
    </div>
    <div style="margin-top:14px">
      <label class="switch"><input type="checkbox" id="rDrawings" checked> Include marked-up drawings</label><br>
      <label class="switch"><input type="checkbox" id="rAllPages"> Include drawings with no markups too</label><br>
      <label class="switch"><input type="checkbox" id="rCrops" checked> Show a location close-up for each finding</label><br>
      <label class="switch"><input type="checkbox" id="rDevices" checked> Include device count table</label>
    </div>
    <p class="muted small">${findings.length} findings · ${S.items.reduce((n, i) => n + (i.photoIds?.length || 0), 0)} photos</p>
    <div id="rProg" class="hidden"><div class="progress"><i></i></div><div class="muted small" id="rProgText"></div></div>
  </div>
  <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="rGo">Create Word report</button></div>`);
  $('#rGo', c).onclick = async () => {
    const opts = {
      title: $('#rTitle', c).value.trim() || 'Site Visit Report',
      summary: $('#rSummary', c).value.trim(),
      drawings: $('#rDrawings', c).checked,
      allPages: $('#rAllPages', c).checked,
      crops: $('#rCrops', c).checked,
      devices: $('#rDevices', c).checked,
    };
    S.project.reportTitle = opts.title; S.project.summary = opts.summary; touchProject();
    $('#rGo', c).disabled = true;
    $('#rProg', c).classList.remove('hidden');
    const prog = (frac, text) => { const i = $('#rProg i', c); if (i) i.style.width = Math.round(frac * 100) + '%'; const t = $('#rProgText', c); if (t) t.textContent = text; };
    try {
      const { buildReport } = await import('./report.js');
      const blob = await buildReport({
        project: S.project, drawings: S.drawings, marks: S.marks, items: S.items,
        getPdf, pageLabel, isFinding, itemTitle, resizeImage,
        getPhoto: (id) => db.get('photos', id),
      }, opts, prog);
      const name = `${safeName(S.project.name)} - ${opts.title} - ${S.project.date || today()}.docx`;
      deliverFile(blob, name, 'Report ready');
    } catch (e) {
      console.error(e);
      prog(0, '');
      toast('Report failed: ' + (e.message || e), 5000);
      const g = $('#rGo', c); if (g) g.disabled = false;
    }
  };
}

const safeName = (s) => (s || 'Project').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80);

// Show a "Save / Share" dialog. Sharing needs a fresh tap on iPad, so we ask for one.
function deliverFile(blob, filename, title) {
  const url = URL.createObjectURL(blob);
  const file = new File([blob], filename, { type: blob.type });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const c = openModal(`${modalHead(title)}<div class="modal-body">
    <p><b>${esc(filename)}</b><br><span class="muted">${(blob.size / 1048576).toFixed(1)} MB</span></p>
    <p class="muted small">${canShare ? 'Tap <b>Share / Save</b> and choose <b>Save to Files</b>, Mail, Teams, OneDrive, or open it in Word.' : 'Tap Download to save the file.'}</p>
  </div><div class="modal-foot">
    <a class="btn" href="${url}" download="${esc(filename)}">Download</a>
    ${canShare ? '<button class="btn primary" id="dShare">Share / Save</button>' : ''}
  </div>`, { onClose: () => setTimeout(() => URL.revokeObjectURL(url), 60000) });
  $('#dShare', c)?.addEventListener('click', async () => {
    try { await navigator.share({ files: [file], title: filename }); }
    catch (e) { if (e.name !== 'AbortError') toast('Sharing failed — try Download'); }
  });
}

async function backupProject(id) {
  try {
    toast('Preparing backup…', 8000);
    const { exportProject } = await import('./backup.js');
    const { blob, name } = await exportProject(id);
    deliverFile(blob, name, 'Backup ready');
  } catch (e) { console.error(e); toast('Backup failed: ' + (e.message || e), 5000); }
}

$('#zipInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    toast('Importing…', 8000);
    const { importProject } = await import('./backup.js');
    const p = await importProject(f);
    toast(`Imported “${p.name}”`);
    renderProjects();
  } catch (err) { console.error(err); toast('Import failed: ' + (err.message || err), 5000); }
});

// ---------------------------------------------------------------- wire up
$('#btnNewProject').onclick = () => projectForm();
$('#btnImport').onclick = () => { const z = $('#zipInput'); z.value = ''; z.click(); };
$('#btnHome').onclick = showHome;
$('#btnPages').onclick = () => S.drawings.length ? pagesModal() : pickPdfs();
$('#btnPrev').onclick = () => stepPage(-1);
$('#btnNext').onclick = () => stepPage(1);
$('#btnUndo').onclick = undo;
$('#btnRedo').onclick = redo;
$('#btnFit').onclick = () => viewer?.fit();
$('#btnFindings').onclick = () => (S.sheet === 'findings' ? closeSheet() : openFindings());
$('#btnReport').onclick = reportDialog;
$('#btnMenu').onclick = openMenu;
$('#btnAddPdfEmpty').onclick = pickPdfs;

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  if (e.key === 'Escape') { closeModal(); closeSheet(); }
});

// iPadOS can leave the page scrolled after the on-screen keyboard closes,
// which pushes the top bar under the status bar (where the system blurs it).
// The app never scrolls as a whole, so always snap it back.
function resetPageScroll() {
  if (window.scrollY || window.scrollX || document.documentElement.scrollTop || document.body.scrollTop) {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }
}
document.addEventListener('focusout', () => setTimeout(resetPageScroll, 60));
window.addEventListener('scroll', resetPageScroll, { passive: true });
window.visualViewport?.addEventListener('resize', () => setTimeout(resetPageScroll, 60));
document.addEventListener('visibilitychange', () => { if (!document.hidden) resetPageScroll(); });

async function init() {
  const keys = ['openOnCheck', 'recentIssues', 'customIssues', 'preparedBy', 'company', 'fingerDraw', 'openAfterPhoto', 'openOnSymbol', 'defaultSymbolCategory', 'seenPalette'];
  for (const k of keys) S.settings[k] = await db.getSetting(k, undefined);
  const rs = await db.getSetting('recentSymbols', null);
  if (Array.isArray(rs) && rs.length) { S.recentSymbols = rs.filter(symById); S.symbolId = S.recentSymbols[0] || S.symbolId; }
  const tp = await db.getSetting('toolPrefs', null);
  if (tp) { Object.assign(S.pen, tp.pen); Object.assign(S.hl, tp.hl); }
  await showHome();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }
}
init();

// exposed for testing
window.__sitewalk = { S, get viewer() { return viewer; }, openProject, gotoPage, createItem, onPhotos };
