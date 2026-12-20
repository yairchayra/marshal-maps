/* global DxfParser */
// המרת DXF ל-GeoJSON (בקואורדינטות המקור; ההטלה ל-WGS84 נעשית אחר כך)

const ACI = buildAci();

export function parseDxf(text) {
  const P = (window.DxfParser && (window.DxfParser.default || window.DxfParser.DxfParser)) || window.DxfParser;
  const parser = new P();
  return parser.parseSync(text);
}

/** returns {features, stats} — coordinates are raw CAD x,y */
export function dxfToFeatures(dxf, entStyle = {}, entFlags = {}) {
  const layers = (dxf.tables && dxf.tables.layer && dxf.tables.layer.layers) || {};
  const blocks = dxf.blocks || {};
  const features = [];
  const stats = {};
  const ident = { tx: 0, ty: 0, a: 1, b: 0, c: 0, d: 1 }; // affine: x' = a*x + c*y + tx ; y' = b*x + d*y + ty

  const layerColor = (name) => {
    const l = layers[name];
    if (!l) return '#000000';
    if (typeof l.color === 'number') return numToHex(l.color);
    if (typeof l.colorIndex === 'number') return ACI[Math.abs(l.colorIndex)] || '#000000';
    return '#000000';
  };
  const layerVisible = (name) => { const l = layers[name]; return !l || (l.visible !== false && !(l.colorIndex < 0) && !l.frozen); };

  function entColor(e, layerName, parentColor) {
    const ci = e.colorIndex;
    if (ci === 0) return parentColor || layerColor(layerName); // BYBLOCK
    if (ci === 256 || ci === undefined) {
      if (typeof e.color === 'number' && ci === undefined) return numToHex(e.color);
      return layerColor(layerName);
    }
    if (typeof e.color === 'number') return numToHex(e.color);
    return ACI[ci] || layerColor(layerName);
  }

  function walk(entities, TP, parentLayer, parentColor, depth) {
    if (!entities || depth > 8) return;
    for (const e of entities) {
      // ישויות דו-ממדיות עם extrusion הפוך (Z=-1, אובייקט שעבר mirror) – ה-X שלהן הפוך
      const T = isMirroredOcs(e) ? compose(TP, MIRROR_X) : TP;
      let layerName = e.layer || '0';
      if (layerName === '0' && parentLayer) layerName = parentLayer;
      if (!layerVisible(layerName)) continue;
      const color = entColor(e, layerName, parentColor);
      const pt = (p) => apply(T, p.x, p.y);
      const props = { layer: layerName, entity: e.type, color };
      let geom = null;
      try {
        switch (e.type) {
          case 'LINE':
            geom = { type: 'LineString', coordinates: e.vertices.map(pt) };
            break;
          case 'LWPOLYLINE':
          case 'POLYLINE': {
            const verts = (e.vertices || []).filter((v) => v && v.x !== undefined);
            if (e.type === 'POLYLINE' && (e.is3dPolygonMesh || e.isPolyfaceMesh)) break;
            const closed = !!(e.shape || e.closed);
            const coords = bulgePolyline(verts, closed).map((p) => apply(T, p[0], p[1]));
            if (coords.length >= 2) geom = { type: 'LineString', coordinates: coords };
            break;
          }
          case 'CIRCLE':
            geom = { type: 'LineString', coordinates: arcPoints(e.center, e.radius, 0, Math.PI * 2).map((p) => apply(T, p[0], p[1])) };
            break;
          case 'ARC': {
            let s = e.startAngle, en = e.endAngle;
            if (en <= s) en += Math.PI * 2;
            geom = { type: 'LineString', coordinates: arcPoints(e.center, e.radius, s, en).map((p) => apply(T, p[0], p[1])) };
            break;
          }
          case 'ELLIPSE': {
            const c = e.center, M = e.majorAxisEndPoint, r = e.axisRatio;
            let s = e.startAngle || 0, en = e.endAngle || Math.PI * 2;
            if (en <= s) en += Math.PI * 2;
            const n = Math.max(24, Math.ceil(64 * (en - s) / (Math.PI * 2)));
            const pts = [];
            for (let i = 0; i <= n; i++) {
              const t = s + (en - s) * i / n;
              pts.push([c.x + M.x * Math.cos(t) - r * M.y * Math.sin(t), c.y + M.y * Math.cos(t) + r * M.x * Math.sin(t)]);
            }
            geom = { type: 'LineString', coordinates: pts.map((p) => apply(T, p[0], p[1])) };
            break;
          }
          case 'SPLINE': {
            const src = (e.fitPoints && e.fitPoints.length > 1) ? e.fitPoints : e.controlPoints;
            if (src && src.length > 1) geom = { type: 'LineString', coordinates: src.map(pt) };
            break;
          }
          case 'POINT':
            geom = { type: 'Point', coordinates: pt(e.position) };
            break;
          case 'SOLID':
          case '3DFACE': {
            const v = (e.points || e.vertices || []).map(pt);
            if (v.length >= 3) {
              if (e.type === 'SOLID' && v.length === 4) { const t = v[2]; v[2] = v[3]; v[3] = t; }
              geom = { type: 'LineString', coordinates: [...v, v[0]] };
            }
            break;
          }
          case 'TEXT':
          case 'MTEXT':
          case 'ATTRIB': {
            const raw = e.text || '';
            // עיגון הטקסט: hx = 0 שמאל, 0.5 מרכז, 1 ימין; vy = 0 למעלה, 0.5 אמצע, 1 למטה
            let p = e.startPoint || e.position;
            let hx = 0, vy = 1;
            if (e.type === 'MTEXT') {
              const ap = e.attachmentPoint || 1;
              hx = [0, 0.5, 1][(ap - 1) % 3];
              vy = [0, 0.5, 1][Math.floor((ap - 1) / 3)];
            } else {
              const ha = e.halign || 0, va = e.valign || 0;
              if ((ha || va) && e.endPoint) p = e.endPoint;
              if ((ha === 3 || ha === 5) && e.startPoint && e.endPoint) p = { x: (e.startPoint.x + e.endPoint.x) / 2, y: (e.startPoint.y + e.endPoint.y) / 2 };
              hx = { 0: 0, 1: 0.5, 2: 1, 3: 0.5, 4: 0.5, 5: 0.5 }[ha] ?? 0;
              vy = ha === 4 || va === 2 ? 0.5 : va === 3 ? 0 : 1;
              // Backward (code 71 = 2): הטקסט נכתב מנקודת ההכנסה שמאלה – כך עובדים פונטי SHX עבריים
              if ((entFlags[e.handle] || 0) & 2) hx = 1 - hx;
            }
            if (!p || !raw.trim()) break;
            geom = { type: 'Point', coordinates: pt(p) };
            const det = T.a * T.d - T.b * T.c;
            const rot = det < 0 ? rotationOf(T) - (e.rotation || 0) : (e.rotation || 0) + rotationOf(T);
            // הטקסט הסופי נקבע אחר כך (applyTexts) – כולל המרת עברית מפונטי SHX
            props.raw = raw;
            props.style = entStyle[e.handle] || 'STANDARD';
            props.text = e.type === 'MTEXT' ? cleanMText(raw) : cleanText(raw);
            props.height = (e.textHeight || e.height || 1) * scaleOf(T);
            props.rotation = Math.round(rot * 10) / 10;
            props.ha = hx; props.va = vy;
            break;
          }
          case 'INSERT': {
            const blk = blocks[e.name];
            if (!blk) break;
            const bp = blk.position || { x: 0, y: 0 };
            const sx = e.xScale ?? 1, sy = e.yScale ?? 1;
            const rot = (e.rotation || 0) * Math.PI / 180;
            const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
            for (let ci = 0; ci < cols; ci++) {
              for (let ri = 0; ri < rows; ri++) {
                const ox = ci * (e.columnSpacing || 0), oy = ri * (e.rowSpacing || 0);
                // local: translate(-bp) -> scale -> offset -> rotate -> translate(pos)
                let L = { a: sx, b: 0, c: 0, d: sy, tx: -bp.x * sx + ox, ty: -bp.y * sy + oy };
                L = compose({ a: Math.cos(rot), b: Math.sin(rot), c: -Math.sin(rot), d: Math.cos(rot), tx: 0, ty: 0 }, L);
                L.tx += e.position.x; L.ty += e.position.y;
                walk(blk.entities, compose(T, L), layerName, color, depth + 1);
              }
            }
            if (e.attribs) walk(e.attribs, T, layerName, color, depth + 1);
            stats.INSERT = (stats.INSERT || 0) + 1;
            continue;
          }
          default:
            stats['(skipped) ' + e.type] = (stats['(skipped) ' + e.type] || 0) + 1;
            continue;
        }
      } catch (err) {
        stats['(error) ' + e.type] = (stats['(error) ' + e.type] || 0) + 1;
        continue;
      }
      if (geom) {
        features.push({ type: 'Feature', geometry: geom, properties: props });
        stats[e.type] = (stats[e.type] || 0) + 1;
      }
    }
  }

  walk(dxf.entities, ident, null, null, 0);
  return { features, stats };
}

const MIRROR_X = { a: -1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
// LINE, POINT, SPLINE, 3DFACE, ELLIPSE, MTEXT מוגדרים ב-WCS ואינם מושפעים
const OCS_TYPES = new Set(['LWPOLYLINE', 'POLYLINE', 'CIRCLE', 'ARC', 'TEXT', 'ATTRIB', 'INSERT', 'SOLID']);
function isMirroredOcs(e) {
  if (!OCS_TYPES.has(e.type)) return false;
  const z = e.extrusionDirectionZ ?? (e.extrusionDirection && e.extrusionDirection.z);
  return typeof z === 'number' && z < 0;
}

function apply(T, x, y) { return [T.a * x + T.c * y + T.tx, T.b * x + T.d * y + T.ty]; }
function compose(A, B) { // A∘B
  return {
    a: A.a * B.a + A.c * B.b, b: A.b * B.a + A.d * B.b,
    c: A.a * B.c + A.c * B.d, d: A.b * B.c + A.d * B.d,
    tx: A.a * B.tx + A.c * B.ty + A.tx, ty: A.b * B.tx + A.d * B.ty + A.ty,
  };
}
function rotationOf(T) { return Math.atan2(T.b, T.a) * 180 / Math.PI; }
function scaleOf(T) { return Math.sqrt(Math.abs(T.a * T.d - T.b * T.c)) || 1; }

function arcPoints(c, r, s, e) {
  const n = Math.max(12, Math.ceil(72 * (e - s) / (Math.PI * 2)));
  const pts = [];
  for (let i = 0; i <= n; i++) { const t = s + (e - s) * i / n; pts.push([c.x + r * Math.cos(t), c.y + r * Math.sin(t)]); }
  return pts;
}

function bulgePolyline(verts, closed) {
  const out = [];
  const n = verts.length;
  const segs = closed ? n : n - 1;
  if (n) out.push([verts[0].x, verts[0].y]);
  for (let i = 0; i < segs; i++) {
    const p1 = verts[i], p2 = verts[(i + 1) % n];
    const b = p1.bulge || 0;
    if (Math.abs(b) > 1e-9) {
      const theta = 4 * Math.atan(b);
      const dx = p2.x - p1.x, dy = p2.y - p1.y;
      const chord = Math.hypot(dx, dy);
      if (chord > 0) {
        const r = chord / (2 * Math.sin(theta / 2));
        const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
        const h = r * Math.cos(theta / 2);
        // center lies to the left of p1->p2 for positive bulge
        const nx = -dy / chord, ny = dx / chord;
        const cx = mx + nx * h, cy = my + ny * h;
        const a1 = Math.atan2(p1.y - cy, p1.x - cx);
        const steps = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 36)));
        for (let k = 1; k <= steps; k++) {
          const t = a1 + theta * k / steps;
          out.push([cx + Math.abs(r) * Math.cos(t), cy + Math.abs(r) * Math.sin(t)]);
        }
        out[out.length - 1] = [p2.x, p2.y];
        continue;
      }
    }
    out.push([p2.x, p2.y]);
  }
  return out;
}

function cleanText(t) {
  return t.replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoO]/g, '');
}
function cleanMText(t) {
  return cleanText(t)
    .replace(/\\P/g, '\n')
    .replace(/\\[ACFHQTWfhqtw][^;]*;/g, '')
    .replace(/\\S([^;]*);/g, (m, s) => s.replace(/[#^]/g, '/'))
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, '\\');
}

function numToHex(n) { return '#' + (n & 0xffffff).toString(16).padStart(6, '0'); }

function buildAci() {
  const base = ['#000000', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#000000',
    '#808080', '#c0c0c0'];
  const a = base.slice();
  // 10..249 : hue wheel, 24 hues x 10 shades
  const shades = [[1, 1], [1, 0.5], [0.65, 1], [0.65, 0.5], [0.5, 1], [0.5, 0.5], [0.3, 1], [0.3, 0.5], [0.15, 1], [0.15, 0.5]];
  for (let i = 10; i < 250; i++) {
    const hue = Math.floor((i - 10) / 10) * 15;
    const [v, s] = shades[(i - 10) % 10];
    a[i] = hsvToHex(hue, s === 1 ? 1 : 0.5, v);
  }
  const greys = ['#333333', '#505050', '#696969', '#828282', '#bebebe', '#ffffff'];
  for (let i = 0; i < 6; i++) a[250 + i] = greys[i];
  return a;
}
function hsvToHex(h, s, v) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(Math.min(k, 4 - k, 1), 0); };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
