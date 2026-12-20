/* global L */
import { CONFIG } from './config.js?v=20261220144937';
import * as auth from './auth.js?v=20261220144937';
import { readJson, commitFiles } from './github.js?v=20261220144937';
import { addCoordControl, coordPopup, Measure, Locator } from './tools.js?v=20261220144937';
import { buildLayer } from './render.js?v=20261220144937';
import { parseDxf, dxfToFeatures } from './dxf.js?v=20261220144937';
import { readShpZip } from './shpimport.js?v=20261220144937';
import { makeTransformer, reprojectGeometry, guessCrs } from './coords.js?v=20261220144937';
import { scanDxfStyles, fontStats, renderText, looksHebrewFont } from './hebtext.js?v=20261220144937';

const $ = (s) => document.querySelector(s);
const state = { session: auth.getSession(), manifest: { layers: [] }, live: new Map(), tool: null };
const isAdmin = () => !!(state.session && state.session.token && !state.session.mustChange);

/* ---------------- UI helpers ---------------- */
let toastTimer;
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('error', !!isErr); t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), isErr ? 6000 : 3000);
}
function busy(on, text) { $('#busy').classList.toggle('hidden', !on); if (text) $('#busyText').textContent = text; }
document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- map ---------------- */
const map = L.map('map', { zoomControl: true, maxZoom: 21, attributionControl: true })
  .setView(CONFIG.initialView.center, CONFIG.initialView.zoom);
L.control.scale({ position: 'bottomright', imperial: false }).addTo(map);
map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank">Leaflet</a>');

const BASEMAPS = {
  osm: {
    name: 'OpenStreetMap',
    layer: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19, maxZoom: 21,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
    }),
  },
  esri: {
    name: 'תצ"א – Esri World Imagery',
    layer: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxNativeZoom: 19, maxZoom: 21,
      attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    }),
  },
  s2: {
    name: 'תצ"א – Sentinel-2 2016 (פתוח, 10 מ\')',
    layer: L.tileLayer('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg', {
      maxNativeZoom: 15, maxZoom: 21,
      attribution: '<a href="https://s2maps.eu" target="_blank">Sentinel-2 cloudless – s2maps.eu by EOX</a> (Contains modified Copernicus Sentinel data 2016) CC BY 4.0',
    }),
  },
  none: { name: 'ללא', layer: null },
};
let currentBase = null;
function setBase(key) {
  if (currentBase && BASEMAPS[currentBase].layer) map.removeLayer(BASEMAPS[currentBase].layer);
  currentBase = key;
  if (BASEMAPS[key].layer) BASEMAPS[key].layer.addTo(map).bringToBack();
  localStorage.setItem('mm_base', key);
}
$('#basemaps').innerHTML = Object.entries(BASEMAPS).map(([k, b]) =>
  `<label><input type="radio" name="base" value="${k}"> ${b.name}</label>`).join('');
const savedBase = BASEMAPS[localStorage.getItem('mm_base')] ? localStorage.getItem('mm_base') : 'osm';
$(`#basemaps input[value="${savedBase}"]`).checked = true;
setBase(savedBase);
$('#basemaps').addEventListener('change', (e) => setBase(e.target.value));

addCoordControl(map);
window.mmMap = map; // לבדיקות/דיבאג

/* ---------------- tools ---------------- */
const measure = new Measure(map, $('#measureBox'), $('#measureText'));
const locator = new Locator(map, $('#locateBtn'), toast);
locator.onPick = (ll) => coordPopup(map, ll, toast);
const toolBtns = document.querySelectorAll('#toolbar [data-tool]');
function setTool(tool) {
  state.tool = state.tool === tool ? null : tool;
  toolBtns.forEach((b) => b.classList.toggle('active', b.dataset.tool === state.tool));
  measure.stop(true);
  map.getContainer().style.cursor = '';
  if (state.tool === 'measure' || state.tool === 'area') measure.start(state.tool);
  if (state.tool === 'pick') { map.getContainer().style.cursor = 'crosshair'; toast('לחץ על נקודה במפה להעתקת הקואורדינטה'); }
}
measure.onStop = () => setTool(state.tool);
toolBtns.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
$('#measureUndo').onclick = () => measure.undo();
$('#measureClear').onclick = () => measure.clear();
$('#measureClose').onclick = () => setTool(state.tool);
$('#locateBtn').onclick = () => locator.toggle();
map.on('click', (e) => { if (state.tool === 'pick') coordPopup(map, e.latlng, toast); });
map.on('contextmenu', (e) => coordPopup(map, e.latlng, toast));
const ctx = { toolActive: () => !!state.tool };

$('#panelToggle').onclick = () => { $('#panel').classList.toggle('collapsed'); setTimeout(() => map.invalidateSize(), 50); };
if (window.innerWidth < 700) $('#panel').classList.add('collapsed');

/* ---------------- layers ---------------- */
async function loadManifest() {
  try {
    state.manifest = (await readJson(CONFIG.layersPath, isAdmin() ? state.session.token : null)) || { layers: [] };
  } catch (e) {
    toast('שגיאה בטעינת רשימת השכבות: ' + e.message, true);
    state.manifest = { layers: [] };
  }
}

const layerPrefs = JSON.parse(localStorage.getItem('mm_layer_prefs') || '{}');
const savePrefs = () => localStorage.setItem('mm_layer_prefs', JSON.stringify(layerPrefs));

async function ensureLive(meta) {
  if (state.live.has(meta.id)) return state.live.get(meta.id);
  const gj = await readJson(meta.file, isAdmin() ? state.session.token : null);
  if (!gj) throw new Error('הקובץ לא נמצא (ייתכן שהאתר עדיין מתעדכן – נסה בעוד דקה)');
  const live = buildLayer(map, meta, gj, ctx);
  state.live.set(meta.id, live);
  return live;
}

async function showLayer(meta, on) {
  const pref = layerPrefs[meta.id] = layerPrefs[meta.id] || {};
  pref.visible = on; savePrefs();
  if (!on) { const l = state.live.get(meta.id); if (l) map.removeLayer(l.group); return; }
  try {
    const live = await ensureLive(meta);
    if (pref.opacity != null) live.setOpacity(pref.opacity);
    live.group.addTo(map);
    restack();
    renderLegend(meta.id);
  } catch (e) { toast(`${meta.name}: ${e.message}`, true); }
}

function restack() {
  // first in the list = on top
  [...state.manifest.layers].reverse().forEach((m) => {
    const l = state.live.get(m.id);
    if (l && map.hasLayer(l.group)) l.group.eachLayer((g) => g.bringToFront && g.bringToFront());
  });
}

function renderLegend(id) {
  const li = document.querySelector(`#layerList li[data-id="${id}"]`);
  const live = state.live.get(id);
  if (!li || !live) return;
  const ul = li.querySelector('.legend');
  ul.innerHTML = live.legendHtml || '';
}

function renderLayerList() {
  const ul = $('#layerList');
  const layers = state.manifest.layers;
  $('#noLayers').classList.toggle('hidden', layers.length > 0);
  ul.innerHTML = layers.map((m, i) => {
    const vis = (layerPrefs[m.id] && layerPrefs[m.id].visible) ?? true;
    const op = (layerPrefs[m.id] && layerPrefs[m.id].opacity) ?? 1;
    return `<li data-id="${m.id}">
      <div class="lrow">
        <input type="checkbox" class="lvis" ${vis ? 'checked' : ''}>
        <span class="lname" title="התמקד בשכבה">${esc(m.name)}</span>
        <span class="ltype">${m.type.toUpperCase()}</span>
        <span class="lact">
          ${isAdmin() ? `<button class="lup" title="למעלה" ${i === 0 ? 'disabled' : ''}>▲</button><button class="ldown" title="למטה" ${i === layers.length - 1 ? 'disabled' : ''}>▼</button><button class="lren" title="שינוי שם">✎</button><button class="ldel" title="מחיקה">🗑</button>` : ''}
        </span>
      </div>
      <input type="range" dir="ltr" class="opacity" min="0" max="1" step="0.05" value="${op}" title="שקיפות">
      <ul class="legend"></ul>
    </li>`;
  }).join('');
  ul.querySelectorAll('li[data-id]').forEach((li) => {
    const meta = layers.find((m) => m.id === li.dataset.id);
    li.querySelector('.lvis').onchange = (e) => showLayer(meta, e.target.checked);
    li.querySelector('.lname').onclick = async () => {
      try { const live = await ensureLive(meta); if (live.bounds) map.fitBounds(live.bounds, { maxZoom: 18 }); } catch (e) { toast(e.message, true); }
    };
    li.querySelector('.opacity').oninput = (e) => {
      const o = parseFloat(e.target.value);
      (layerPrefs[meta.id] = layerPrefs[meta.id] || {}).opacity = o; savePrefs();
      const live = state.live.get(meta.id); if (live) live.setOpacity(o);
    };
    if (isAdmin()) {
      li.querySelector('.ldel').onclick = () => deleteLayer(meta);
      li.querySelector('.lren').onclick = () => renameLayer(meta);
      li.querySelector('.lup').onclick = () => moveLayer(meta, -1);
      li.querySelector('.ldown').onclick = () => moveLayer(meta, 1);
    }
    renderLegend(meta.id);
  });
}

async function refreshLayers() {
  for (const l of state.live.values()) { map.removeLayer(l.group); l.destroy(); }
  state.live.clear();
  await loadManifest();
  renderLayerList();
  for (const m of state.manifest.layers) {
    const vis = (layerPrefs[m.id] && layerPrefs[m.id].visible) ?? true;
    if (vis) await showLayer(m, true);
  }
}

/* ---------------- admin: layer edits ---------------- */
async function saveManifest(extraFiles, message) {
  const files = [...(extraFiles || []), { path: CONFIG.layersPath, text: JSON.stringify(state.manifest, null, 2) + '\n' }];
  busy(true, 'שומר בגיט…');
  try { await commitFiles(state.session.token, files, message); } finally { busy(false); }
}

async function withFreshManifest(mutate, extraFiles, message) {
  // לקרוא את הגרסה העדכנית לפני שינוי, למקרה שמנהל אחר שמר בינתיים
  await loadManifest();
  mutate(state.manifest);
  await saveManifest(extraFiles, message);
  renderLayerList();
  restack();
  state.manifest.layers.forEach((m) => renderLegend(m.id));
}

async function deleteLayer(meta) {
  if (!confirm(`למחוק את השכבה "${meta.name}"? המחיקה סופית.`)) return;
  try {
    const files = [{ path: meta.file, delete: true }];
    if (meta.source) files.push({ path: meta.source, delete: true });
    await withFreshManifest((m) => { m.layers = m.layers.filter((l) => l.id !== meta.id); }, files, `Delete layer ${meta.name}`);
    const l = state.live.get(meta.id); if (l) { map.removeLayer(l.group); l.destroy(); state.live.delete(meta.id); }
    toast('השכבה נמחקה');
  } catch (e) { toast(e.message, true); }
}
async function renameLayer(meta) {
  const name = prompt('שם חדש לשכבה:', meta.name);
  if (!name || name === meta.name) return;
  try {
    await withFreshManifest((m) => { const l = m.layers.find((x) => x.id === meta.id); if (l) l.name = name; }, [], `Rename layer ${meta.name} -> ${name}`);
    toast('השם עודכן');
  } catch (e) { toast(e.message, true); }
}
async function moveLayer(meta, d) {
  try {
    await withFreshManifest((m) => {
      const i = m.layers.findIndex((x) => x.id === meta.id); const j = i + d;
      if (i < 0 || j < 0 || j >= m.layers.length) return;
      [m.layers[i], m.layers[j]] = [m.layers[j], m.layers[i]];
    }, [], `Reorder layers`);
  } catch (e) { toast(e.message, true); }
}

function newId(name) {
  const slug = name.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 30);
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `${ts}${slug ? '-' + slug : ''}`;
}

function bboxOf(gj) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => { if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk); };
  gj.features.forEach((f) => f.geometry && f.geometry.coordinates && walk(f.geometry.coordinates));
  return b.map((v) => Math.round(v * 1e6) / 1e6);
}
function inIsraelArea(b) { return b[0] > 33 && b[2] < 37 && b[1] > 28.5 && b[3] < 34.5; }

async function addLayers(entries) {
  // entries: [{meta, geojson}]
  const files = [];
  for (const e of entries) {
    files.push({ path: e.meta.file, text: JSON.stringify(e.geojson) });
  }
  await withFreshManifest((m) => { entries.forEach((e) => m.layers.unshift(e.meta)); }, files,
    `Add layer${entries.length > 1 ? 's' : ''}: ${entries.map((e) => e.meta.name).join(', ')}`);
  for (const e of entries) {
    const live = buildLayer(map, e.meta, e.geojson, ctx);
    state.live.set(e.meta.id, live);
    (layerPrefs[e.meta.id] = {}).visible = true;
    live.group.addTo(map);
    renderLegend(e.meta.id);
  }
  savePrefs();
  restack();
  const last = state.live.get(entries[0].meta.id);
  if (last && last.bounds) map.fitBounds(last.bounds, { maxZoom: 18 });
}

/* ---------- import dialog ---------- */
function openImport({ title, name, crs, info, showCrs, heb }) {
  return new Promise((resolve) => {
    const dlg = $('#importDlg'), f = $('#importForm');
    $('#importTitle').textContent = title;
    f.name.value = name; f.crs.value = crs || 'ITM';
    $('#crsRow').classList.toggle('hidden', !showCrs);
    $('#importInfo').innerHTML = info || '';
    $('#importErr').textContent = '';
    $('#hebSection').classList.toggle('hidden', !heb);
    const onSubmit = (ev) => { ev.preventDefault(); cleanup(); dlg.close(); resolve({ name: f.name.value.trim(), crs: f.crs.value }); };
    const onClose = () => { cleanup(); resolve(null); };
    const cleanup = () => { f.removeEventListener('submit', onSubmit); dlg.removeEventListener('close', onClose); };
    f.addEventListener('submit', onSubmit);
    dlg.addEventListener('close', onClose, { once: true });
    dlg.showModal();
  });
}

function decodeDxf(buf) {
  const u8 = new Uint8Array(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) { /* not utf-8 */ }
  const head = new TextDecoder('latin1').decode(u8.subarray(0, 20000));
  const m = head.match(/\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*ANSI_(\d+)/);
  const cp = m ? `windows-${m[1]}` : 'windows-1255';
  try { return new TextDecoder(cp).decode(u8); } catch (e) { return new TextDecoder('windows-1255').decode(u8); }
}

$('#dxfInput').addEventListener('change', async (ev) => {
  const file = ev.target.files[0]; ev.target.value = '';
  if (!file) return;
  await importDxf(await file.arrayBuffer(), file.name.replace(/\.dxf$/i, ''));
});

async function importDxf(buf, name) {
  try {
    busy(true, 'קורא DXF…');
    const text = decodeDxf(buf);
    await new Promise((r) => setTimeout(r, 20));
    const dxf = parseDxf(text);
    const { styles, entStyle, entFlags } = scanDxfStyles(text);
    const { features, stats } = dxfToFeatures(dxf, entStyle, entFlags);
    busy(false);
    if (!features.length) throw new Error('לא נמצאו ישויות נתמכות בקובץ');
    const xs = [], ys = [];
    features.slice(0, 500).forEach((f) => { let c = f.geometry.coordinates; while (Array.isArray(c[0])) c = c[0]; xs.push(c[0]); ys.push(c[1]); });
    const guess = guessCrs(xs, ys);
    const info = `נמצאו ${features.length.toLocaleString()} ישויות: ` + Object.entries(stats).map(([k, v]) => `${k}: ${v}`).join(', ');
    const heb = setupHebrewSection(features, styles);
    const res = await openImport({ title: 'ייבוא DXF', name, crs: guess, info, showCrs: true, heb: heb.hasTexts });
    if (!res) return;
    busy(true, 'ממיר…');
    const hebOpts = heb.options();
    const converted = applyTexts(features, styles, hebOpts);
    const fn = makeTransformer(res.crs);
    features.forEach((f) => reprojectGeometry(f.geometry, fn));
    const gj = { type: 'FeatureCollection', features };
    const bbox = bboxOf(gj);
    if (!inIsraelArea(bbox)) toast('אזהרה: השכבה לא נופלת באזור ישראל – בדוק את מערכת הקואורדינטות', true);
    const hebrew = { fonts: [...hebOpts.fonts], reverse: hebOpts.reverse, converted };
    const id = newId(res.name);
    const meta = {
      id, name: res.name, type: 'dxf', file: `data/layers/${id}.geojson`,
      crs: res.crs, featureCount: features.length, bbox, created: new Date().toISOString(), by: state.session.email, hebrew,
    };
    await addLayers([{ meta, geojson: gj }]);
    toast('השכבה נשמרה בגיט');
  } catch (e) { busy(false); console.error(e); toast('ייבוא DXF נכשל: ' + e.message, true); }
}

/* ---------- Hebrew text typed with an English keyboard (SHX fonts) ---------- */
function applyTexts(features, styles, opts) {
  let converted = 0;
  for (const f of features) {
    const p = f.properties;
    if (p.raw == null) continue;
    const r = renderText(p.raw, p.entity === 'MTEXT', p.style, styles, opts);
    p.text = r.text;
    if (r.changed) { converted++; p.raw_text = p.raw; }
    delete p.raw;
  }
  return converted;
}

function setupHebrewSection(features, styles) {
  const fonts = fontStats(features, styles);
  const box = $('#hebFonts'), prev = $('#hebPreview'), rev = $('#hebReverse');
  rev.checked = true;
  box.innerHTML = fonts.map((f, i) => `<label><input type="checkbox" data-i="${i}" ${looksHebrewFont(f.key) ? 'checked' : ''}>
    <code>${esc(f.key)}</code> <span class="muted">(${f.count} טקסטים, למשל: <span dir="ltr">${esc((f.samples[0].properties.raw || '').slice(0, 30))}</span>)</span></label>`).join('');
  const options = () => ({
    fonts: new Set(fonts.filter((f, i) => box.querySelector(`input[data-i="${i}"]`).checked).map((f) => f.key)),
    reverse: rev.checked,
  });
  const samples = [];
  fonts.forEach((f) => f.samples.forEach((s) => { if (!samples.includes(s)) samples.push(s); }));
  const update = () => {
    const o = options();
    prev.innerHTML = samples.slice(0, 10).map((s) => {
      const p = s.properties;
      const r = renderText(p.raw, p.entity === 'MTEXT', p.style, styles, o);
      return `<tr><td class="raw">${esc(p.raw.slice(0, 40))}</td><td class="arrow">→</td><td>${esc(r.text.slice(0, 40)).replace(/\n/g, ' ⏎ ')}</td></tr>`;
    }).join('');
  };
  box.onchange = update; rev.onchange = update;
  update();
  return { hasTexts: fonts.length > 0, options };
}

$('#shpInput').addEventListener('change', async (ev) => {
  const file = ev.target.files[0]; ev.target.value = '';
  if (!file) return;
  try {
    busy(true, 'קורא SHP…');
    const buf = await file.arrayBuffer();
    let parts = await readShpZip(buf);
    busy(false);
    const detected = parts[0].crs;
    const qmlCount = parts.filter((p) => p.style).length;
    const info = `${parts.length} שכבות בקובץ (${parts.map((p) => esc(p.name)).join(', ')}). `
      + `סימבולוגיה מ-QML: ${qmlCount ? `נמצאה (${qmlCount})` : '<b>לא נמצא QML – תוצג בסגנון ברירת מחדל</b>'}. `
      + `מערכת קואורדינטות שזוהתה: ${detected === 'prj' ? 'לפי קובץ prj' : detected}.`;
    const res = await openImport({ title: 'ייבוא SHP', name: parts.length === 1 ? parts[0].name : file.name.replace(/\.zip$/i, ''), crs: detected === 'prj' ? 'ITM' : detected, info, showCrs: true });
    if (!res) return;
    busy(true, 'ממיר…');
    if (res.crs !== detected && detected !== 'prj') parts = await readShpZip(buf, res.crs);
    const entries = parts.map((p) => {
      const name = parts.length === 1 ? res.name : `${res.name} – ${p.name}`;
      const id = newId(name);
      return {
        meta: {
          id, name, type: 'shp', file: `data/layers/${id}.geojson`,
          crs: p.crs, style: p.style || null, featureCount: p.geojson.features.length, bbox: bboxOf(p.geojson),
          created: new Date().toISOString(), by: state.session.email,
        },
        geojson: p.geojson,
      };
    });
    if (!inIsraelArea(entries[0].meta.bbox)) toast('אזהרה: השכבה לא נופלת באזור ישראל – בדוק את מערכת הקואורדינטות', true);
    await addLayers(entries);
    toast('השכבה נשמרה בגיט');
  } catch (e) { busy(false); console.error(e); toast('ייבוא SHP נכשל: ' + e.message, true); }
});

/* ---------------- auth UI ---------------- */
function renderAuth() {
  const admin = isAdmin();
  $('#loginBtn').classList.toggle('hidden', admin);
  $('#userMenu').classList.toggle('hidden', !admin);
  $('#adminTools').classList.toggle('hidden', !admin);
  $('#roleBadge').textContent = admin ? 'מנהל' : 'צפייה';
  $('#roleBadge').classList.toggle('admin', admin);
  if (admin) $('#userLabel').textContent = state.session.email;
}

$('#loginBtn').onclick = () => { $('#loginErr').textContent = ''; $('#loginForm').reset(); $('#loginDlg').showModal(); };
$('#loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  $('#loginErr').textContent = '';
  busy(true, 'מתחבר…');
  try {
    const s = await auth.login(f.email.value, f.password.value);
    busy(false);
    $('#loginDlg').close();
    if (s.mustChange) {
      await openChange({ session: s, forced: true, oldPassword: f.password.value, askToken: s.needsToken });
    } else {
      state.session = s; renderAuth(); await refreshLayers(); toast('מחובר כמנהל');
    }
  } catch (e) { busy(false); $('#loginErr').textContent = e.message; }
});
$('#logoutBtn').onclick = async () => { auth.logout(); state.session = null; renderAuth(); await refreshLayers(); };

function openChange({ session, forced, oldPassword, askToken, title }) {
  return new Promise((resolve) => {
    const dlg = $('#changeDlg'), f = $('#changeForm');
    f.reset();
    $('#changeErr').textContent = '';
    $('#changeTitle').textContent = title || (forced ? 'כניסה ראשונה – יש להחליף סיסמה' : 'החלפת סיסמה');
    $('#changeNote').textContent = askToken
      ? 'כדי שתוכל לשמור שכבות בגיט, הדבק GitHub token. הוא יוצפן עם הסיסמה החדשה שלך ויישמר מוצפן בריפו.'
      : (forced ? 'זו הכניסה הראשונה שלך. בחר סיסמה חדשה.' : '');
    $('#tokenField').classList.toggle('hidden', !askToken);
    f.token.required = !!askToken;
    $('#changeCancel').classList.toggle('hidden', !!forced);
    const onKey = (e) => { if (forced && e.key === 'Escape') e.preventDefault(); };
    dlg.addEventListener('cancel', onKey);
    const onSubmit = async (ev) => {
      ev.preventDefault();
      $('#changeErr').textContent = '';
      if (f.pw1.value !== f.pw2.value) { $('#changeErr').textContent = 'הסיסמאות אינן תואמות'; return; }
      busy(true, 'שומר…');
      try {
        const s = await auth.changePassword(session, oldPassword, f.pw1.value, askToken ? f.token.value : null);
        busy(false);
        f.removeEventListener('submit', onSubmit); dlg.removeEventListener('cancel', onKey);
        dlg.close();
        state.session = s; renderAuth(); await refreshLayers();
        toast('נשמר. אתה מחובר כמנהל');
        resolve(true);
      } catch (e) { busy(false); $('#changeErr').textContent = e.message; }
    };
    f.addEventListener('submit', onSubmit);
    dlg.addEventListener('close', () => { f.removeEventListener('submit', onSubmit); dlg.removeEventListener('cancel', onKey); resolve(false); }, { once: true });
    dlg.showModal();
  });
}

async function renderAdmins() {
  const db = await auth.loadUsers(state.session.token);
  $('#adminList').innerHTML = db.users.map((u) => `<li><span>${esc(u.email)}${u.mustChange ? ' <small>(טרם נכנס)</small>' : ''}</span>${u.email === state.session.email ? '<small>(אתה)</small>' : `<button class="btn small danger" data-email="${esc(u.email)}">הסר</button>`}</li>`).join('');
  $('#adminList').querySelectorAll('button[data-email]').forEach((b) => b.onclick = async () => {
    if (!confirm(`להסיר את ${b.dataset.email}?`)) return;
    busy(true, 'שומר…');
    try { await auth.removeAdmin(state.session, b.dataset.email); await renderAdmins(); toast('הוסר'); } catch (e) { toast(e.message, true); } finally { busy(false); }
  });
}
$('#manageBtn').onclick = async () => {
  $('#addErr').textContent = '';
  $('#manageDlg').showModal();
  try { await renderAdmins(); } catch (e) { toast(e.message, true); }
};
$('#openChangePw').onclick = () => { $('#manageDlg').close(); openChange({ session: state.session, forced: false }); };
$('#openChangeToken').onclick = () => { $('#manageDlg').close(); openChange({ session: state.session, forced: false, askToken: true, title: 'עדכון GitHub token' }); };
$('#addAdminForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  $('#addErr').textContent = '';
  busy(true, 'שומר…');
  try { await auth.addAdmin(state.session, f.email.value, f.password.value); f.reset(); await renderAdmins(); toast('המנהל נוסף'); } catch (e) { $('#addErr').textContent = e.message; } finally { busy(false); }
});

/* ---------------- start ---------------- */
renderAuth();
refreshLayers();
