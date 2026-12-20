/* global L */
// בניית שכבות Leaflet משכבות GeoJSON שמורות
import { symbolToLeaflet, symbolKeyFor, legendItems } from './qml.js?v=20261220144937';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function attrPopup(title, props) {
  const rows = Object.entries(props || {})
    .filter(([k]) => !['color', 'height', 'rotation'].includes(k))
    .map(([k, v]) => `<tr><td><bdi>${esc(k)}</bdi></td><td><bdi>${esc(v instanceof Date ? v.toLocaleDateString('he-IL') : v ?? '')}</bdi></td></tr>`).join('');
  return `<div class="attr-pop"><h4>${esc(title)}</h4><table>${rows}</table></div>`;
}

// Canvas עם tolerance: קל ללחוץ על קווים דקים, ומהיר יותר בשרטוטים גדולים
const canvasRenderer = L.canvas({ tolerance: 7, padding: 0.3 });

function dxfPopup(meta, p) {
  const rows = [
    ['סוג ישות', p.entity],
    p.text != null ? ['טקסט', p.text] : null,
    p.raw_text != null ? ['טקסט מקורי', p.raw_text] : null,
    p.style ? ['סגנון טקסט', p.style] : null,
  ].filter(Boolean).map(([k, v]) => `<tr><td>${esc(k)}</td><td><bdi>${esc(v).replace(/\n/g, '<br>')}</bdi></td></tr>`).join('');
  return `<div class="attr-pop">
    <div class="cad-layer"><span class="sw" style="background:${esc(p.color || '#000')}"></span>שכבה: <b><bdi>${esc(p.layer || '0')}</bdi></b></div>
    <table>${rows}</table>
    <div class="muted small">קובץ: ${esc(meta.name)}</div></div>`;
}

/** returns {group, setOpacity(o), legendHtml, bounds, destroy} */
export function buildLayer(map, meta, geojson, ctx) {
  if (meta.type === 'dxf') return buildDxf(map, meta, geojson, ctx);
  return buildStyled(map, meta, geojson, ctx);
}

function metersPerPixel(map) {
  const lat = map.getCenter().lat * Math.PI / 180;
  return 156543.03392 * Math.cos(lat) / Math.pow(2, map.getZoom());
}

function buildDxf(map, meta, gj, ctx) {
  const textFeats = [];
  const geomFeats = [];
  for (const f of gj.features) (f.properties && f.properties.text != null ? textFeats : geomFeats).push(f);
  let opacity = 1;
  const geo = L.geoJSON({ type: 'FeatureCollection', features: geomFeats }, {
    renderer: canvasRenderer,
    style: (f) => ({ color: f.properties.color || '#000', weight: 1.3, opacity }),
    pointToLayer: (f, ll) => L.circleMarker(ll, { renderer: canvasRenderer, radius: 2.5, color: f.properties.color || '#000', weight: 1, fillOpacity: 1 }),
    onEachFeature: (f, l) => {
      l.bindTooltip(() => `שכבה: <bdi>${esc(f.properties.layer || '0')}</bdi>`, { sticky: true, direction: 'top', offset: [0, -6], className: 'cad-tip' });
      l.on('click', (e) => { if (ctx.toolActive()) return; L.DomEvent.stopPropagation(e); l.closeTooltip(); L.popup().setLatLng(e.latlng).setContent(dxfPopup(meta, f.properties)).openOn(map); });
    },
  });
  const labels = L.layerGroup();
  const group = L.layerGroup([geo, labels]);

  const textLL = textFeats.map((f) => ({ f, ll: L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]) }));
  const refresh = () => {
    labels.clearLayers();
    if (!map.hasLayer(group) || !textLL.length) return;
    const mpp = metersPerPixel(map);
    const b = map.getBounds().pad(0.2);
    let n = 0;
    for (const { f, ll } of textLL) {
      if (!b.contains(ll)) continue;
      const px = (f.properties.height || 1) / mpp;
      if (px < 5) continue;
      if (++n > 2000) break;
      const size = Math.min(px, 60);
      const hx = f.properties.ha ?? 0, vy = f.properties.va ?? 1;
      const align = hx === 0 ? 'left' : hx === 1 ? 'right' : 'center';
      const lines = esc(f.properties.text).split('\n').map((l) => `<div style="unicode-bidi:plaintext;text-align:${align}">${l || '&nbsp;'}</div>`).join('');
      const html = `<div class="dxf-label" style="font-size:${size.toFixed(1)}px;line-height:1.15;color:${f.properties.color};opacity:${opacity};transform-origin:${hx * 100}% ${vy * 100}%;transform:translate(${-hx * 100}%,${-vy * 100}%) rotate(${-(f.properties.rotation || 0)}deg)">${lines}</div>`;
      L.marker(ll, { icon: L.divIcon({ className: 'lbl-icon', html, iconSize: [0, 0], iconAnchor: [0, 0] }), keyboard: false })
        .on('click', (e) => { if (ctx.toolActive()) return; L.DomEvent.stopPropagation(e); L.popup().setLatLng(ll).setContent(dxfPopup(meta, f.properties)).openOn(map); })
        .addTo(labels);
    }
  };
  map.on('moveend zoomend', refresh);
  group.on('add', refresh);

  const colors = [...new Set(geomFeats.map((f) => `${f.properties.layer}|${f.properties.color}`))].slice(0, 40);
  const legendHtml = colors.length ? colors.map((c) => { const [ln, col] = c.split('|'); return `<li><span class="sw" style="border-bottom:3px solid ${col}"></span><bdi>${esc(ln)}</bdi></li>`; }).join('') : '';

  return {
    group, legendHtml,
    bounds: geomFeats.length ? geo.getBounds() : (textLL.length ? L.latLngBounds(textLL.map((t) => t.ll)) : null),
    setOpacity(o) { opacity = o; geo.setStyle((f) => ({ opacity: o, fillOpacity: f.geometry.type === 'Point' ? o : 0 })); refresh(); },
    destroy() { map.off('moveend zoomend', refresh); },
  };
}

function markerIcon(m, opacity) {
  const s = m.size;
  const pad = m.strokeWidth;
  const w = s + pad * 2;
  const c = w / 2, r = s / 2;
  const attrs = `fill="${m.fill}" fill-opacity="${m.fillOpacity * opacity}" stroke="${m.stroke}" stroke-opacity="${m.strokeOpacity * opacity}" stroke-width="${m.strokeWidth}"`;
  let shape;
  const poly = (pts) => `<polygon points="${pts.map((p) => `${(c + p[0] * r).toFixed(2)},${(c + p[1] * r).toFixed(2)}`).join(' ')}" ${attrs}/>`;
  switch (m.shape) {
    case 'square': shape = `<rect x="${pad}" y="${pad}" width="${s}" height="${s}" ${attrs}/>`; break;
    case 'diamond': shape = poly([[0, -1], [1, 0], [0, 1], [-1, 0]]); break;
    case 'triangle': case 'equilateral_triangle': shape = poly([[0, -1], [0.87, 0.5], [-0.87, 0.5]]); break;
    case 'star': { const pts = []; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5; const rr = i % 2 ? 0.45 : 1; pts.push([Math.cos(a) * rr, Math.sin(a) * rr]); } shape = poly(pts); break; }
    case 'cross': case 'cross2': case 'x': shape = `<path d="M${c - r},${c}H${c + r}M${c},${c - r}V${c + r}" stroke="${m.fill}" stroke-width="${Math.max(1.5, m.strokeWidth)}" ${m.shape !== 'cross' ? `transform="rotate(45 ${c} ${c})"` : ''}/>`; break;
    case 'pentagon': { const pts = []; for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / 5; pts.push([Math.cos(a), Math.sin(a)]); } shape = poly(pts); break; }
    case 'hexagon': { const pts = []; for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; pts.push([Math.cos(a), Math.sin(a)]); } shape = poly(pts); break; }
    default: shape = `<circle cx="${c}" cy="${c}" r="${r}" ${attrs}/>`;
  }
  const rot = m.angle ? `style="transform:rotate(${m.angle}deg)"` : '';
  return L.divIcon({ className: 'qml-marker', html: `<svg width="${w}" height="${w}" ${rot}>${shape}</svg>`, iconSize: [w, w], iconAnchor: [c, c] });
}

const DEFAULT_SYM = { type: null, alpha: 1, layers: [] };

function buildStyled(map, meta, gj, ctx) {
  const style = meta.style;
  let opacity = 1;
  const symCache = {};
  const symFor = (props) => {
    if (!style) return { color: '#1f5fbf', weight: 2, opacity: 1, fillColor: '#1f5fbf', fillOpacity: 0.2, marker: { shape: 'circle', size: 9, fill: '#1f5fbf', fillOpacity: 1, stroke: '#fff', strokeOpacity: 1, strokeWidth: 1.5 } };
    const key = symbolKeyFor(style, props || {});
    if (key == null) return null;
    if (!symCache[key]) symCache[key] = symbolToLeaflet(style.symbols[key] || DEFAULT_SYM, style.opacity ?? 1);
    return symCache[key];
  };
  const pathStyle = (f) => {
    const s = symFor(f.properties);
    if (!s) return { stroke: false, fill: false };
    return { stroke: s.stroke, color: s.color, weight: s.weight, opacity: s.opacity * opacity, fill: s.fill, fillColor: s.fillColor, fillOpacity: s.fillOpacity * opacity, dashArray: s.dashArray };
  };
  const geo = L.geoJSON(gj, {
    renderer: canvasRenderer,
    style: pathStyle,
    filter: (f) => !!symFor(f.properties),
    pointToLayer: (f, ll) => {
      const s = symFor(f.properties) || {};
      const m = s.marker || { shape: 'circle', size: 8, fill: s.fillColor || s.color || '#e33', fillOpacity: 1, stroke: '#000', strokeOpacity: 1, strokeWidth: 1 };
      return L.marker(ll, { icon: markerIcon(m, opacity) });
    },
    onEachFeature: (f, l) => l.on('click', (e) => { if (ctx.toolActive()) return; L.DomEvent.stopPropagation(e); L.popup().setLatLng(e.latlng).setContent(attrPopup(meta.name, f.properties)).openOn(map); }),
  });

  const labels = L.layerGroup();
  const group = L.layerGroup([geo, labels]);
  const lab = style && style.labels && !style.labels.isExpression ? style.labels : null;
  const labelPts = [];
  if (lab) geo.eachLayer((l) => {
    const v = l.feature.properties[lab.field];
    if (v == null || v === '') return;
    let ll;
    if (l.getLatLng) ll = l.getLatLng();
    else if (l.feature.geometry.type.includes('LineString')) { const lls = l.getLatLngs().flat(3); ll = lls[Math.floor(lls.length / 2)]; } else ll = l.getBounds().getCenter();
    labelPts.push({ ll, text: String(v) });
  });
  const refresh = () => {
    labels.clearLayers();
    if (!lab || !map.hasLayer(group) || map.getZoom() < 14) return;
    const b = map.getBounds();
    let n = 0;
    for (const p of labelPts) {
      if (!b.contains(p.ll)) continue;
      if (++n > 800) break;
      L.marker(p.ll, { icon: L.divIcon({ className: 'lbl-icon', html: `<span class="qml-label" style="color:${lab.color};font-size:${lab.size}px;opacity:${opacity}">${esc(p.text)}</span>`, iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(labels);
    }
  };
  map.on('moveend zoomend', refresh);
  group.on('add', refresh);

  let legendHtml = '';
  if (style) {
    legendHtml = legendItems(style).slice(0, 60).map((i) => `<li>${swatch(symbolToLeaflet(i.sym || DEFAULT_SYM))}${esc(i.label)}</li>`).join('');
  }
  let bounds = null;
  try { bounds = geo.getBounds(); if (!bounds.isValid()) bounds = null; } catch (e) { bounds = null; }

  return {
    group, legendHtml, bounds,
    setOpacity(o) {
      opacity = o;
      geo.eachLayer((l) => {
        if (l.setStyle) l.setStyle(pathStyle(l.feature));
        else if (l.setIcon) { const s = symFor(l.feature.properties) || {}; if (s.marker) l.setIcon(markerIcon(s.marker, o)); else l.setOpacity(o); }
      });
      refresh();
    },
    destroy() { map.off('moveend zoomend', refresh); },
  };
}

function swatch(s) {
  if (s.marker) return `<span class="sw" style="display:inline-flex;justify-content:center"><span style="width:10px;height:10px;border-radius:${s.marker.shape === 'circle' ? '50%' : '0'};background:${s.marker.fill};border:1px solid ${s.marker.stroke}"></span></span>`;
  if (s.fill && s.fillOpacity > 0) return `<span class="sw" style="background:${s.fillColor};opacity:${Math.max(0.3, s.fillOpacity)};border:${Math.min(3, s.weight)}px solid ${s.stroke ? s.color : 'transparent'}"></span>`;
  return `<span class="sw" style="border-bottom:${Math.min(4, Math.max(2, s.weight))}px ${s.dashArray ? 'dashed' : 'solid'} ${s.color}"></span>`;
}
