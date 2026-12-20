/* global proj4 */
// הגדרות מערכות קואורדינטות והמרות
export const DEFS = {
  ITM: '+proj=tmerc +lat_0=31.7343936111111 +lon_0=35.2045169444444 +k=1.0000067 +x_0=219529.584 +y_0=626907.39 +ellps=GRS80 +towgs84=-24.0024,-17.1032,-17.8444,-0.33077,-1.85269,1.66969,5.4248 +units=m +no_defs',
  ICS: '+proj=cass +lat_0=31.7340969444444 +lon_0=35.2120805555556 +x_0=170251.555 +y_0=1126867.909 +a=6378300.789 +b=6356566.435 +towgs84=-275.7224,94.7824,340.8944,-8.001,-4.42,-11.821,1 +units=m +no_defs',
  UTM36N: '+proj=utm +zone=36 +datum=WGS84 +units=m +no_defs',
  WGS84: '+proj=longlat +datum=WGS84 +no_defs',
};
proj4.defs('EPSG:2039', DEFS.ITM);
proj4.defs('EPSG:28193', DEFS.ICS);
proj4.defs('EPSG:32636', DEFS.UTM36N);

export function toITM(lat, lng) {
  const [x, y] = proj4(DEFS.WGS84, DEFS.ITM, [lng, lat]);
  return { x, y };
}

/** returns function([x,y]) -> [lng,lat] */
export function makeTransformer(crs) {
  if (!crs || crs === 'WGS84') return (c) => [c[0], c[1]];
  const def = DEFS[crs] || crs; // crs can also be a proj/WKT string
  const conv = proj4(def, DEFS.WGS84);
  return (c) => conv.forward([c[0], c[1]]);
}

/** reproject every coordinate in a GeoJSON geometry in place */
export function reprojectGeometry(geom, fn) {
  if (!geom) return geom;
  const rnd = (v) => Math.round(v * 1e8) / 1e8;
  const map = (c) => { const r = fn(c); return [rnd(r[0]), rnd(r[1])]; };
  switch (geom.type) {
    case 'Point': geom.coordinates = map(geom.coordinates); break;
    case 'MultiPoint': case 'LineString': geom.coordinates = geom.coordinates.map(map); break;
    case 'MultiLineString': case 'Polygon': geom.coordinates = geom.coordinates.map((r) => r.map(map)); break;
    case 'MultiPolygon': geom.coordinates = geom.coordinates.map((p) => p.map((r) => r.map(map))); break;
    case 'GeometryCollection': geom.geometries.forEach((g) => reprojectGeometry(g, fn)); break;
    default: break;
  }
  return geom;
}

/** guess CRS from a sample of projected coordinates (Israel) */
export function guessCrs(xs, ys) {
  if (!xs.length) return 'ITM';
  const mx = median(xs), my = median(ys);
  if (Math.abs(mx) <= 180 && Math.abs(my) <= 90) return 'WGS84';
  if (mx > 100000 && mx < 300000 && my > 350000 && my < 820000) return 'ITM';
  if (mx > 50000 && mx < 300000 && my > 850000 && my < 1350000) return 'ICS';
  if (mx > 500000 && mx < 900000 && my > 3200000 && my < 3700000) return 'UTM36N';
  return 'ITM';
}
function median(a) { const s = [...a].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; }

/** try to recognise an ESRI .prj */
export function crsFromPrj(prj) {
  if (!prj) return null;
  const p = prj.toUpperCase();
  if (p.includes('ISRAEL') && (p.includes('TM') || p.includes('TRANSVERSE')) || p.includes('2039') || p.includes('31.734393611')) return 'ITM';
  if (p.includes('CASSINI') || p.includes('PALESTINE') || p.includes('28193')) return 'ICS';
  if (p.includes('UTM') && p.includes('36N')) return 'UTM36N';
  if (p.startsWith('GEOGCS') && p.includes('WGS')) return 'WGS84';
  return prj; // let proj4 try to parse the WKT itself
}

export function fmt(n, d) { return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
