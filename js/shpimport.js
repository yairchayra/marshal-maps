/* global JSZip, shp */
// קריאת SHP ארוז ב-ZIP (+ QML אופציונלי)
import { makeTransformer, reprojectGeometry, crsFromPrj, guessCrs } from './coords.js?v=20261220144937';
import { parseQml } from './qml.js?v=20261220144937';

/** returns [{name, geojson, style, qmlText, crs}] */
export async function readShpZip(arrayBuffer, forcedCrs) {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const files = {};
  zip.forEach((path, f) => {
    if (f.dir || path.includes('__MACOSX')) return;
    const base = path.split('/').pop();
    const dot = base.lastIndexOf('.');
    if (dot < 0) return;
    const stem = path.slice(0, path.length - (base.length - dot));
    const ext = base.slice(dot + 1).toLowerCase();
    (files[stem] = files[stem] || {})[ext] = f;
  });
  const stems = Object.keys(files).filter((s) => files[s].shp);
  if (!stems.length) throw new Error('לא נמצא קובץ .shp בתוך ה-ZIP');
  const allQml = Object.keys(files).filter((s) => files[s].qml);

  const out = [];
  for (const stem of stems) {
    const g = files[stem];
    const shpBuf = await g.shp.async('arraybuffer');
    const prj = g.prj ? await g.prj.async('string') : null;
    const cpg = g.cpg ? (await g.cpg.async('string')).trim() : null;
    let props = [];
    if (g.dbf) {
      const dbfBuf = await g.dbf.async('arraybuffer');
      props = shp.parseDbf(dbfBuf, cpg || detectEncoding(dbfBuf));
    }
    const geoms = shp.parseShp(shpBuf); // raw coordinates, no reprojection
    const features = geoms.map((geometry, i) => ({ type: 'Feature', geometry, properties: props[i] || {} }))
      .filter((f) => f.geometry);

    let crs = forcedCrs || crsFromPrj(prj);
    if (!crs) {
      const xs = [], ys = [];
      sampleCoords(features, xs, ys);
      crs = guessCrs(xs, ys);
    }
    const fn = makeTransformer(crs);
    features.forEach((f) => reprojectGeometry(f.geometry, fn));

    let qmlFile = g.qml;
    if (!qmlFile && allQml.length === 1) qmlFile = files[allQml[0]].qml;
    let style = null, qmlText = null;
    if (qmlFile) {
      qmlText = await qmlFile.async('string');
      style = parseQml(qmlText);
    }
    out.push({
      name: stem.split('/').pop(),
      geojson: { type: 'FeatureCollection', features },
      style, qmlText, crs: typeof crs === 'string' && crs.length < 10 ? crs : 'prj',
    });
  }
  return out;
}

function sampleCoords(features, xs, ys) {
  for (const f of features.slice(0, 200)) {
    const c = firstCoord(f.geometry.coordinates);
    if (c) { xs.push(c[0]); ys.push(c[1]); }
  }
}
function firstCoord(c) { while (Array.isArray(c) && Array.isArray(c[0])) c = c[0]; return Array.isArray(c) ? c : null; }

/** DBF without .cpg: check language driver byte, then try UTF-8, fall back to windows-1255 (Hebrew) */
function detectEncoding(buf) {
  const u8 = new Uint8Array(buf);
  const ldid = u8[29];
  if (ldid === 0x7d) return 'windows-1255';
  if (ldid === 0x57 || ldid === 0x03) { /* ANSI — keep checking */ }
  const headerLen = u8[8] | (u8[9] << 8);
  const sample = u8.subarray(headerLen, Math.min(u8.length, headerLen + 200000));
  try { new TextDecoder('utf-8', { fatal: true }).decode(sample); return 'utf-8'; } catch (e) { return 'windows-1255'; }
}
