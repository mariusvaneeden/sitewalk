// Back up / restore a whole project as a .zip file.
import * as db from './db.js';

let jszipP;
function loadJSZip() {
  jszipP ||= new Promise((resolve, reject) => {
    if (window.JSZip) return resolve(window.JSZip);
    const s = document.createElement('script');
    s.src = new URL('../vendor/jszip.min.js', import.meta.url).href;
    s.onload = () => resolve(window.JSZip);
    s.onerror = () => reject(new Error('Could not load zip library'));
    document.head.append(s);
  });
  return jszipP;
}

export async function exportProject(projectId) {
  const JSZip = await loadJSZip();
  const zip = new JSZip();
  const project = await db.get('projects', projectId);
  const drawings = await db.byProject('drawings', projectId);
  const marks = await db.byProject('marks', projectId);
  const items = await db.byProject('items', projectId);
  const photos = await db.byProject('photos', projectId);
  const meta = {
    format: 'sitewalk-backup', version: 1, exportedAt: new Date().toISOString(),
    project, marks, items,
    drawings: drawings.map(({ file, ...d }) => d),
    photos: photos.map(({ blob, ...p }) => p),
  };
  zip.file('project.json', JSON.stringify(meta));
  for (const d of drawings) zip.file(`drawings/${d.id}.pdf`, d.file);
  for (const p of photos) zip.file(`photos/${p.id}.jpg`, p.blob);
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', mimeType: 'application/zip' });
  const date = new Date().toISOString().slice(0, 10);
  const name = `${(project.name || 'Project').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80)} - backup ${date}.zip`;
  return { blob, name };
}

export async function importProject(file) {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(file);
  const metaFile = zip.file('project.json');
  if (!metaFile) throw new Error('This is not a SiteWalk backup');
  const meta = JSON.parse(await metaFile.async('string'));
  if (meta.format !== 'sitewalk-backup') throw new Error('This is not a SiteWalk backup');
  // fresh ids so a backup can be imported next to the original
  const map = new Map();
  const nid = (old) => { if (!old) return old; if (!map.has(old)) map.set(old, db.uid()); return map.get(old); };
  const project = { ...meta.project, id: nid(meta.project.id), updatedAt: Date.now() };
  const existing = (await db.all('projects')).map((p) => p.name);
  if (existing.includes(project.name)) project.name += ' (restored)';
  if (project.lastPage) project.lastPage = { ...project.lastPage, drawingId: nid(project.lastPage.drawingId) };
  for (const d of meta.drawings) {
    const f = zip.file(`drawings/${d.id}.pdf`);
    if (!f) continue;
    const file = new Blob([await f.async('arraybuffer')], { type: 'application/pdf' });
    await db.put('drawings', { ...d, id: nid(d.id), projectId: project.id, file });
  }
  for (const p of meta.photos) {
    const f = zip.file(`photos/${p.id}.jpg`);
    if (!f) continue;
    const blob = new Blob([await f.async('arraybuffer')], { type: 'image/jpeg' });
    await db.put('photos', { ...p, id: nid(p.id), projectId: project.id, itemId: nid(p.itemId), blob });
  }
  for (const m of meta.marks) await db.put('marks', { ...m, id: nid(m.id), projectId: project.id, drawingId: nid(m.drawingId) });
  for (const it of meta.items) {
    await db.put('items', { ...it, id: nid(it.id), projectId: project.id, drawingId: nid(it.drawingId), photoIds: (it.photoIds || []).map(nid) });
  }
  await db.put('projects', project);
  return project;
}
