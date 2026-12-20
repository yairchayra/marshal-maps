/* global L */
// כלים: קואורדינטות עכבר, מדידה, מיקום, העתקת קואורדינטה
import { toITM, fmt } from './coords.js?v=20261220144937';

export function addCoordControl(map) {
  const Ctl = L.Control.extend({
    options: { position: 'bottomleft' },
    onAdd() {
      const div = L.DomUtil.create('div', 'coord-ctl');
      div.textContent = '—';
      const show = (ll) => {
        const { x, y } = toITM(ll.lat, ll.lng);
        div.textContent = `ITM  ${fmt(x, 1)} , ${fmt(y, 1)}   |   WGS84  ${ll.lat.toFixed(6)} , ${ll.lng.toFixed(6)}`;
      };
      map.on('mousemove', (e) => show(e.latlng));
      map.on('moveend', () => { if (!map._mmMouseInside) show(map.getCenter()); });
      map.getContainer().addEventListener('mouseenter', () => { map._mmMouseInside = true; });
      map.getContainer().addEventListener('mouseleave', () => { map._mmMouseInside = false; });
      show(map.getCenter());
      return div;
    },
  });
  new Ctl().addTo(map);
}

export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove(); return ok;
  }
}

export function coordPopup(map, latlng, toast) {
  const { x, y } = toITM(latlng.lat, latlng.lng);
  const itm = `${x.toFixed(2)}, ${y.toFixed(2)}`;
  const wgs = `${latlng.lat.toFixed(7)}, ${latlng.lng.toFixed(7)}`;
  const div = document.createElement('div');
  div.className = 'coord-pop';
  div.innerHTML = `
    <div class="cl"><b>ITM</b><code>${itm}</code><button data-v="${itm}">העתק</button></div>
    <div class="cl"><b>WGS84</b><code>${wgs}</code><button data-v="${wgs}">העתק</button></div>
    <div class="cl"><a target="_blank" rel="noopener" href="https://www.google.com/maps?q=${latlng.lat},${latlng.lng}">פתח ב-Google Maps ↗</a></div>`;
  div.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    const ok = await copyText(b.dataset.v);
    toast(ok ? `הועתק: ${b.dataset.v}` : 'ההעתקה נכשלה', !ok);
  }));
  L.popup({ maxWidth: 360 }).setLatLng(latlng).setContent(div).openOn(map);
}

/* ---------------- measure ---------------- */
export class Measure {
  constructor(map, box, textEl) {
    this.map = map; this.box = box; this.textEl = textEl;
    this.mode = null; this.pts = [];
    this.layer = L.layerGroup().addTo(map);
    this.onClick = (e) => { this.pts.push(e.latlng); this.draw(); };
    this.onMove = (e) => this.draw(e.latlng);
    this.onDbl = (e) => { L.DomEvent.stop(e); this.finish(); };
  }
  start(mode) {
    this.stop(true);
    this.mode = mode; this.pts = []; this.done = false;
    this.map.doubleClickZoom.disable();
    this.map.on('click', this.onClick).on('mousemove', this.onMove).on('dblclick', this.onDbl);
    this.map.getContainer().style.cursor = 'crosshair';
    this.box.classList.remove('hidden');
    this.draw();
  }
  finish() {
    // dblclick fires two clicks -> drop duplicated last point
    if (this.pts.length > 1 && this.pts[this.pts.length - 1].equals(this.pts[this.pts.length - 2])) this.pts.pop();
    this.done = true;
    this.map.off('click', this.onClick).off('mousemove', this.onMove).off('dblclick', this.onDbl);
    this.map.getContainer().style.cursor = '';
    setTimeout(() => this.map.doubleClickZoom.enable(), 300);
    this.draw();
  }
  undo() { this.pts.pop(); this.draw(); }
  clear() { const m = this.mode; this.start(m); }
  stop(silent) {
    this.map.off('click', this.onClick).off('mousemove', this.onMove).off('dblclick', this.onDbl);
    this.map.getContainer().style.cursor = '';
    this.map.doubleClickZoom.enable();
    this.layer.clearLayers();
    this.box.classList.add('hidden');
    this.mode = null; this.pts = [];
    if (!silent && this.onStop) this.onStop();
  }
  draw(hover) {
    this.layer.clearLayers();
    const pts = hover && !this.done ? [...this.pts, hover] : this.pts;
    const color = '#e4572e';
    if (this.mode === 'area' && pts.length >= 3) L.polygon(pts, { color, weight: 2, fillOpacity: 0.15, interactive: false }).addTo(this.layer);
    else if (pts.length >= 2) L.polyline(pts, { color, weight: 2.5, dashArray: '6 4', interactive: false }).addTo(this.layer);
    this.pts.forEach((p) => L.circleMarker(p, { radius: 4, color, fillColor: '#fff', fillOpacity: 1, weight: 2, interactive: false }).addTo(this.layer));
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += this.map.distance(pts[i - 1], pts[i]);
    if (this.mode === 'measure') {
      const seg = pts.length >= 2 ? this.map.distance(pts[pts.length - 2], pts[pts.length - 1]) : 0;
      this.textEl.innerHTML = `אורך כולל: ${fmtLen(total)}<br><span class="small muted">קטע אחרון: ${fmtLen(seg)}</span>`;
    } else {
      const a = pts.length >= 3 ? areaITM(pts) : 0;
      const per = pts.length >= 3 ? total + this.map.distance(pts[pts.length - 1], pts[0]) : total;
      this.textEl.innerHTML = `שטח: ${fmtArea(a)}<br><span class="small muted">היקף: ${fmtLen(per)}</span>`;
    }
  }
}

function areaITM(latlngs) {
  const p = latlngs.map((l) => toITM(l.lat, l.lng));
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; }
  return Math.abs(s) / 2;
}
function fmtLen(m) { return m >= 1000 ? `${fmt(m / 1000, 3)} ק"מ` : `${fmt(m, 2)} מ'`; }
function fmtArea(a) { return `${fmt(a, 1)} מ"ר (${fmt(a / 1000, 3)} דונם)`; }

/* ---------------- locate ---------------- */
export class Locator {
  constructor(map, btn, toast) {
    this.map = map; this.btn = btn; this.toast = toast; this.on = false; this.first = true;
    this.group = L.layerGroup().addTo(map);
    map.on('locationfound', (e) => {
      this.group.clearLayers();
      L.circle(e.latlng, { radius: e.accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(this.group);
      L.circleMarker(e.latlng, { radius: 7, color: '#fff', weight: 2, fillColor: '#1a73e8', fillOpacity: 1 })
        .bindTooltip(`המיקום שלי (דיוק ~${Math.round(e.accuracy)} מ')`).addTo(this.group)
        .on('click', () => this.onPick && this.onPick(e.latlng));
      if (this.first) { this.map.setView(e.latlng, Math.max(this.map.getZoom(), 17)); this.first = false; }
    });
    map.on('locationerror', (e) => { this.toast(`לא ניתן לקבל מיקום: ${e.message}`, true); this.toggle(false); });
  }
  toggle(force) {
    this.on = force ?? !this.on;
    this.btn.classList.toggle('active', this.on);
    if (this.on) { this.first = true; this.map.locate({ watch: true, enableHighAccuracy: true, setView: false }); }
    else { this.map.stopLocate(); this.group.clearLayers(); }
  }
}
