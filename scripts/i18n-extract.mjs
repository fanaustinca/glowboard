// Collects every piece of user-facing English in the app into js/i18n/strings.json, the list the translations cover.
//   node scripts/i18n-extract.mjs
// Template literals become keys with numbered slots ({0}, {1}, …) for their ${…} parts; HTML is split into the text
// between tags plus the translatable attributes (placeholder, title, aria-label, alt). Run it after changing any UI text,
// then `node scripts/i18n-translate.mjs` fills in the new strings for every language.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const ROOT = new URL('..', import.meta.url).pathname;
const FILES = readdirSync(`${ROOT}js`).filter((f) => f.endsWith('.js') && !['firebase-config.js', 'i18n.js'].includes(f));
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&times;': '×' };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39|nbsp|times);/g, (m) => ENT[m]);
const SLOT = '\u0000'; // stands in for a ${…} while the template is split
const letters = (s) => s.replace(/\{\d+\}|\u0000/g, '').match(/\p{L}{2,}/u);
const out = new Map(); // key → { files:Set, ctx }

function renumber(seg) { let i = 0; return seg.replace(/\u0000/g, () => `{${i++}}`); }
function add(seg, file, ctx) {
  let s = decode(seg).replace(/\s+/g, ' ').trim();
  if (!s || !letters(s)) return;
  s = renumber(s);
  if (/^\{\d+\}$/.test(s)) return;
  const e = out.get(s) || { files: new Set(), ctx: ctx.slice(0, 300) };
  e.files.add(file); out.set(s, e);
}
// Text between tags + translatable attribute values.
function html(str, file) {
  const ctx = str.replace(/\u0000/g, '…').replace(/\s+/g, ' ');
  const tags = /<[^>]*>/g; let last = 0, m;
  while ((m = tags.exec(str))) {
    add(str.slice(last, m.index), file, ctx);
    for (const a of m[0].matchAll(/\b(placeholder|title|aria-label|alt)="([^"]*)"/g)) add(a[2], file, ctx);
    last = m.index + m[0].length;
  }
  add(str.slice(last), file, ctx);
}
const looksHTML = (s) => /<\/?[a-z][^>]*>/i.test(s);
function plain(s) { // a bare string literal: keep only things that read like UI text
  if (/^[#.\[]|=>|^https?:|^data:|\.(png|jpe?g|svg|js|css|pdf|json)$|^[a-z]+(-[a-z0-9]+)+$|^[a-z][a-zA-Z0-9]*$|[{}\[\];]|\S=|=\S|^--|^\d/.test(s)) return false;
  return /\s/.test(s.trim()) || /^[A-Z][a-z]/.test(s) || /[’…—–]/.test(s);
}

for (const f of FILES) {
  const src = readFileSync(`${ROOT}js/${f}`, 'utf8');
  const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  walk.ancestor(ast, {
    Literal(node, _st, anc) {
      if (typeof node.value !== 'string' || skip(anc)) return;
      if (looksHTML(node.value)) html(node.value, f);
      else if (plain(node.value)) add(node.value, f, node.value);
    },
    TemplateLiteral(node, _st, anc) {
      if (skip(anc)) return;
      const str = node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(SLOT);
      if (looksHTML(str)) html(str, f);
      else if (plain(str.replace(/\u0000/g, 'X')) || (node.expressions.length && letters(str))) add(str, f, str.replace(/\u0000/g, '…'));
    },
  });
}
// console messages, imports and keys used only by code are not UI text
function skip(anc) {
  for (const a of anc) {
    if (a.type === 'ImportDeclaration' || a.type === 'ExportNamedDeclaration' && a.source) return true;
    if (a.type === 'CallExpression' && a.callee.type === 'MemberExpression') {
      const o = a.callee.object, p = a.callee.property;
      if (o.type === 'Identifier' && o.name === 'console') return true;
      if (p.type === 'Identifier' && ['querySelector', 'querySelectorAll', 'closest', 'matches', 'getItem', 'setItem', 'removeItem', 'addEventListener', 'removeEventListener', 'getElementById', 'setAttribute', 'getAttribute', 'toggle', 'add', 'remove', 'createElement', 'createElementNS', 'collection', 'doc', 'where', 'orderBy', 'logEvent', 'dispatchEvent'].includes(p.name)
        && a.arguments[0] && anc.includes(a.arguments[0]) && !['add'].includes(p.name)) return true;
    }
  }
  return false;
}
// The static page shell.
const index = readFileSync(`${ROOT}index.html`, 'utf8');
html(index.slice(index.indexOf('<body')).replace(/<script[\s\S]*?<\/script>/g, ''), 'index.html');
add('GlowBoard · Live FLL Scoring', 'index.html', 'page title');
// Single words that code puts inside longer sentences (e.g. "rank none, best score 42").
for (const w of ['best', 'average', 'avg', 'none', 'coach']) add(w, 'views.js', 'one word filled into a sentence, e.g. "{0}, rank {1}, {2} score {3}. Open details." with {2} = best/average and {1}/{3} = none');

const sorted = [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]));
writeFileSync(`${ROOT}js/i18n/strings.json`, JSON.stringify(Object.fromEntries(sorted.map(([k, v]) => [k, { files: [...v.files].sort(), ctx: v.ctx }])), null, 1));
console.log(`${sorted.length} strings`);
