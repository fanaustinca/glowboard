// Run planner: group missions into runs, draw each run's path on the mat, and see the points you expect.
// A team has several plans (brainstorming) and every team member gets one vote for the plan they like best.
// Signed in as a team → plans live in Firestore (plans/, planVotes/) and the whole team sees them.
// Not on a team → everything works, but plans are kept on this device only.
import { MISSIONS, MISSION_BY_ID } from './missions.js';
import { normalizeMission, scoreMission, missionDomain, scoreAll, maxScores } from './scoring.js';
import { fieldHTML } from './scorer.js';
import { PLAN_LIMITS, voteId } from './store.js';
import { esc, toast } from './ui.js';

const LOCAL_KEY = 'gb-plans-local', SEL_KEY = 'gb-plan-sel';
const W = 1000, H = 476; // the map's SVG coordinate space (same aspect as assets/field/bioglow-mat.jpg)
const COLORS = ['#e03131', '#1c7ed6', '#f08c00', '#7048e8', '#0ca678', '#d6336c', '#343a40', '#66a80f', '#1098ad', '#ae3ec9', '#f59f00', '#5c7cfa'];
// Where each mission model sits on the mat (from the official Field Setup Guide). M10 has two habitats.
const SPOTS = {
  m01: [[455, 424]], m02: [[360, 246]], m03: [[151, 195]], m04: [[174, 74]], m05: [[269, 49]], m06: [[699, 49]], m07: [[747, 49]],
  m08: [[324, 49]], m09: [[369, 49]], m10: [[417, 63], [536, 161]], m11: [[656, 224]], m12: [[856, 164]],
};
// Missions 13–15 are interchangeable models: each goes in one of three docks.
const DOCKS = { mine: [846, 61], farm: [499, 212], city: [611, 416] };
const DOCK_MISSIONS = ['m13', 'm14', 'm15'];
const DOCK_LABEL = { mine: 'Mine dock', city: 'City dock', farm: 'Farm dock' };
const HIDE_FIELDS = new Set(['m04.katLeft', 'm04.katOutEnd', 'm15.dock']); // failure flags and the dock (set on the map instead)

const mnum = (m) => `M${String(m.num).padStart(2, '0')}`;
const uid8 = () => Math.random().toString(36).slice(2, 10);
const missionPoints = (id, state) => { const m = MISSION_BY_ID[id]; return scoreMission(m, normalizeMission(m, state)).points; };
// "Everything done" for a mission: the best-scoring legal state (no equipment touching).
const fullCache = {};
function fullState(id) {
  if (fullCache[id]) return { ...fullCache[id] };
  const m = MISSION_BY_ID[id]; let best = null, bp = -1;
  for (const d of missionDomain(m)) { if (d.eq) continue; const p = scoreMission(m, normalizeMission(m, d)).points; if (p > bp) { bp = p; best = d; } }
  fullCache[id] = normalizeMission(m, best);
  return { ...fullCache[id] };
}
// Parts of one mission can be spread over several runs: checks add up (OR), counts add up (capped), choices keep the best.
function mergeStates(id, states) {
  const m = MISSION_BY_ID[id]; const out = normalizeMission(m, {});
  for (const s0 of states) {
    const s = normalizeMission(m, s0);
    for (const f of m.fields) {
      if (f.type === 'check') out[f.key] = out[f.key] || s[f.key];
      else if (f.type === 'count') out[f.key] = Math.min(f.max, out[f.key] + s[f.key]);
      else { const pts = (v) => f.options.find((o) => o.v === v)?.pts ?? 0; if (pts(s[f.key]) > pts(out[f.key])) out[f.key] = s[f.key]; }
    }
  }
  return normalizeMission(m, out);
}
export function planTotals(plan) {
  const byMission = {};
  for (const r of plan.runs) for (const x of r.missions) (byMission[x.id] ||= []).push(x.state);
  const m = {};
  for (const [id, states] of Object.entries(byMission)) m[id] = mergeStates(id, states);
  if (m.m15) m.m15.dock = plan.docks?.m15 || 'farm';
  const res = scoreAll({ equip: plan.extras?.equip !== false, tokens: plan.extras?.tokens ?? 6, gp: 3, m });
  const runs = plan.runs.map((r) => r.missions.reduce((a, x) => a + missionPoints(x.id, x.id === 'm15' ? { ...x.state, dock: plan.docks?.m15 || 'farm' } : x.state), 0));
  return { total: res.total, equipment: res.equipment, tokens: res.tokens, missions: res.total - res.equipment - res.tokens, runs };
}
const blankPlan = (name) => ({ name, runs: [{ id: uid8(), name: 'Run 1', color: COLORS[0], missions: [], strokes: [] }], docks: { m13: 'mine', m14: 'city', m15: 'farm' }, extras: { equip: true, tokens: 6 } });
const readLocal = () => { try { return JSON.parse(localStorage.getItem(LOCAL_KEY)) || []; } catch { return []; } };
const writeLocal = (plans) => { try { localStorage.setItem(LOCAL_KEY, JSON.stringify(plans)); } catch { /* full / private mode */ } };
const ptsToD = (s) => { const p = String(s || '').trim().split(/\s+/).filter(Boolean); return p.length ? `M${p.join(' L')}` : ''; };

export function plannerView(root, ctx) {
  let u = ctx.user();
  const teamMode = () => Boolean(u?.teamId);
  let plans = [], votes = [], selId = null, runSel = 0, drawing = false, open = null, unsubs = [];
  const pending = new Map(); // planId → timer for a save that hasn't happened yet (remote updates wait for it)
  try { selId = localStorage.getItem(SEL_KEY); } catch { /* ignore */ }
  const team = () => ctx.teams().find((t) => t.id === u?.teamId);
  const plan = () => plans.find((p) => p.id === selId) || null;
  const $ = (s) => root.querySelector(s);

  function subscribe() {
    unsubs.forEach((f) => f()); unsubs = [];
    if (!teamMode()) { plans = readLocal(); paint(); return; }
    unsubs.push(ctx.store.subscribe('plans', (rows) => {
      const mine = rows.filter((r) => r.teamId === u.teamId);
      plans = mine.map((r) => (pending.has(r.id) ? plans.find((p) => p.id === r.id) || r : r)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      paint();
    }));
    unsubs.push(ctx.store.subscribe('planVotes', (rows) => { votes = rows.filter((r) => r.teamId === u.teamId); paint(); }));
  }
  async function saveNow(p) {
    if (!teamMode()) { writeLocal(plans); return; }
    const { id, ...doc } = p;
    try { await ctx.store.put('plans', id, { ...doc, updatedAt: Date.now(), updatedBy: u.uid }); } catch (x) { toast(x.message, 'err'); }
  }
  function save(p = plan(), now = false) {
    if (!p) return;
    clearTimeout(pending.get(p.id));
    if (now || !teamMode()) { pending.delete(p.id); saveNow(p); return; }
    pending.set(p.id, setTimeout(() => { pending.delete(p.id); saveNow(p); }, 700));
  }
  async function newPlan(base = null) {
    const n = plans.length + 1;
    const p = base ? JSON.parse(JSON.stringify({ name: `${base.name} (copy)`.slice(0, PLAN_LIMITS.name), runs: base.runs, docks: base.docks, extras: base.extras })) : blankPlan(`Plan ${String.fromCharCode(64 + Math.min(n, 26))}`);
    const now = Date.now();
    const doc = teamMode()
      ? { ...p, teamId: u.teamId, number: team()?.number ?? 0, createdBy: u.uid, byName: u.name || '', createdAt: now, updatedAt: now, updatedBy: u.uid, chosen: false }
      : { ...p, teamId: 'local', createdAt: now, updatedAt: now };
    const id = teamMode() ? ctx.store.newId('pl') : `local-${uid8()}`;
    plans.push({ ...doc, id }); selId = id; runSel = 0; remember();
    if (teamMode()) { try { await ctx.store.put('plans', id, doc); } catch (x) { toast(x.message, 'err'); plans = plans.filter((q) => q.id !== id); } } else writeLocal(plans);
    paint();
  }
  const remember = () => { try { localStorage.setItem(SEL_KEY, selId || ''); } catch { /* ignore */ } };

  // ---------- painting ----------
  function paint() {
    if (!plans.some((p) => p.id === selId)) { selId = plans[0]?.id || null; remember(); }
    const p = plan();
    if (p && runSel >= p.runs.length) runSel = Math.max(0, p.runs.length - 1);
    $('#pl-ctx').innerHTML = contextHTML();
    $('#pl-plans').innerHTML = plans.map((x) => {
      const n = tally(x.id);
      return `<button type="button" role="radio" aria-checked="${x.id === selId}" data-plan="${esc(x.id)}">${x.chosen ? '<span class="chosen" title="Chosen plan">★</span> ' : ''}${esc(x.name)}
        <small>${planTotals(x).total} pts${teamMode() ? ` · 👍 ${n}` : ''}</small></button>`;
    }).join('') || '<p class="muted small">No plans yet.</p>';
    $('#pl-editor').hidden = !p;
    $('#pl-empty').hidden = Boolean(p);
    if (!p) return;
    $('#pl-name').value === p.name || document.activeElement === $('#pl-name') || ($('#pl-name').value = p.name);
    paintMap(); paintRuns(); paintVote();
  }
  const tally = (planId) => votes.filter((v) => v.planId === planId && plans.some((p) => p.id === v.planId)).length;
  function contextHTML() {
    if (teamMode()) {
      const t = team(); const many = (u.teams || []).length > 1;
      return `<p class="pl-team">Plans for <b>Team #${esc(t?.number ?? u.teamId.slice(1))} ${esc(t?.name ?? '')}</b> — everyone on the team sees them and gets one vote.
        ${many ? `<label class="field inline-sel"><span class="sr">Team</span><select id="pl-teamsel">${u.teams.map((x) => { const tt = ctx.teams().find((y) => y.id === x.teamId); return `<option value="${esc(x.teamId)}" ${x.teamId === u.teamId ? 'selected' : ''}>#${esc(tt?.number ?? x.teamId.slice(1))} ${esc(tt?.name ?? '')}</option>`; }).join('')}</select></label>` : ''}</p>
        ${readLocal().length ? `<p class="muted small">You have ${readLocal().length} plan(s) saved on this device. <button type="button" class="btn small" id="pl-import">Copy them to this team</button></p>` : ''}`;
    }
    return `<div class="notice"><b>Plans are saved on this device only.</b> ${u ? 'Join a team to share plans with your teammates and vote.' : 'Sign in as your team to share plans with your teammates and vote.'}
      ${u ? '<a class="btn small" href="#/team">Teams</a>' : '<a class="btn primary small" href="#/login" id="pl-signin">Sign in</a>'}</div>`;
  }
  function paintMap() {
    const p = plan();
    const sel = p.runs[runSel];
    const used = {}; p.runs.forEach((r, ri) => r.missions.forEach((x) => { (used[x.id] ||= []).push(ri); }));
    const spots = { ...SPOTS }; for (const id of DOCK_MISSIONS) spots[id] = [DOCKS[p.docks?.[id] || { m13: 'mine', m14: 'city', m15: 'farm' }[id]]];
    const showAll = !$('#pl-only')?.checked;
    const arrows = COLORS.map((c, i) => `<marker id="pl-ar${i}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`).join('');
    const strokes = p.runs.map((r, ri) => (showAll || ri === runSel ? r.strokes.map((s) => `<path class="pl-stroke ${ri === runSel ? 'sel' : ''}" d="${ptsToD(s)}" stroke="${esc(r.color)}" marker-end="url(#pl-ar${COLORS.indexOf(r.color) >= 0 ? COLORS.indexOf(r.color) : 0})"/>`).join('') : '')).join('');
    const marks = MISSIONS.map((m) => (spots[m.id] || []).map(([x, y]) => {
      const runs = used[m.id] || [], inSel = runs.includes(runSel);
      const dots = runs.slice(0, 4).map((ri, k) => `<circle cx="${x - 12 + k * 8}" cy="${y + 24}" r="4.5" fill="${esc(p.runs[ri].color)}" stroke="#fff" stroke-width="1.5"/>`).join('');
      return `<g class="pl-spot ${inSel ? 'in' : ''} ${runs.length ? 'used' : ''}" data-spot="${m.id}" role="button" tabindex="0" aria-pressed="${inSel}" aria-label="${mnum(m)} ${esc(m.name)}${inSel ? ' (in this run)' : ''}">
        <circle class="hit" cx="${x}" cy="${y}" r="22"/>${inSel ? `<circle class="ring" cx="${x}" cy="${y}" r="22" stroke="${esc(sel.color)}"/>` : ''}
        ${DOCK_MISSIONS.includes(m.id) ? `<text x="${x}" y="${y + 6}" class="docknum">${m.num}</text>` : ''}${dots}<title>${mnum(m)} ${esc(m.name)}</title></g>`;
    }).join('')).join('');
    $('#pl-svg').innerHTML = `<defs>${arrows}</defs>${strokes}${marks}`;
    $('#pl-board').classList.toggle('drawing', drawing);
    $('#pl-draw').setAttribute('aria-pressed', String(drawing));
    $('#pl-draw').textContent = drawing ? '✓ Done drawing' : '✏️ Draw path';
    $('#pl-undo').disabled = !sel?.strokes.length; $('#pl-clear').disabled = !sel?.strokes.length;
    $('#pl-hint').textContent = drawing ? `Drawing ${sel?.name || ''}: drag on the mat to draw the robot's path. Each line ends with an arrow.` : 'Tap a mission on the mat to add it to (or remove it from) the selected run.';
    $('#pl-docks').innerHTML = DOCK_MISSIONS.map((id) => `<div class="pl-dock"><span>${mnum(MISSION_BY_ID[id])} ${esc(MISSION_BY_ID[id].name)}</span>
      <div class="seg" role="radiogroup" aria-label="Dock for ${mnum(MISSION_BY_ID[id])}">${Object.keys(DOCKS).map((d) => `<button type="button" role="radio" aria-checked="${(p.docks?.[id]) === d}" data-dock="${id}" data-d="${d}">${DOCK_LABEL[d].replace(' dock', '')}</button>`).join('')}</div></div>`).join('');
  }
  function missionRow(r, ri, x, mi) {
    const m = MISSION_BY_ID[x.id];
    const pts = missionPoints(x.id, x.id === 'm15' ? { ...x.state, dock: plan().docks?.m15 } : x.state);
    const isOpen = open === `${ri}:${mi}`;
    const parts = isOpen ? `<div class="pl-parts" data-run="${ri}" data-mi="${mi}">${m.fields.filter((f) => !HIDE_FIELDS.has(`${m.id}.${f.key}`)).map((f) => fieldHTML(m, f)).join('')}
      <p class="muted small">Untick the parts this run won’t do. Parts done in other runs still count toward the plan total.</p></div>` : '';
    return `<li class="pl-m" draggable="true" data-run="${ri}" data-mi="${mi}">
      <div class="pl-mrow"><span class="grip" aria-hidden="true">⋮⋮</span><b>${mnum(m)}</b><span class="nm">${esc(m.name)}</span><span class="pts">${pts} pts</span>
        <span class="acts"><button type="button" class="btn ghost small" data-act="parts" aria-expanded="${isOpen}" title="Choose which parts of the mission this run does">${isOpen ? 'Done' : 'Parts'}</button>
        <button type="button" class="btn ghost small icon" data-act="mup" aria-label="Move ${mnum(m)} up" ${mi === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="btn ghost small icon" data-act="mdown" aria-label="Move ${mnum(m)} down" ${mi === r.missions.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="btn ghost small icon" data-act="mdel" aria-label="Remove ${mnum(m)} from this run">✕</button></span></div>${parts}</li>`;
  }
  function paintRuns() {
    const p = plan(), tot = planTotals(p);
    $('#pl-total').textContent = tot.total;
    $('#pl-max').textContent = maxScores().total;
    $('#pl-break').textContent = `Missions ${tot.missions} · equipment inspection ${tot.equipment} · precision tokens ${tot.tokens}`;
    $('#pl-equip').checked = p.extras?.equip !== false;
    $('#pl-tokens').value = String(p.extras?.tokens ?? 6);
    $('#pl-runs').innerHTML = p.runs.map((r, ri) => {
      const opts = MISSIONS.filter((m) => !r.missions.some((x) => x.id === m.id)).map((m) => `<option value="${m.id}">${mnum(m)} ${esc(m.name)}</option>`).join('');
      return `<li class="pl-run ${ri === runSel ? 'sel' : ''}" data-run="${ri}" style="--rc:${esc(r.color)}">
        <div class="pl-rhead" data-act="select"><span class="swatch" aria-hidden="true"></span>
          <label class="sr" for="pl-rn${ri}">Run name</label><input id="pl-rn${ri}" class="pl-rname" data-act="rname" value="${esc(r.name)}" maxlength="40">
          <span class="pts">${tot.runs[ri]} pts</span>
          <span class="acts"><button type="button" class="btn ghost small icon" data-act="rup" aria-label="Move ${esc(r.name)} earlier" ${ri === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn ghost small icon" data-act="rdown" aria-label="Move ${esc(r.name)} later" ${ri === p.runs.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn ghost small icon" data-act="rdel" aria-label="Delete ${esc(r.name)}">🗑</button></span></div>
        <ol class="pl-ms">${r.missions.map((x, mi) => missionRow(r, ri, x, mi)).join('') || `<li class="muted small pl-none">No missions yet — tap them on the mat or pick one below.</li>`}</ol>
        <div class="pl-add"><label class="sr" for="pl-add${ri}">Add a mission to ${esc(r.name)}</label><select id="pl-add${ri}" data-act="add"><option value="">+ Add a mission…</option>${opts}</select>
          <span class="muted small">${r.strokes.length ? `${r.strokes.length} path line${r.strokes.length > 1 ? 's' : ''} drawn` : 'No path drawn yet'}</span></div></li>`;
    }).join('');
    $('#pl-addrun').disabled = p.runs.length >= PLAN_LIMITS.runs;
    // keep the open mission's parts in sync with its state
    root.querySelectorAll('.pl-parts').forEach((box) => {
      const x = p.runs[+box.dataset.run]?.missions[+box.dataset.mi]; if (!x) return;
      const m = MISSION_BY_ID[x.id], ms = normalizeMission(m, x.state);
      for (const f of m.fields) {
        const el = box.querySelector(`[data-k="${f.key}"]`); if (!el) continue;
        const locked = f.requires ? !f.requires(ms) : false;
        el.classList.toggle('locked', locked); el.querySelectorAll('button').forEach((b) => { b.disabled = locked; });
        if (f.type === 'check') el.setAttribute('aria-checked', String(ms[f.key]));
        else if (f.type === 'count') {
          const cap = f.maxFn ? Math.min(f.max, f.maxFn(ms)) : f.max;
          el.querySelector('output').textContent = ms[f.key];
          el.querySelector('[data-act=dec]').disabled = locked || ms[f.key] <= 0;
          el.querySelector('[data-act=inc]').disabled = locked || ms[f.key] >= cap;
        } else el.querySelectorAll('[role=radio]').forEach((b) => b.setAttribute('aria-checked', String(f.options[+b.dataset.i].v === ms[f.key])));
      }
    });
  }
  function paintVote() {
    const p = plan(), box = $('#pl-vote');
    box.hidden = !teamMode();
    if (!teamMode()) return;
    const mine = votes.find((v) => v.id === voteId(u.teamId, u.uid) || (v.uid === u.uid && v.teamId === u.teamId));
    const coach = (u.teams || []).some((t) => t.teamId === u.teamId && t.role === 'coach') || u.role === 'admin';
    const ranking = plans.map((x) => ({ x, n: tally(x.id) })).sort((a, b) => b.n - a.n);
    const totalVotes = ranking.reduce((a, r) => a + r.n, 0);
    box.innerHTML = `<h3>Vote</h3><p class="muted small">Everyone on the team gets one vote. Voting again moves your vote.</p>
      <div class="row-actions"><button type="button" class="btn ${mine?.planId === p.id ? 'primary' : ''}" id="pl-voteb" aria-pressed="${mine?.planId === p.id}">${mine?.planId === p.id ? '✓ You voted for this plan' : `👍 Vote for “${esc(p.name)}”`}</button>
      ${coach ? `<button type="button" class="btn ${p.chosen ? 'primary' : ''}" id="pl-choose">${p.chosen ? '★ Chosen plan' : '★ Mark as chosen plan'}</button>` : ''}</div>
      <ul class="pl-tally">${ranking.map(({ x, n }) => `<li><span>${x.chosen ? '★ ' : ''}${esc(x.name)}</span><span class="bar"><i style="width:${totalVotes ? Math.round((n / totalVotes) * 100) : 0}%"></i></span><b>${n}</b></li>`).join('')}</ul>
      <p class="muted small">${totalVotes} vote${totalVotes === 1 ? '' : 's'} so far.</p>`;
  }

  // ---------- editing ----------
  function edit(fn, { now = false } = {}) { const p = plan(); if (!p) return; fn(p); save(p, now); paint(); }
  function toggleMission(id) {
    edit((p) => {
      const r = p.runs[runSel]; if (!r) return;
      const i = r.missions.findIndex((x) => x.id === id);
      if (i >= 0) { r.missions.splice(i, 1); open = null; } else if (r.missions.length < PLAN_LIMITS.missions) r.missions.push({ id, state: fullState(id) });
    });
  }
  function boardPoint(e) {
    const svg = $('#pl-svg'); const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM().inverse());
    return [Math.max(0, Math.min(W, Math.round(q.x))), Math.max(0, Math.min(H, Math.round(q.y)))];
  }
  let live = null; // the stroke being drawn: { pts:[[x,y]], el }
  function bindBoard() {
    const svg = $('#pl-svg');
    svg.addEventListener('pointerdown', (e) => {
      if (!drawing) return;
      const p = plan(), r = p?.runs[runSel]; if (!r) return;
      if (r.strokes.length >= PLAN_LIMITS.strokes) { toast(`A run can have up to ${PLAN_LIMITS.strokes} path lines.`, 'err'); return; }
      e.preventDefault(); svg.setPointerCapture(e.pointerId);
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      el.setAttribute('class', 'pl-stroke sel'); el.setAttribute('stroke', r.color);
      svg.append(el); live = { pts: [boardPoint(e)], el };
    });
    svg.addEventListener('pointermove', (e) => {
      if (!live) return;
      const [x, y] = boardPoint(e), [px, py] = live.pts[live.pts.length - 1];
      if (Math.hypot(x - px, y - py) < 5 || live.pts.length >= PLAN_LIMITS.points) return;
      live.pts.push([x, y]); live.el.setAttribute('d', ptsToD(live.pts.map((q) => q.join(',')).join(' ')));
    });
    const end = () => {
      if (!live) return;
      const s = live.pts.map((q) => q.join(',')).join(' '); live = null;
      if (s.split(' ').length < 2) { paintMap(); return; }
      edit((p) => { p.runs[runSel].strokes.push(s); });
    };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
    svg.addEventListener('click', (e) => { if (drawing) return; const g = e.target.closest('[data-spot]'); if (g) toggleMission(g.dataset.spot); });
    svg.addEventListener('keydown', (e) => { const g = e.target.closest?.('[data-spot]'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleMission(g.dataset.spot); } });
  }
  const move = (arr, i, d) => { const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; };

  function bind() {
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('button, [data-act=select]'); if (!b) return;
      if (b.dataset.plan) { selId = b.dataset.plan; runSel = 0; open = null; drawing = false; remember(); paint(); return; }
      if (b.id === 'pl-new') return newPlan();
      if (b.id === 'pl-dup' && plan()) return newPlan(plan());
      if (b.id === 'pl-del' && plan()) {
        if (!confirm(`Delete “${plan().name}”? This can’t be undone.`)) return;
        const id = plan().id;
        if (teamMode()) { try { await ctx.store.remove('plans', id); } catch (x) { toast(x.message, 'err'); return; } }
        plans = plans.filter((p) => p.id !== id); if (!teamMode()) writeLocal(plans);
        selId = null; paint(); return;
      }
      if (b.id === 'pl-import') {
        const local = readLocal(); let n = 0;
        for (const lp of local) { await newPlan(lp); n++; }
        writeLocal([]); toast(`Copied ${n} plan(s) to the team`, 'ok'); paint(); return;
      }
      if (b.id === 'pl-draw') { drawing = !drawing; paintMap(); return; }
      if (b.id === 'pl-undo') return edit((p) => { p.runs[runSel].strokes.pop(); });
      if (b.id === 'pl-clear') { if (confirm('Clear the whole path of this run?')) edit((p) => { p.runs[runSel].strokes = []; }); return; }
      if (b.id === 'pl-addrun') return edit((p) => { const used = p.runs.map((r) => r.color); p.runs.push({ id: uid8(), name: `Run ${p.runs.length + 1}`, color: COLORS.find((c) => !used.includes(c)) || COLORS[p.runs.length % COLORS.length], missions: [], strokes: [] }); runSel = p.runs.length - 1; });
      if (b.dataset.dock) return edit((p) => { // one model per dock: swap with whichever mission had that dock
        const id = b.dataset.dock, d = b.dataset.d, other = DOCK_MISSIONS.find((x) => x !== id && p.docks[x] === d);
        if (other) p.docks[other] = p.docks[id]; p.docks[id] = d;
      });
      if (b.id === 'pl-voteb') {
        const p = plan(), id = voteId(u.teamId, u.uid), mine = votes.find((v) => v.id === id);
        try {
          if (mine?.planId === p.id) await ctx.store.remove('planVotes', id);
          else await ctx.store.put('planVotes', id, { teamId: u.teamId, planId: p.id, uid: u.uid, name: u.name || '', at: Date.now() });
        } catch (x) { toast(x.message, 'err'); }
        return;
      }
      if (b.id === 'pl-choose') {
        const p = plan(), on = !p.chosen;
        try {
          for (const x of plans) {
            const want = x.id === p.id ? on : false;
            if (Boolean(x.chosen) !== want) { x.chosen = want; clearTimeout(pending.get(x.id)); pending.delete(x.id); await saveNow(x); }
          }
          toast(on ? `“${p.name}” is the chosen plan` : 'No chosen plan', 'ok');
        } catch (x) { toast(x.message, 'err'); }
        paint(); return;
      }
      const runEl = b.closest('[data-run]'); if (!runEl) return;
      const ri = +runEl.closest('.pl-run').dataset.run, act = b.dataset.act;
      if (act === 'select') { if (e.target.closest('input, button')) return; runSel = ri; paint(); return; }
      if (act === 'rup' || act === 'rdown') return edit((p) => { move(p.runs, ri, act === 'rup' ? -1 : 1); runSel = ri + (act === 'rup' ? -1 : 1); open = null; });
      if (act === 'rdel') { const p = plan(); if (p.runs.length === 1) { toast('A plan needs at least one run', 'err'); return; } if (p.runs[ri].missions.length + p.runs[ri].strokes.length && !confirm(`Delete ${p.runs[ri].name}?`)) return; return edit((q) => { q.runs.splice(ri, 1); runSel = Math.max(0, Math.min(runSel, q.runs.length - 1)); open = null; }); }
      const mi = +b.closest('.pl-m')?.dataset.mi;
      if (act === 'parts') { open = open === `${ri}:${mi}` ? null : `${ri}:${mi}`; runSel = ri; paint(); return; }
      if (act === 'mup' || act === 'mdown') return edit((p) => { move(p.runs[ri].missions, mi, act === 'mup' ? -1 : 1); open = null; });
      if (act === 'mdel') return edit((p) => { p.runs[ri].missions.splice(mi, 1); open = null; });
      const host = b.closest('.pl-parts [data-m][data-k]');
      if (host) {
        const { m: mid, k } = host.dataset; const f = MISSION_BY_ID[mid].fields.find((x) => x.key === k);
        const pi = +b.closest('.pl-parts').dataset.mi;
        edit((p) => {
          const x = p.runs[ri].missions[pi]; const s = { ...x.state };
          if (f.type === 'check') s[k] = !s[k];
          else if (f.type === 'count') s[k] = (s[k] || 0) + (b.dataset.act === 'inc' ? 1 : -1);
          else { const v = f.options[+b.dataset.i].v; s[k] = s[k] === v && f.options.some((o) => o.hidden) ? f.def : v; }
          x.state = normalizeMission(MISSION_BY_ID[mid], s);
        });
      }
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'pl-teamsel') { ctx.store.setActiveTeam(t.value); return; }
      if (t.id === 'pl-only') { paintMap(); return; }
      if (t.id === 'pl-equip') return edit((p) => { p.extras = { ...p.extras, equip: t.checked }; });
      if (t.id === 'pl-tokens') return edit((p) => { p.extras = { ...p.extras, tokens: +t.value }; });
      if (t.dataset.act === 'add' && t.value) { const ri = +t.closest('.pl-run').dataset.run; runSel = ri; const id = t.value; edit((p) => { if (p.runs[ri].missions.length < PLAN_LIMITS.missions) p.runs[ri].missions.push({ id, state: fullState(id) }); }); }
    });
    root.addEventListener('input', (e) => {
      const t = e.target;
      if (t.id === 'pl-name') { const p = plan(); if (!p) return; const v = t.value.slice(0, PLAN_LIMITS.name); if (!v.trim()) return; p.name = v; save(p); $('#pl-plans').querySelector(`[data-plan="${CSS.escape(p.id)}"]`)?.firstChild && null; return; }
      if (t.dataset.act === 'rname') { const p = plan(); const ri = +t.closest('.pl-run').dataset.run; p.runs[ri].name = t.value.slice(0, 40) || `Run ${ri + 1}`; save(p); }
    });
    root.addEventListener('focusout', (e) => { if (e.target.id === 'pl-name' || e.target.dataset?.act === 'rname') paint(); });
    // drag a mission row to reorder it, or drop it on another run to move it there
    let drag = null;
    root.addEventListener('dragstart', (e) => { const li = e.target.closest?.('.pl-m'); if (!li) return; drag = { ri: +li.dataset.run, mi: +li.dataset.mi }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'm'); li.classList.add('dragging'); });
    root.addEventListener('dragend', () => { drag = null; root.querySelectorAll('.dragging, .dropover').forEach((x) => x.classList.remove('dragging', 'dropover')); });
    root.addEventListener('dragover', (e) => { if (!drag) return; const tgt = e.target.closest?.('.pl-m, .pl-run'); if (!tgt) return; e.preventDefault(); root.querySelectorAll('.dropover').forEach((x) => x.classList.remove('dropover')); tgt.classList.add('dropover'); });
    root.addEventListener('drop', (e) => {
      if (!drag) return; e.preventDefault();
      const li = e.target.closest('.pl-m'), run = e.target.closest('.pl-run'); if (!run) return;
      const tr = +run.dataset.run, tm = li ? +li.dataset.mi : null, from = drag; drag = null;
      edit((p) => {
        const [x] = p.runs[from.ri].missions.splice(from.mi, 1);
        const list = p.runs[tr].missions;
        let at = tm == null ? list.length : tm; if (from.ri === tr && tm != null && from.mi < tm) at = tm; // dropping onto a later row puts it after
        list.splice(Math.min(at, list.length), 0, x); runSel = tr; open = null;
      });
    });
  }

  root.innerHTML = `<h1 class="page-title">Run planner</h1>
    <section class="card pl-top"><div id="pl-ctx"></div>
      <div class="cardhead"><h2>Plans</h2><div class="row-actions"><button type="button" class="btn primary small" id="pl-new">+ New plan</button></div></div>
      <div class="evchips pl-plans" id="pl-plans" role="radiogroup" aria-label="Plans"></div></section>
    <p class="empty card" id="pl-empty">Make your first plan: group missions into runs, draw each run’s path and see how many points you can expect.</p>
    <div id="pl-editor" class="pl-grid" hidden>
      <section class="card pl-mapcard">
        <div class="pl-planhead"><label class="field grow"><span>Plan name</span><input id="pl-name" maxlength="60" autocomplete="off"></label>
          <div class="row-actions"><button type="button" class="btn small" id="pl-dup">Duplicate</button><button type="button" class="btn ghost small" id="pl-del">Delete</button></div></div>
        <div class="pl-tools"><button type="button" class="btn" id="pl-draw" aria-pressed="false">✏️ Draw path</button><button type="button" class="btn ghost small" id="pl-undo">↶ Undo line</button><button type="button" class="btn ghost small" id="pl-clear">Clear path</button>
          <label class="check small pl-only"><input type="checkbox" id="pl-only"> Only the selected run</label></div>
        <div class="pl-board" id="pl-board"><img src="assets/field/bioglow-mat.jpg" alt="Top-down view of the BIOGLOW mat with the mission models marked" width="2000" height="952" draggable="false">
          <svg id="pl-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Field map"></svg></div>
        <p class="muted small" id="pl-hint" aria-live="polite"></p>
        <h3>Interchangeable models</h3><p class="muted small">Missions 13–15 can sit in any of the three docks. Pick where each one is.</p>
        <div id="pl-docks" class="pl-docks"></div>
        <p class="muted small credit">Field image: FIRST® LEGO® League Challenge BIOGLOW™ Field Setup Guide (Founders Edition). © FIRST.</p>
      </section>
      <section class="card pl-side">
        <div class="pl-total"><span class="muted small">Expected score</span><div><b id="pl-total">0</b><small> / <span id="pl-max"></span></small></div><p class="muted small" id="pl-break"></p>
          <div class="pl-extras"><label class="check"><input type="checkbox" id="pl-equip"> Pass equipment inspection</label>
            <label class="field"><span>Precision tokens left</span><select id="pl-tokens">${[6, 5, 4, 3, 2, 1, 0].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></label></div></div>
        <h3>Runs <small class="muted">in order</small></h3>
        <ol class="pl-runs" id="pl-runs"></ol>
        <button type="button" class="btn" id="pl-addrun">+ Add run</button>
        <div id="pl-vote" class="pl-vote" hidden></div>
      </section>
    </div>`;
  if (!u) ctx.afterLogin = '#/planner';
  bind(); bindBoard(); subscribe();
  return {
    update() {
      const nu = ctx.user();
      if ((nu?.uid ?? null) !== (u?.uid ?? null) || (nu?.teamId ?? null) !== (u?.teamId ?? null)) { u = nu; selId = null; subscribe(); return; }
      u = nu; if (!teamMode()) return; $('#pl-ctx').innerHTML = contextHTML();
    },
    destroy() { unsubs.forEach((f) => f()); for (const [id, t] of pending) { clearTimeout(t); const p = plans.find((x) => x.id === id); if (p) saveNow(p); } pending.clear(); },
  };
}
