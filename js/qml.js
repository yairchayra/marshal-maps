// פענוח קובץ סגנון QGIS (QML) והמרתו לסגנון Leaflet
const MM = 3.78; // px per mm (96dpi)

/** parse QML text -> plain JSON style object (saved to git with the layer) */
export function parseQml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('קובץ QML לא תקין');
  const r = doc.querySelector('renderer-v2');
  const style = { renderer: 'single', symbols: {}, opacity: 1 };
  const layerOpacity = doc.querySelector('layerOpacity');
  if (layerOpacity) style.opacity = parseFloat(layerOpacity.textContent) || 1;
  if (!r) return style;

  const type = r.getAttribute('type');
  const symbolsEl = childEl(r, 'symbols');
  if (symbolsEl) {
    for (const s of childEls(symbolsEl, 'symbol')) style.symbols[s.getAttribute('name')] = parseSymbol(s);
  }
  if (type === 'singleSymbol') {
    style.renderer = 'single';
    style.default = '0';
  } else if (type === 'categorizedSymbol') {
    style.renderer = 'categorized';
    style.attr = r.getAttribute('attr');
    style.categories = childEls(childEl(r, 'categories'), 'category').map((c) => ({
      value: c.getAttribute('value'), symbol: c.getAttribute('symbol'),
      label: c.getAttribute('label'), render: c.getAttribute('render') !== 'false',
    }));
  } else if (type === 'graduatedSymbol') {
    style.renderer = 'graduated';
    style.attr = r.getAttribute('attr');
    style.ranges = childEls(childEl(r, 'ranges'), 'range').map((c) => ({
      lower: parseFloat(c.getAttribute('lower')), upper: parseFloat(c.getAttribute('upper')),
      symbol: c.getAttribute('symbol'), label: c.getAttribute('label'), render: c.getAttribute('render') !== 'false',
    }));
  } else if (type === 'RuleRenderer') {
    style.renderer = 'rule';
    style.rules = [];
    const walk = (el, parentFilters) => {
      for (const rule of childEls(el, 'rule')) {
        if (rule.getAttribute('checkstate') === '0') continue;
        const f = rule.getAttribute('filter');
        const filters = f ? [...parentFilters, f] : parentFilters;
        const sym = rule.getAttribute('symbol');
        if (sym != null) style.rules.push({ filters, symbol: sym, label: rule.getAttribute('label') || f || '' });
        walk(rule, filters);
      }
    };
    walk(childEl(r, 'rules'), []);
  } else {
    style.renderer = 'single';
    style.default = Object.keys(style.symbols)[0];
  }

  // labels
  const lab = doc.querySelector('labeling');
  if (lab && lab.getAttribute('type') === 'simple') {
    const ts = lab.querySelector('text-style');
    if (ts && ts.getAttribute('fieldName')) {
      style.labels = {
        field: ts.getAttribute('fieldName'),
        isExpression: ts.getAttribute('isExpression') === '1',
        color: qColor(ts.getAttribute('textColor') || '0,0,0,255').color,
        size: Math.max(9, Math.round((parseFloat(ts.getAttribute('fontSize')) || 10) * 1.333)),
      };
    }
  }
  if (style.labels && doc.documentElement.getAttribute('labelsEnabled') === '0') delete style.labels;
  return style;
}

function childEl(el, name) { if (!el) return null; for (const c of el.children) if (c.tagName === name) return c; return null; }
function childEls(el, name) { if (!el) return []; return [...el.children].filter((c) => c.tagName === name); }

function readProps(layerEl) {
  const props = {};
  // QGIS < 3.26: <prop k= v=>
  for (const p of layerEl.querySelectorAll(':scope > prop')) props[p.getAttribute('k')] = p.getAttribute('v');
  // QGIS >= 3.26: <Option type="Map"><Option name= value=>
  const map = childEl(layerEl, 'Option');
  if (map) for (const o of childEls(map, 'Option')) if (o.getAttribute('name')) props[o.getAttribute('name')] = o.getAttribute('value');
  return props;
}

function parseSymbol(symEl) {
  const sym = { type: symEl.getAttribute('type'), alpha: parseFloat(symEl.getAttribute('alpha') ?? '1'), layers: [] };
  for (const l of childEls(symEl, 'layer')) {
    if (l.getAttribute('enabled') === '0') continue;
    sym.layers.push({ cls: l.getAttribute('class'), props: readProps(l) });
  }
  return sym;
}

export function qColor(v) {
  if (!v) return { color: '#000000', alpha: 1 };
  if (v.startsWith('#')) return { color: v.slice(0, 7), alpha: 1 };
  const n = v.split(',').slice(0, 4).map((x) => parseFloat(x));
  const [r, g, b] = n;
  const a = n.length > 3 && !Number.isNaN(n[3]) ? n[3] / 255 : 1;
  return { color: '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x || 0))).toString(16).padStart(2, '0')).join(''), alpha: a };
}

function toPx(val, unit) {
  const v = parseFloat(val);
  if (Number.isNaN(v)) return 1;
  switch ((unit || 'MM').toLowerCase()) {
    case 'pixel': return v;
    case 'point': return v * 1.333;
    case 'mapunit': return Math.max(1, Math.min(v, 6));
    case 'inch': return v * 96;
    default: return v * MM;
  }
}

function dash(style) {
  switch (style) {
    case 'dash': return '8 4';
    case 'dot': return '2 4';
    case 'dash dot': return '8 4 2 4';
    case 'dash dot dot': return '8 4 2 4 2 4';
    default: return null;
  }
}

/** symbol -> Leaflet path options + marker info */
export function symbolToLeaflet(sym, layerOpacity = 1) {
  const out = { stroke: true, color: '#3388ff', weight: 1, opacity: 1, fill: false, fillColor: '#3388ff', fillOpacity: 0, dashArray: null };
  if (!sym) return out;
  const A = (sym.alpha ?? 1) * layerOpacity;
  let gotFill = false, gotStroke = false;
  for (const { cls, props: p } of sym.layers) {
    if (cls === 'SimpleFill' || cls === 'ShapeburstFill' || cls === 'GradientFill' || cls === 'LinePatternFill' || cls === 'PointPatternFill') {
      if (!gotFill) {
        const c = qColor(p.color || p.color1 || '128,128,128,255');
        const style = p.style || 'solid';
        out.fill = style !== 'no';
        out.fillColor = c.color;
        out.fillOpacity = style === 'no' ? 0 : (style === 'solid' ? c.alpha : c.alpha * 0.35) * A;
        if (cls === 'LinePatternFill' || cls === 'PointPatternFill') { out.fill = true; out.fillOpacity = 0.25 * A; }
        gotFill = true;
      }
      if (!gotStroke && (p.outline_color || p.outline_style)) {
        const oc = qColor(p.outline_color || '0,0,0,255');
        const os = p.outline_style || 'solid';
        out.stroke = os !== 'no';
        out.color = oc.color;
        out.opacity = oc.alpha * A;
        out.weight = os === 'no' ? 0 : Math.max(0.5, toPx(p.outline_width || '0.26', p.outline_width_unit));
        out.dashArray = dash(os);
        gotStroke = os !== 'no';
      }
    } else if (cls === 'SimpleLine') {
      if (!gotStroke || sym.type === 'line') {
        const c = qColor(p.line_color || p.color || '0,0,0,255');
        const ls = p.line_style || 'solid';
        out.stroke = ls !== 'no';
        out.color = c.color;
        out.opacity = c.alpha * A;
        out.weight = Math.max(0.5, toPx(p.line_width || '0.26', p.line_width_unit));
        out.dashArray = dash(ls);
        gotStroke = true;
      }
    } else if (cls === 'SimpleMarker' || cls === 'FontMarker' || cls === 'SvgMarker' || cls === 'EllipseMarker') {
      const c = qColor(p.color || '255,0,0,255');
      const oc = qColor(p.outline_color || '0,0,0,255');
      out.marker = {
        shape: cls === 'SimpleMarker' ? (p.name || 'circle') : 'circle',
        size: Math.max(4, toPx(p.size || '2', p.size_unit)),
        fill: c.color, fillOpacity: c.alpha * A,
        stroke: oc.color, strokeOpacity: (p.outline_style === 'no' ? 0 : oc.alpha) * A,
        strokeWidth: Math.max(0.5, toPx(p.outline_width || '0', p.outline_width_unit) || 1),
        angle: parseFloat(p.angle || '0') || 0,
      };
    } else if (cls === 'MarkerLine' || cls === 'ArrowLine') {
      if (!gotStroke) { out.color = '#555'; out.weight = 1.5; gotStroke = true; }
    }
  }
  if (sym.type === 'line') { out.fill = false; out.fillOpacity = 0; }
  if (sym.type === 'fill' && !gotStroke && !sym.layers.some((l) => l.cls === 'SimpleFill')) { out.stroke = false; }
  return out;
}

/** returns symbol key for a feature (or null = not drawn) */
export function symbolKeyFor(style, props) {
  switch (style.renderer) {
    case 'categorized': {
      const v = props[style.attr];
      const sv = v == null ? '' : String(v);
      let fallback = null;
      for (const c of style.categories) {
        if (c.value === '' || c.value == null) { fallback = c; continue; }
        if (c.value === sv || (typeof v === 'number' && parseFloat(c.value) === v)) return c.render ? c.symbol : null;
      }
      return fallback && fallback.render ? fallback.symbol : null;
    }
    case 'graduated': {
      const v = parseFloat(props[style.attr]);
      if (Number.isNaN(v)) return null;
      for (const r of style.ranges) if (v >= r.lower && v <= r.upper) return r.render ? r.symbol : null;
      return null;
    }
    case 'rule': {
      let matched = null;
      for (const r of style.rules) {
        const isElse = r.filters.some((f) => f.trim().toUpperCase() === 'ELSE');
        if (isElse) continue;
        if (r.filters.every((f) => evalExpr(f, props))) { matched = r.symbol; break; }
      }
      if (matched == null) {
        const els = style.rules.find((r) => r.filters.some((f) => f.trim().toUpperCase() === 'ELSE'));
        if (els) matched = els.symbol;
      }
      return matched;
    }
    default:
      return style.default ?? Object.keys(style.symbols)[0];
  }
}

export function legendItems(style) {
  const items = [];
  if (style.renderer === 'categorized') style.categories.forEach((c) => c.render && items.push({ label: c.label || c.value || '(אחר)', symbol: c.symbol }));
  else if (style.renderer === 'graduated') style.ranges.forEach((r) => r.render && items.push({ label: r.label || `${r.lower} - ${r.upper}`, symbol: r.symbol }));
  else if (style.renderer === 'rule') style.rules.forEach((r) => items.push({ label: r.label, symbol: r.symbol }));
  return items.map((i) => ({ ...i, sym: style.symbols[i.symbol] }));
}

/* ---------- mini QGIS expression evaluator (common cases) ---------- */
export function evalExpr(expr, props) {
  try {
    const toks = tokenize(expr);
    let i = 0;
    const peek = () => toks[i];
    const next = () => toks[i++];
    const isKw = (t, k) => t && t.t === 'id' && t.v.toUpperCase() === k;

    function parseOr() { let l = parseAnd(); while (isKw(peek(), 'OR')) { next(); const r = parseAnd(); l = !!l || !!r; } return l; }
    function parseAnd() { let l = parseNot(); while (isKw(peek(), 'AND')) { next(); const r = parseNot(); l = !!l && !!r; } return l; }
    function parseNot() { if (isKw(peek(), 'NOT')) { next(); return !parseNot(); } return parseCmp(); }
    function parseCmp() {
      const l = parseAdd();
      const t = peek();
      if (!t) return l;
      if (t.t === 'op' && ['=', '!=', '<>', '<', '>', '<=', '>='].includes(t.v)) {
        next(); const r = parseAdd();
        if (l == null || r == null) return null;
        const [a, b] = coerce(l, r);
        switch (t.v) { case '=': return a === b; case '!=': case '<>': return a !== b; case '<': return a < b; case '>': return a > b; case '<=': return a <= b; default: return a >= b; }
      }
      if (isKw(t, 'IS')) { next(); let neg = false; if (isKw(peek(), 'NOT')) { next(); neg = true; } next(); /* NULL */ return neg ? l != null : l == null; }
      if (isKw(t, 'LIKE') || isKw(t, 'ILIKE')) {
        const ci = isKw(t, 'ILIKE'); next(); const pat = parseAdd();
        if (l == null) return false;
        const re = new RegExp('^' + String(pat).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', ci ? 'i' : '');
        return re.test(String(l));
      }
      let neg = false;
      if (isKw(t, 'NOT') && isKw(toks[i + 1], 'IN')) { next(); neg = true; }
      if (isKw(peek(), 'IN')) {
        next(); next(); // (
        const vals = [];
        while (peek() && !(peek().t === 'op' && peek().v === ')')) { vals.push(parseAdd()); if (peek() && peek().v === ',') next(); }
        next();
        const hit = vals.some((v) => { const [a, b] = coerce(l, v); return a === b; });
        return neg ? !hit : hit;
      }
      return l;
    }
    function parseAdd() {
      let l = parseUnary();
      while (peek() && peek().t === 'op' && ['+', '-', '||'].includes(peek().v)) {
        const op = next().v; const r = parseUnary();
        if (op === '||') l = `${l ?? ''}${r ?? ''}`; else l = op === '+' ? Number(l) + Number(r) : Number(l) - Number(r);
      }
      return l;
    }
    function parseUnary() {
      const t = next();
      if (!t) return null;
      if (t.t === 'num') return t.v;
      if (t.t === 'str') return t.v;
      if (t.t === 'field') return props[t.v] ?? null;
      if (t.t === 'op' && t.v === '(') { const v = parseOr(); next(); return v; }
      if (t.t === 'op' && t.v === '-') return -parseUnary();
      if (t.t === 'id') {
        const u = t.v.toUpperCase();
        if (u === 'NULL') return null;
        if (u === 'TRUE') return true;
        if (u === 'FALSE') return false;
        if (peek() && peek().v === '(') { // function: support a few
          next(); const args = [];
          while (peek() && peek().v !== ')') { args.push(parseOr()); if (peek() && peek().v === ',') next(); }
          next();
          const fn = t.v.toLowerCase();
          if (fn === 'lower') return args[0] == null ? null : String(args[0]).toLowerCase();
          if (fn === 'upper') return args[0] == null ? null : String(args[0]).toUpperCase();
          if (fn === 'to_int' || fn === 'toint') return parseInt(args[0], 10);
          if (fn === 'to_real' || fn === 'toreal') return parseFloat(args[0]);
          if (fn === 'to_string' || fn === 'tostring') return args[0] == null ? null : String(args[0]);
          if (fn === 'coalesce') return args.find((a) => a != null) ?? null;
          return null;
        }
        return props[t.v] ?? null; // bare field name
      }
      return null;
    }
    return !!parseOr();
  } catch (e) {
    return false;
  }
}

function coerce(a, b) {
  const na = typeof a === 'number' ? a : (a !== '' && !Number.isNaN(Number(a)) ? Number(a) : null);
  const nb = typeof b === 'number' ? b : (b !== '' && !Number.isNaN(Number(b)) ? Number(b) : null);
  if ((typeof a === 'number' || typeof b === 'number') && na != null && nb != null) return [na, nb];
  return [String(a), String(b)];
}

function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"') { let j = i + 1, v = ''; while (j < s.length && s[j] !== '"') v += s[j++]; out.push({ t: 'field', v }); i = j + 1; continue; }
    if (c === "'") {
      let j = i + 1, v = '';
      while (j < s.length) { if (s[j] === "'" && s[j + 1] === "'") { v += "'"; j += 2; continue; } if (s[j] === "'") break; v += s[j++]; }
      out.push({ t: 'str', v }); i = j + 1; continue;
    }
    if (/[0-9.]/.test(c)) { let j = i; while (j < s.length && /[0-9.eE]/.test(s[j])) j++; out.push({ t: 'num', v: parseFloat(s.slice(i, j)) }); i = j; continue; }
    const two = s.slice(i, i + 2);
    if (['<=', '>=', '!=', '<>', '||'].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('=<>(),+-*/'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if (/[\p{L}_]/u.test(c)) { let j = i; while (j < s.length && /[\p{L}\p{N}_]/u.test(s[j])) j++; out.push({ t: 'id', v: s.slice(i, j) }); i = j; continue; }
    i++;
  }
  return out;
}
