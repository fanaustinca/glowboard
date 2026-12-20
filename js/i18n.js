// Languages. The app is written in English; for any other language this translates what is on screen as it appears:
// every text node and the placeholder / title / aria-label / alt attributes, plus the browser's confirm/alert/prompt
// messages and the page title. Translations live in js/i18n/<code>.json as { "English": "translation" }. Keys may hold
// numbered slots ({0}, {1}, …) for the parts that change (numbers, names): those parts are kept, or translated too
// when they are UI text themselves. Things people typed (team names, notes) are never in the dictionary, so they stay as
// they are. scripts/i18n-extract.mjs lists the English strings (js/i18n/strings.json); scripts/i18n-check.mjs checks
// every translation file against it.
export const LANGS = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'zh', name: '中文（简体）' },
  { code: 'pt', name: 'Português' },
  { code: 'de', name: 'Deutsch' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'ar', name: 'العربية', rtl: true },
];
const KEY = 'gb-lang';
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'NOSCRIPT']);
let cur = 'en', exact = new Map(), patterns = [], cache = new Map();
const setText = new WeakMap(), setAttr = new WeakMap();

export function savedLang() {
  let l = null; try { l = localStorage.getItem(KEY); } catch { /* ignore */ }
  if (LANGS.some((x) => x.code === l)) return l;
  for (const n of navigator.languages || [navigator.language || 'en']) { const c = String(n).toLowerCase().split('-')[0]; if (LANGS.some((x) => x.code === c)) return c; }
  return 'en';
}
export const lang = () => cur;
// Tests: switch language with a given dictionary, without the page.
export function useDict(code, dict) { cur = code; loadDict(dict); }
export function setLang(code) { try { localStorage.setItem(KEY, code); } catch { /* ignore */ } location.reload(); }

// Languages where an English plural "s" can't just be added to a word: it is dropped.
const NO_S_PLURAL = new Set(['zh', 'ja', 'ko', 'tr', 'ar']);
const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
loadDict.extra = [];
export function loadDict(dict) {
  exact = new Map(); patterns = []; cache = new Map();
  for (const [k, v] of Object.entries(dict)) {
    if (!v || typeof v !== 'string') continue;
    if (!/\{\d+\}/.test(k)) { exact.set(k, v); continue; }
    const parts = k.split(/(\{\d+\})/);
    const lits = parts.filter((p) => !/^\{\d+\}$/.test(p));
    const anchor = lits.slice().sort((a, b) => b.length - a.length)[0];
    if (!/\p{L}{2,}/u.test(lits.join(''))) continue; // all slots, no words: would match anything
    const order = parts.filter((p) => /^\{\d+\}$/.test(p)).map((p) => +p.slice(1, -1));
    // A slot glued to the end of a word ("team{1}") is an English plural ending: it may be empty ("1 team").
    const glued = new Set(parts.map((p, i) => (/^\{\d+\}$/.test(p) && /\p{L}$/u.test(parts[i - 1] || '') ? +p.slice(1, -1) : -1)));
    const re = new RegExp(`^${parts.map((p, i) => (/^\{\d+\}$/.test(p) ? (/\p{L}$/u.test(parts[i - 1] || '') ? '([\\s\\S]*?)' : '([\\s\\S]+?)') : esc(p))).join('')}$`);
    patterns.push({ re, order, glued, to: v, anchor, weight: lits.join('').length, dots: k.includes(' · ') });
    // "… gets one vote. {0}": a slot at the very start or end may be missing on the page (an empty element).
    const edge = /^(\{\d+\}) (?=\S)|(?<=\S) (\{\d+\})$/.exec(k);
    if (edge && k.match(/\{\d+\}/g).length === 1) loadDict.extra.push([k.replace(edge[0], edge[1] ? '' : ''), v.replace(edge[1] || edge[2], '').trim()]);
  }
  for (const [k, v] of loadDict.extra.splice(0)) if (!exact.has(k)) exact.set(k, v);
  patterns.sort((a, b) => b.weight - a.weight); // the most specific template wins
}
// Translate one string (whitespace around it is kept).
export function t(str, depth = 0) {
  if (cur === 'en' || str == null) return str;
  const s = String(str);
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  const core = m[2];
  if (!core || !/\p{L}/u.test(core)) return s;
  const norm = core.replace(/\s+/g, ' ');
  let hit = cache.get(norm);
  if (hit === undefined) {
    hit = exact.get(norm) ?? null;
    if (hit == null && depth < 3) {
      for (const p of patterns) {
        if (p.anchor && !norm.includes(p.anchor)) continue;
        const mm = p.re.exec(norm); if (!mm) continue;
        if (mm.slice(1).some((v) => v.includes(' · ')) && !p.dots) continue; // a slot never spans a "·" separator
        const vals = {}; p.order.forEach((slot, i) => { const v = mm[i + 1]; vals[slot] = p.glued.has(slot) && /^e?s$/.test(v) && NO_S_PLURAL.has(cur) ? '' : t(v, depth + 1); });
        hit = p.to.replace(/\{(\d+)\}/g, (_, n) => vals[n] ?? '');
        break;
      }
      // Lines built from separate pieces: "BIOGLOW 2026-27 · Nov 14 · best of 3 official matches", "M01 Drone Survey".
      if (hit == null && norm.includes(' · ')) {
        const parts = norm.split(' · '); const tr = parts.map((x) => t(x, depth + 1));
        if (tr.some((x, i) => x !== parts[i])) hit = tr.join(' · ');
      }
      const code = hit == null && /^((?:M|R|#)\d+:?) (.+)$/.exec(norm);
      if (code) { const rest = t(code[2], depth + 1); if (rest !== code[2]) hit = `${code[1]} ${rest}`; }
    }
    if (depth === 0) cache.set(norm, hit);
  }
  return hit == null ? s : m[1] + hit + m[3];
}

function doText(n) {
  if (setText.get(n) === n.data) return;
  const p = n.parentElement; if (!p || SKIP.has(p.tagName) || p.closest('[translate="no"], [contenteditable="true"]')) return;
  const v = t(n.data);
  if (v !== n.data) { n.data = v; setText.set(n, v); }
}
function doAttrs(el) {
  if (el.closest?.('[translate="no"]')) return;
  for (const a of ATTRS) {
    const v = el.getAttribute?.(a); if (!v) continue;
    const done = setAttr.get(el); if (done?.[a] === v) continue;
    const tv = t(v);
    if (tv !== v) { el.setAttribute(a, tv); setAttr.set(el, { ...done, [a]: tv }); }
  }
}
function walkTree(root) {
  if (root.nodeType === 3) return doText(root);
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) { if (SKIP.has(root.tagName)) return; doAttrs(root); }
  const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
}

export async function initI18n() {
  cur = savedLang();
  const info = LANGS.find((x) => x.code === cur);
  document.documentElement.lang = cur === 'zh' ? 'zh-Hans' : cur;
  document.documentElement.dir = info?.rtl ? 'rtl' : 'ltr';
  if (cur === 'en') return;
  try {
    const r = await fetch(`js/i18n/${cur}.json`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    loadDict(await r.json());
  } catch { cur = 'en'; document.documentElement.lang = 'en'; document.documentElement.dir = 'ltr'; return; }
  for (const f of ['alert', 'confirm', 'prompt']) { const orig = window[f].bind(window); window[f] = (msg, ...rest) => orig(t(msg), ...rest); }
  walkTree(document.documentElement);
  new MutationObserver((muts) => {
    for (const mu of muts) {
      if (mu.type === 'characterData') doText(mu.target);
      else if (mu.type === 'attributes') doAttrs(mu.target);
      else mu.addedNodes.forEach(walkTree);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
