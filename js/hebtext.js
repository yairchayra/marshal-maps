// טקסט עברי שנכתב בפונטי SHX ישראליים: הוקלד במקלדת אנגלית (יאיר -> hthr)
// הפונט מצייר אותיות עבריות, אבל בקובץ נשמרות אותיות לטיניות. כאן ממירים חזרה.

const KEYMAP = {
  q: '/', w: "'", e: 'ק', r: 'ר', t: 'א', y: 'ט', u: 'ו', i: 'ן', o: 'ם', p: 'פ',
  a: 'ש', s: 'ד', d: 'ג', f: 'כ', g: 'ע', h: 'י', j: 'ח', k: 'ל', l: 'ך',
  z: 'ז', x: 'ס', c: 'ב', v: 'ה', b: 'נ', n: 'מ', m: 'צ',
};
// סימנים שבמקלדת העברית הם אותיות – ממירים רק כשהם צמודים לאות
const PUNCT = { ',': 'ת', '.': 'ץ', ';': 'ף' };
// במקלדת עברית הסוגריים הפוכים: ")3X11(" -> "(3X11)"
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };

const HEB_FONT_HINT = /sivan|michal|simpheb|heb|ktv|ktav|ktb|david|dvd|aharon|narkis|frank|miriam|ivri|hadas|gutt?man|yerush|hbrw|hbr|isr|hsimp|hromans|hstand|hshx/i;
export const looksHebrewFont = (key) => HEB_FONT_HINT.test(key);

/**
 * זיהוי לפי התוכן: עברית שהוקלדה באנגלית כמעט בלי a/e/i/o (ש/ק/ן/ם),
 * ו-i/o (ן/ם) מופיעים בעיקר בסוף מילה. טקסט אנגלי מכיל ~30% תנועות.
 */
export function looksHebrewTyped(texts) {
  const plain = texts.join(' ').replace(/\\[A-Za-z][^;\s]*;?/g, ' ').replace(/[{}]/g, ' ');
  const lower = (plain.match(/[a-z]/g) || []).length;
  const upper = (plain.match(/[A-Z]/g) || []).length;
  if (lower < 4 || upper > lower) return false;
  const words = plain.match(/[a-z,.;]+/g) || [];
  let vowels = 0, io = 0, ioFinal = 0;
  for (const w of words) {
    for (let i = 0; i < w.length; i++) {
      const c = w[i];
      if ('aeio'.includes(c)) vowels++;
      if (c === 'i' || c === 'o') { io++; if (i === w.length - 1 || !/[a-z]/.test(w[i + 1])) ioFinal++; }
    }
  }
  const ratio = vowels / lower;
  return ratio < 0.17 || (io >= 3 && ioFinal / io > 0.7 && ratio < 0.25);
}

export const fontKey = (f) => (f || '').split(/[\\/]/).pop().replace(/\.(shx|ttf|otf)$/i, '').trim().toLowerCase();

/** raw scan of the DXF: STYLE table + style name of every text entity (by handle) */
export function scanDxfStyles(text) {
  const lines = text.split(/\r?\n/);
  const styles = {};
  const entStyle = {};
  const entFlags = {}; // TEXT code 71: 2 = backward (mirrored), 4 = upside down
  let cur = null; // {type, handle, style, name, font, bigfont}
  const flush = () => {
    if (!cur) return;
    if (cur.type === 'STYLE' && cur.name) styles[cur.name.toUpperCase()] = { font: cur.font || '', bigfont: cur.bigfont || '' };
    else if (cur.handle && /^(TEXT|MTEXT|ATTRIB|ATTDEF)$/.test(cur.type)) {
      entStyle[cur.handle] = (cur.style || 'STANDARD').toUpperCase();
      if (cur.type !== 'MTEXT' && cur.flags) entFlags[cur.handle] = cur.flags;
    }
  };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1];
    if (code === '0') { flush(); cur = { type: val.trim() }; continue; }
    if (!cur) continue;
    switch (code) {
      case '5': cur.handle = val.trim(); break;
      case '2': if (cur.type === 'STYLE') cur.name = val.trim(); break;
      case '3': if (cur.type === 'STYLE') cur.font = val.trim(); break;
      case '4': if (cur.type === 'STYLE') cur.bigfont = val.trim(); break;
      case '7': if (cur.type !== 'STYLE') cur.style = val.trim(); break;
      case '71': if (cur.type === 'TEXT' || cur.type === 'ATTRIB') cur.flags = parseInt(val, 10) || 0; break;
      default: break;
    }
  }
  flush();
  return { styles, entStyle, entFlags };
}

function styleFontKey(styles, styleName) {
  const s = styles[(styleName || 'STANDARD').toUpperCase()];
  if (!s) return `style:${(styleName || 'STANDARD').toLowerCase()}`;
  return fontKey(s.font) || fontKey(s.bigfont) || `style:${styleName.toLowerCase()}`;
}

/** split TEXT / MTEXT into runs [{text, font, literal}] */
function toRuns(raw, isMText, baseFont) {
  let s = raw
    .replace(/%%[cC]/g, '\u0000Ø').replace(/%%[dD]/g, '\u0000°').replace(/%%[pP]/g, '\u0000±').replace(/%%[uUoO]/g, '');
  const runs = [];
  let font = baseFont;
  const stack = [];
  let buf = '';
  const push = () => { if (buf) { runs.push({ text: buf, font, literal: false }); buf = ''; } };
  const lit = (t) => { push(); runs.push({ text: t, font, literal: true }); };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\u0000') { lit(s[++i]); continue; }
    if (c === '\\') {
      const n = s[i + 1];
      if (n === 'U' && s[i + 2] === '+') { lit(String.fromCharCode(parseInt(s.substr(i + 3, 4), 16))); i += 6; continue; }
      if (!isMText) { buf += c; continue; }
      if (n === 'P') { lit('\n'); i++; continue; }
      if (n === '~') { lit(' '); i++; continue; }
      if (n === '\\' || n === '{' || n === '}') { lit(n); i++; continue; }
      if (n === 'F' || n === 'f') {
        const end = s.indexOf(';', i);
        if (end < 0) { i++; continue; }
        push(); font = fontKey(s.slice(i + 2, end).split('|')[0]) || font; i = end; continue;
      }
      if (n === 'S') {
        const end = s.indexOf(';', i);
        if (end < 0) { i++; continue; }
        buf += s.slice(i + 2, end).replace(/[#^]/g, '/'); i = end; continue;
      }
      if ('ACHQTWpacqhtw'.includes(n)) { const end = s.indexOf(';', i); i = end < 0 ? i + 1 : end; continue; }
      if ('LlOoKkNn'.includes(n)) { i++; continue; }
      i++; continue;
    }
    if (isMText && c === '{') { push(); stack.push(font); continue; }
    if (isMText && c === '}') { push(); if (stack.length) font = stack.pop(); continue; }
    buf += c;
  }
  push();
  return runs;
}

const isLatinLetter = (ch) => /[a-z]/i.test(ch);

/** keyboard-layout conversion of a single string */
export function convertString(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const lo = ch.toLowerCase();
    if (KEYMAP[lo] && ch === lo) { out += KEYMAP[lo]; continue; }
    if (MIRROR[ch]) { out += MIRROR[ch]; continue; }
    if (PUNCT[ch]) {
      const prev = s[i - 1] || '', next = s[i + 1] || '';
      const betweenDigits = /\d/.test(prev) && /\d/.test(next);
      if (!betweenDigits && (isLatinLetter(prev) && prev === prev.toLowerCase() || isLatinLetter(next) && next === next.toLowerCase())) {
        out += PUNCT[ch]; continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * בפונטים עבריים שמציירים מימין לשמאל (sivan, michal וכו') מספרים ואנגלית מוקלדים הפוך:
 * "061 n"n" = "160 מ"מ", "DDH" = "HDD". כאן הופכים חזרה כל רצף כזה.
 */
export function fixLtrRuns(s) {
  return s.replace(/[0-9A-Z](?:[0-9A-Z.,:\/\-]*[0-9A-Z])?/g, (m) => [...m].reverse().join(''));
}

/**
 * final display text of a DXF text feature.
 * opts: { fonts: Set<fontKey>, reverse: bool }
 */
export function renderText(raw, isMText, styleName, styles, opts) {
  const base = styleFontKey(styles, styleName);
  const runs = toRuns(raw || '', isMText, base);
  let changed = false;
  const parts = runs.map((r) => {
    if (r.literal || !opts.fonts.has(r.font)) return r.text;
    let t = convertString(r.text.replace(/\u00ad/g, ''));
    if (opts.reverse) t = fixLtrRuns(t);
    if (t !== r.text) changed = true;
    return t;
  });
  return { text: parts.join(''), changed };
}

/** list of fonts used by text features, with counts + samples */
export function fontStats(features, styles) {
  const stats = {};
  for (const f of features) {
    const p = f.properties;
    if (p.raw == null) continue;
    const base = styleFontKey(styles, p.style);
    const keys = new Set([base]);
    if (p.entity === 'MTEXT') toRuns(p.raw, true, base).forEach((r) => keys.add(r.font));
    keys.forEach((k) => {
      const s = stats[k] = stats[k] || { key: k, count: 0, samples: [], texts: [] };
      s.count++;
      if (s.samples.length < 4) s.samples.push(f);
      if (s.texts.length < 200) s.texts.push(p.raw);
    });
  }
  return Object.values(stats).sort((a, b) => b.count - a.count);
}
