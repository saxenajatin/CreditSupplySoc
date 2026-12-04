// Test helper: print the text of a PDF as JSON (one string per page), the way a PDF reader's copy/search sees it.
//
// Gujarati is shaped: conjuncts (શ્રી) and reordered vowel signs (િ) become glyphs that have no one-to-one Unicode
// value. Chromium (Skia) therefore wraps such clusters in marked content carrying the source text,
// `/Span <</ActualText <FEFF…>>> BDC … EMC`, which Acrobat and pdfium use for copy and search. pdf.js ignores
// ActualText, so this reader decodes the content streams itself: inside an ActualText span it takes the span's text;
// elsewhere it maps glyph codes through the font's ToUnicode CMap. Written for the PDFs this API renders (Chromium:
// classic cross-reference table, Flate streams, Type0/Identity-H fonts); not a general PDF parser.
import fs from 'node:fs';
import zlib from 'node:zlib';

const buf = fs.readFileSync(process.argv[2]);
const src = buf.toString('latin1');

// ── Objects ────────────────────────────────────────────────────────────────
const objects = new Map();
for (const m of src.matchAll(/(\d+) 0 obj\b/g)) {
  const start = m.index + m[0].length;
  const end = src.indexOf('endobj', start);
  const body = src.slice(start, end);
  const s = body.indexOf('stream');
  let dict = body;
  let stream = null;
  if (s >= 0 && /^stream\r?\n/.test(body.slice(s))) {
    dict = body.slice(0, s);
    const dataStart = start + s + (body[s + 6] === '\r' ? 8 : 7);
    const len = Number((dict.match(/\/Length (\d+)(?! \d+ R)/) ?? [])[1]);
    const raw = buf.subarray(dataStart, Number.isFinite(len) ? dataStart + len : start + body.lastIndexOf('endstream'));
    stream = /\/FlateDecode/.test(dict) ? zlib.inflateSync(raw) : raw;
  }
  objects.set(Number(m[1]), { dict, stream });
}
const ref = (s) => Number((s.match(/^\s*(\d+) 0 R/) ?? [])[1]);
/** Value of a key in a dictionary text: a reference, a name, or a nested << >> dictionary. */
function entry(dict, key) {
  const i = dict.indexOf(`/${key}`);
  if (i < 0) return null;
  let rest = dict.slice(i + key.length + 1).trimStart();
  if (rest.startsWith('<<')) {
    let depth = 0;
    for (let j = 0; j < rest.length - 1; j++) {
      if (rest.startsWith('<<', j)) { depth++; j++; } else if (rest.startsWith('>>', j)) { depth--; j++; if (!depth) return rest.slice(0, j + 1); }
    }
  }
  return rest;
}
const resolveDict = (v) => (v === null ? '' : v.startsWith('<<') ? v : objects.get(ref(v))?.dict ?? '');

// ── Fonts: ToUnicode CMaps ─────────────────────────────────────────────────
const hexToString = (h) => {
  let out = '';
  for (let i = 0; i + 3 < h.length + 0; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
  return out;
};
function parseCMap(text) {
  const map = new Map();
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, a, b] of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(a, 16), hexToString(b));
  }
  for (const block of block_ranges(text)) {
    const [lo, hi, dst] = block;
    if (Array.isArray(dst)) dst.forEach((d, k) => map.set(lo + k, hexToString(d)));
    else for (let c = lo; c <= hi; c++) map.set(c, hexToString(dst.slice(0, -4) + (parseInt(dst.slice(-4), 16) + c - lo).toString(16).padStart(4, '0')));
  }
  return map;
}
function block_ranges(text) {
  const out = [];
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, a, b, arr, d] of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:\[([^\]]*)\]|<([0-9A-Fa-f]+)>)/g)) {
      out.push([parseInt(a, 16), parseInt(b, 16), arr !== undefined ? [...arr.matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1]) : d]);
    }
  }
  return out;
}
const fontCache = new Map();
function font(objNo) {
  if (!fontCache.has(objNo)) {
    const d = objects.get(objNo)?.dict ?? '';
    const tu = entry(d, 'ToUnicode');
    const cmap = tu ? parseCMap(objects.get(ref(tu))?.stream?.toString('latin1') ?? '') : new Map();
    fontCache.set(objNo, { twoByte: /\/Subtype\s*\/Type0/.test(d), cmap });
  }
  return fontCache.get(objNo);
}

// ── Content stream tokenizer ───────────────────────────────────────────────
function* tokens(s) {
  let i = 0;
  const ws = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
  while (i < s.length) {
    const c = s[i];
    if (ws(c)) { i++; continue; }
    if (c === '%') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '<' && s[i + 1] === '<') { yield { t: 'dictStart' }; i += 2; continue; }
    if (c === '>' && s[i + 1] === '>') { yield { t: 'dictEnd' }; i += 2; continue; }
    if (c === '<') { const j = s.indexOf('>', i); yield { t: 'hex', v: s.slice(i + 1, j).replace(/\s/g, '') }; i = j + 1; continue; }
    if (c === '(') {
      let depth = 1, j = i + 1, out = '';
      while (j < s.length && depth) {
        const ch = s[j];
        if (ch === '\\') {
          const n = s[j + 1];
          const esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[n];
          if (esc !== undefined) { out += esc; j += 2; } else if (/[0-7]/.test(n)) { const o = s.slice(j + 1).match(/^[0-7]{1,3}/)[0]; out += String.fromCharCode(parseInt(o, 8)); j += 1 + o.length; } else { j += 2; }
          continue;
        }
        if (ch === '(') depth++;
        if (ch === ')') { depth--; if (!depth) break; }
        out += ch; j++;
      }
      yield { t: 'str', v: out }; i = j + 1; continue;
    }
    if (c === '[') { yield { t: 'arrStart' }; i++; continue; }
    if (c === ']') { yield { t: 'arrEnd' }; i++; continue; }
    let j = i + 1;
    while (j < s.length && !ws(s[j]) && !'[]<>()/%'.includes(s[j])) j++;
    const word = s.slice(i, j);
    i = j;
    if (c === '/') yield { t: 'name', v: word.slice(1) };
    else if (/^[-+.\d]/.test(word)) yield { t: 'num', v: Number(word) };
    else yield { t: 'op', v: word };
  }
}
/** PDF text string (literal or hex) to JS: UTF-16BE with a byte-order mark, else byte-per-character. */
const textString = (tok) => {
  const bytes = tok.t === 'hex' ? tok.v.match(/../g)?.map((h) => parseInt(h, 16)) ?? [] : [...tok.v].map((ch) => ch.charCodeAt(0));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let k = 2; k + 1 < bytes.length; k += 2) out += String.fromCharCode((bytes[k] << 8) | bytes[k + 1]);
    return out;
  }
  return String.fromCharCode(...bytes);
};

function pageText(contents, fonts) {
  let out = '';
  let cur = null;
  const marks = []; // one per BMC/BDC: true when it carries ActualText
  const suppressed = () => marks.includes(true);
  const show = (tok) => {
    if (suppressed() || !cur) return;
    const bytes = tok.t === 'hex' ? tok.v.match(/../g)?.map((h) => parseInt(h, 16)) ?? [] : [...tok.v].map((ch) => ch.charCodeAt(0));
    for (let k = 0; k < bytes.length; k += cur.twoByte ? 2 : 1) {
      const code = cur.twoByte ? (bytes[k] << 8) | bytes[k + 1] : bytes[k];
      out += cur.cmap.get(code) ?? '�';
    }
  };
  const stack = [];
  let dict = null; // collects an inline BDC property dictionary
  for (const tok of tokens(contents)) {
    if (tok.t === 'dictStart') { dict = []; continue; }
    if (tok.t === 'dictEnd') { stack.push({ t: 'dict', v: dict }); dict = null; continue; }
    if (dict) { dict.push(tok); continue; }
    if (tok.t !== 'op') { stack.push(tok); continue; }
    switch (tok.v) {
      case 'Tf': { const name = stack[stack.length - 2]?.v; cur = fonts.get(name) ?? null; break; }
      case 'Tj': case "'": case '"': show(stack[stack.length - 1]); break;
      case 'TJ': for (const x of stack) if (x.t === 'hex' || x.t === 'str') show(x); break;
      case 'BMC': marks.push(false); break;
      case 'BDC': {
        const props = stack[stack.length - 1];
        let actual = null;
        if (props?.t === 'dict') {
          const k = props.v.findIndex((x) => x.t === 'name' && x.v === 'ActualText');
          if (k >= 0) actual = textString(props.v[k + 1]);
        }
        if (actual !== null && !suppressed()) out += actual;
        marks.push(actual !== null);
        break;
      }
      case 'EMC': marks.pop(); break;
      case 'ET': out += ' '; break;
      case 'T*': case 'Td': case 'TD': out += ''; break;
      default: break;
    }
    stack.length = 0;
  }
  return out;
}

// ── Pages, in order ────────────────────────────────────────────────────────
const catalog = [...objects.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
const pages = [];
const walk = (no) => {
  const d = objects.get(no)?.dict ?? '';
  if (/\/Type\s*\/Pages/.test(d)) {
    const kids = entry(d, 'Kids') ?? '';
    for (const [, k] of kids.slice(0, kids.indexOf(']')).matchAll(/(\d+) 0 R/g)) walk(Number(k));
  } else pages.push(no);
};
walk(ref(entry(catalog.dict, 'Pages')));

const result = pages.map((no) => {
  const d = objects.get(no).dict;
  const res = resolveDict(entry(d, 'Resources'));
  const fontDict = resolveDict(entry(res, 'Font'));
  const fonts = new Map([...fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+) 0 R/g)].map(([, name, n]) => [name, font(Number(n))]));
  const c = entry(d, 'Contents') ?? '';
  const refs = c.startsWith('[') ? [...c.slice(0, c.indexOf(']')).matchAll(/(\d+) 0 R/g)].map((x) => Number(x[1])) : [ref(c)];
  return pageText(refs.map((r) => objects.get(r)?.stream?.toString('latin1') ?? '').join('\n'), fonts);
});
process.stdout.write(JSON.stringify(result));
