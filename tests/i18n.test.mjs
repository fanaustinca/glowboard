// Language engine + translation files: node tests/i18n.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { t, useDict, LANGS } from '../js/i18n.js';

let n = 0; const ok = (m) => { n++; console.log('  ok ', m); };
const dict = (code) => JSON.parse(readFileSync(new URL(`../js/i18n/${code}.json`, import.meta.url), 'utf8'));

// every file complete, slots/emoji intact, right script (exits 1 on any problem)
execFileSync('node', [new URL('../scripts/i18n-check.mjs', import.meta.url).pathname], { stdio: 'inherit' });
assert.deepEqual(LANGS.map((l) => l.code).slice(1).sort(), ['ar', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'tr', 'zh']); ok('all nine translation files pass the checker');

useDict('es', dict('es'));
assert.equal(t('Run planner'), dict('es')['Run planner']); ok('exact strings translate');
assert.equal(t('  Run planner \n'), `  ${dict('es')['Run planner']} \n`); ok('surrounding whitespace is kept');
assert.match(t('3 votes so far.'), /^3 votos?/); assert.match(t('1 vote so far.'), /^1 voto\b/); ok('English plural endings: singular (empty slot) and plural both translate');
assert.equal(t('Coach Riley’s robot notes'), 'Coach Riley’s robot notes'); ok('text that is not in the dictionary stays as it is');
assert.equal(t('M01 Drone Survey'), `M01 ${dict('es')['Drone Survey']}`); ok('a mission code in front of a name: the name translates');
const line = t('BIOGLOW 2026-27 · 2026-11-14 · best of 3 official matches');
assert.ok(line.startsWith('BIOGLOW 2026-27 · 2026-11-14 · ') && !/best|official/.test(line), line); ok('lines joined with "·" translate piece by piece');
const k = '— everyone on the team sees them and gets one vote. {0}';
assert.equal(t('— everyone on the team sees them and gets one vote.'), dict('es')[k].replace('{0}', '').trim()); ok('a slot at the end may be missing on the page');

useDict('zh', dict('zh'));
assert.ok(!/s/.test(t('3 votes so far.')), t('3 votes so far.')); ok('Chinese: the English plural "s" is dropped, not glued on');
assert.ok(!/[A-Za-z]{3}/.test(t('Ranked by best official match.'))); ok('Chinese: whole sentences come out in Chinese');

useDict('en', {});
assert.equal(t('Run planner'), 'Run planner'); ok('English: nothing changes');
console.log(`${n} i18n checks passed`);
