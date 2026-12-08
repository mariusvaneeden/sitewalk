// Symbol library and finding categories.
// Symbols are drawn in a 100x100 box centred on 0,0 and use currentColor.
// Rotation 0 = pointing right.

export const CATEGORIES = [
  { id: 'deficiency', name: 'Deficiency', color: '#d62828' },
  { id: 'incomplete', name: 'Incomplete / Not Installed', color: '#e07b00' },
  { id: 'damaged', name: 'Damaged / Not Working', color: '#7f1d1d' },
  { id: 'existing', name: 'Existing / Installed OK', color: '#1a7f37' },
  { id: 'proposed', name: 'Proposed Device', color: '#8250df' },
  { id: 'relocate', name: 'Remove / Relocate', color: '#8a5a00' },
  { id: 'recommendation', name: 'Recommendation', color: '#1f6feb' },
  { id: 'observation', name: 'Observation', color: '#57606a' },
  { id: 'lifesafety', name: 'Life Safety / Code', color: '#be185d' },
  { id: 'followup', name: 'Follow-up / RFI', color: '#0e7490' },
];

// Quick-pick issues for security site walks. `cat` is the status set
// automatically when an issue is picked on an item that has no status yet.
const I = (label, cat) => ({ label, cat });
export const ISSUE_GROUPS = [
  { name: 'Devices', items: [
    I('Device installed', 'existing'), I('Missing device', 'incomplete'), I('Missing card reader', 'incomplete'),
    I('Missing camera', 'incomplete'), I('Missing door position switch', 'incomplete'), I('Missing REX', 'incomplete'),
    I('Missing electrified lock / strike', 'incomplete'), I('Missing intercom / call station', 'incomplete'),
    I('Missing intrusion device', 'incomplete'), I('Wrong device type', 'deficiency'), I('Wrong location / height', 'deficiency'),
    I('Device not mounted / loose', 'deficiency'), I('Device damaged', 'damaged'), I('Device not working / offline', 'damaged'),
    I('Device not labeled', 'deficiency'),
  ] },
  { name: 'Infrastructure', items: [
    I('Infrastructure installed', 'existing'), I('Missing backbox', 'incomplete'), I('Missing conduit', 'incomplete'),
    I('Conduit not stubbed to ceiling', 'incomplete'), I('Missing pull string', 'incomplete'), I('Cable not pulled', 'incomplete'),
    I('Cable not terminated', 'incomplete'), I('Cable not labeled', 'deficiency'), I('Missing service loop', 'deficiency'),
    I('Cable not supported (J-hooks)', 'deficiency'), I('Missing firestopping', 'lifesafety'), I('Missing 120V power', 'incomplete'),
    I('Missing power supply', 'incomplete'), I('Missing network drop', 'incomplete'), I('Missing grounding', 'deficiency'),
  ] },
  { name: 'Door hardware', items: [
    I('Missing power transfer hinge', 'incomplete'), I('Door does not close / latch', 'deficiency'),
    I('Hardware incompatible', 'deficiency'), I('Door propped / held open', 'deficiency'), I('Missing door closer', 'deficiency'),
    I('Free egress concern', 'lifesafety'),
  ] },
  { name: 'Cameras & coverage', items: [
    I('Camera view obstructed', 'deficiency'), I('Coverage gap', 'deficiency'), I('Poor lighting for camera', 'deficiency'),
    I('Camera aimed incorrectly', 'deficiency'), I('Privacy concern', 'observation'),
  ] },
  { name: 'Telecom room / head-end', items: [
    I('Rack / panel not installed', 'incomplete'), I('Missing UPS / battery backup', 'incomplete'), I('Room not secured', 'deficiency'),
    I('Poor cable management', 'deficiency'), I('Panel not labeled', 'deficiency'), I('Missing drawings / as-builts at panel', 'deficiency'),
  ] },
  { name: 'General', items: [
    I('Not per drawings', 'deficiency'), I('Ceiling not accessible', 'observation'), I('Coordination needed with other trade', 'followup'),
    I('Work by others', 'observation'), I('Owner decision needed', 'followup'), I('Verify in field', 'followup'),
  ] },
];
export const issueByLabel = (label) => {
  for (const g of ISSUE_GROUPS) for (const i of g.items) if (i.label === label) return i;
  return null;
};
export const NO_CATEGORY_COLOR = '#334155';
export const DEFAULT_SYMBOL_COLOR = '#d62828';
export const PRIORITIES = ['High', 'Medium', 'Low'];

export const catById = (id) => CATEGORIES.find((c) => c.id === id);
export const catColor = (id) => catById(id)?.color || NO_CATEGORY_COLOR;

const W = 'fill="#fff" stroke="currentColor" stroke-width="6" stroke-linejoin="round"';
const txt = (t, size = 30, y = 0) =>
  `<text x="0" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,Helvetica,Arial,sans-serif" font-weight="700" font-size="${size}" fill="currentColor" stroke="none">${t}</text>`;
const sizeFor = (t) => (t.length <= 2 ? 34 : t.length === 3 ? 27 : 22);

const square = (t) => `<rect x="-36" y="-36" width="72" height="72" rx="6" ${W}/>${txt(t, sizeFor(t))}`;
const wide = (t) => `<rect x="-46" y="-28" width="92" height="56" rx="6" ${W}/>${txt(t, sizeFor(t))}`;
const circle = (t) => `<circle r="38" ${W}/>${txt(t, sizeFor(t))}`;
const triangle = (t) => `<path d="M0 -42 L42 32 L-42 32 Z" ${W}/>${txt(t, 26, 10)}`;
const hexagon = (t) => `<path d="M-20 -38 L20 -38 L42 0 L20 38 L-20 38 L-42 0 Z" ${W}/>${txt(t, sizeFor(t))}`;

// Upright parts (text) must not rotate; only `dir` rotates.
export const SYMBOLS = [
  { id: 'cam-fixed', name: 'Fixed Camera', abbr: 'CAM', group: 'Video', camera: true,
    dir: `<rect x="-38" y="-18" width="50" height="36" rx="5" ${W}/><path d="M12 -9 L40 -24 L40 24 L12 9 Z" fill="currentColor" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/>` },
  { id: 'cam-dome', name: 'Dome Camera', abbr: 'DOME', group: 'Video', camera: true,
    dir: `<circle r="36" ${W}/><path d="M6 -24 A24 24 0 0 1 6 24 Z" fill="currentColor"/><path d="M36 0 L48 0" stroke="currentColor" stroke-width="6"/>` },
  { id: 'cam-ptz', name: 'PTZ Camera', abbr: 'PTZ', group: 'Video', camera: true,
    body: `<circle r="38" ${W}/><circle r="28" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="6 5"/>${txt('PTZ', 24)}` },
  { id: 'cam-360', name: '360° / Multi-sensor Camera', abbr: '360', group: 'Video', camera: true,
    body: `<circle r="38" ${W}/><circle r="28" fill="none" stroke="currentColor" stroke-width="3"/>${txt('360', 24)}` },
  { id: 'nvr', name: 'NVR / Recorder', abbr: 'NVR', group: 'Video', body: wide('NVR') },
  { id: 'monitor', name: 'Monitor / Workstation', abbr: 'MON', group: 'Video', body: wide('MON') },

  { id: 'card-reader', name: 'Card Reader', abbr: 'CR', group: 'Access', body: square('CR') },
  { id: 'keypad', name: 'Keypad / Reader w/ PIN', abbr: 'KP', group: 'Access', body: square('KP') },
  { id: 'rex', name: 'Request to Exit', abbr: 'RX', group: 'Access', body: square('RX') },
  { id: 'door-contact', name: 'Door Position Switch', abbr: 'DC', group: 'Access', body: triangle('DC') },
  { id: 'maglock', name: 'Magnetic Lock', abbr: 'ML', group: 'Access', body: wide('ML') },
  { id: 'strike', name: 'Electric Strike', abbr: 'ES', group: 'Access', body: wide('ES') },
  { id: 'elec-lock', name: 'Electrified Lockset', abbr: 'EL', group: 'Access', body: wide('EL') },
  { id: 'acp', name: 'Access Control Panel', abbr: 'ACP', group: 'Access', body: wide('ACP') },
  { id: 'power', name: 'Power Supply', abbr: 'PS', group: 'Access', body: wide('PS') },
  { id: 'intercom', name: 'Intercom / Call Station', abbr: 'IC', group: 'Access', body: square('IC') },

  { id: 'motion', name: 'Motion Detector', abbr: 'MD', group: 'Intrusion', body: circle('MD') },
  { id: 'glass-break', name: 'Glass Break', abbr: 'GB', group: 'Intrusion', body: circle('GB') },
  { id: 'panic', name: 'Panic / Duress Button', abbr: 'PB', group: 'Intrusion', body: hexagon('PB') },
  { id: 'siren', name: 'Siren / Strobe', abbr: 'SS', group: 'Intrusion', body: circle('SS') },
  { id: 'alarm-kp', name: 'Alarm Keypad', abbr: 'AK', group: 'Intrusion', body: hexagon('AK') },
  { id: 'alarm-panel', name: 'Intrusion Panel', abbr: 'IDS', group: 'Intrusion', body: wide('IDS') },
];

export const symById = (id) => SYMBOLS.find((s) => s.id === id);

// Inner SVG markup for a symbol at the given rotation (degrees).
export function symbolMarkup(sym, rotation = 0) {
  if (!sym) return '';
  let s = '';
  if (sym.dir) s += `<g transform="rotate(${rotation})">${sym.dir}</g>`;
  if (sym.body) {
    if (sym.camera) s += `<g transform="rotate(${rotation})"><path d="M38 0 L50 0" stroke="currentColor" stroke-width="6"/><path d="M50 -8 L60 0 L50 8 Z" fill="currentColor"/></g>`;
    s += sym.body;
  }
  return s;
}

// Standalone SVG string (for palette buttons and rasterising).
export function symbolSVG(sym, color, rotation = 0, px = 48) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-64 -64 128 128" width="${px}" height="${px}" style="color:${color}">${symbolMarkup(sym, rotation)}</svg>`;
}
