// Checks the translation files against js/i18n/strings.json:
//   node scripts/i18n-check.mjs [es fr …]
// For every language: missing strings, extra keys, broken {0}-style slots, lost emoji, text not in the right script
// (Chinese, Japanese, Korean, Arabic) and translations left identical to the English. Exits 1 if anything is wrong.
import { readFileSync, existsSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname;
export const CODES = ['es', 'fr', 'zh', 'pt', 'de', 'ja', 'ko', 'tr', 'ar'];
const SCRIPT = { zh: /\p{Script=Han}/u, ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u, ko: /\p{Script=Hangul}/u, ar: /\p{Script=Arabic}/u };
// Words that stay as they are in every language (names, brands, codes).
const KEEP = /GlowBoard|FIRST|LEGO|BIOGLOW|SPIKE|Google|Gmail|Firebase|Firestore|CSV|Founders|Future|Dual Lock|LiDAR|fanaustinca@gmail\.com|\bM\d+\b|#\d+/g;
// Keys that are code, not words (file names, URLs, CSS classes, media queries): they stay as they are.
const CODE = (k) => /[\/=_]|\.(js|csv|pdf|jpg|png|svg)\b|^\(|^[a-z]+(-[a-z0-9{}]+)*( [a-z{}0-9]+)*$|^(Glow|Board|FIRST LEGO League)$/.test(k);
const slots = (s) => (s.match(/\{\d+\}/g) || []).sort().join();
const emoji = (s) => (s.match(/\p{Extended_Pictographic}/gu) || []).sort().join();

const strings = JSON.parse(readFileSync(`${ROOT}js/i18n/strings.json`, 'utf8'));
const keys = Object.keys(strings);
let bad = 0;
for (const code of process.argv.slice(2).length ? process.argv.slice(2) : CODES) {
  const path = `${ROOT}js/i18n/${code}.json`;
  if (!existsSync(path)) { console.log(`${code}: no file`); bad++; continue; }
  const d = JSON.parse(readFileSync(path, 'utf8'));
  const issues = [];
  const missing = keys.filter((k) => typeof d[k] !== 'string' || !d[k].trim());
  const extra = Object.keys(d).filter((k) => !(k in strings));
  for (const k of keys) {
    const v = d[k]; if (typeof v !== 'string' || !v.trim() || CODE(k)) continue;
    if (slots(k) !== slots(v)) issues.push(`slots ${slots(k) || '-'} ≠ ${slots(v) || '-'}: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
    if (emoji(k) !== emoji(v)) issues.push(`emoji: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
    const words = k.replace(/\{\d+\}/g, '').replace(KEEP, '');
    if (SCRIPT[code] && /\p{L}{3,}/u.test(words) && !SCRIPT[code].test(v)) issues.push(`not in ${code} script: ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
    if (!SCRIPT[code] && v === k && /\p{L}{4,}\s+\p{L}{3,}/u.test(words)) issues.push(`left in English: ${JSON.stringify(k)}`);
  }
  const ok = !missing.length && !extra.length && !issues.length;
  if (!ok) bad++;
  console.log(`${code}: ${keys.length - missing.length}/${keys.length} translated${missing.length ? `, ${missing.length} missing (e.g. ${missing.slice(0, 3).map((x) => JSON.stringify(x)).join(', ')})` : ''}${extra.length ? `, ${extra.length} extra keys` : ''}${issues.length ? `, ${issues.length} problems` : ''}`);
  for (const i of issues.slice(0, 25)) console.log('   ', i);
}
process.exit(bad ? 1 : 0);
