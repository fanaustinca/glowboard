// Page views. Each view: (root, ctx) => { update?(), destroy?() }.
// ctx: { store, teams(), scores(), config(), user(), go(hash) }
import { standings, maxScores, editionOf, scoreAll, randomState } from './scoring.js';
import { MISSIONS, FUTURE_MISSIONS, MATCHES_PER_TEAM, SEASON, EDITIONS, EVENT_EDITION_CHOICES } from './missions.js';
import { mountScorer } from './scorer.js';
import { ROLE_LABEL, canScore, slim, scoreId, eventTeams, eventEditions, eventBoards, teamEdition, normEmail, EMAIL_RE, DEMO_ACCOUNTS, hostedEvents, isCoachOn, coachTeamIds, rosterId } from './store.js';
import { generateSchedule, groupSchedule, scheduleTable, tableLabel, scheduleIssues, restat, clampConfig, SCHEDULE_DEFAULTS, LIMITS } from './schedule.js';
import { computeStats, filterRuns } from './stats.js';
import { createTeam, addTeamPerson, genCode } from './teams.js';
import { downloadCSV, copyForSheets } from './sheets.js';
import { analyticsView } from './analytics.js';
import { openBigScreen } from './bigscreen.js';
import { esc, toast, timeAgo, modal, csvCell, download } from './ui.js';

const max = (ed) => maxScores(ed);
const editionsOf = (v) => (EVENT_EDITION_CHOICES.find((c) => c.v === v) || EVENT_EDITION_CHOICES[0]).editions;
// What an event's "Editions" choice stores: its edition list plus whether it is a test event.
const eventKind = (v) => ({ editions: editionsOf(v), test: Boolean(EVENT_EDITION_CHOICES.find((c) => c.v === v)?.test) });
const editionChoice = (ev) => { if (ev?.test) return 'test'; const k = eventEditions(ev).join(); return (EVENT_EDITION_CHOICES.find((c) => !c.test && c.editions.join() === k) || EVENT_EDITION_CHOICES[0]).v; };
const editionOptions = (eds, sel) => eds.map((x) => `<option value="${x}" ${x === sel ? 'selected' : ''}>${EDITIONS[x].long}</option>`).join('');
// The non-mission lines of a saved result: equipment + tokens (Founders) or interference penalties (Future).
const resultRows = (r) => (r?.edition === 'future'
  ? (r.penalties ? `<tr><td>Interference penalties (${r.penalties}${r.penalties >= 3 ? '+' : ''})</td><td class="num">${r.zeroed ? 'match = 0' : r.penaltyPoints}</td></tr>` : '')
  : `<tr><td>Equipment inspection</td><td class="num">${r?.equipment ?? 0}</td></tr><tr><td>Precision tokens</td><td class="num">${r?.tokens ?? 0}</td></tr>`);
// up to 3 team colors as little dots
export const teamDots = (t) => ((t?.colors || []).length ? `<span class="cdots" aria-hidden="true">${t.colors.map((c) => `<i style="background:${esc(c)}"></i>`).join('')}</span>` : '');
// Event picker: one button per event (radio group) instead of a dropdown.
const evChips = (events, selId) => events.slice().sort((a, b) => (b.live - a.live) || (b.createdAt || 0) - (a.createdAt || 0))
  .map((e) => `<button type="button" role="radio" aria-checked="${e.id === selId}" data-ev="${esc(e.id)}">${esc(e.name)}${e.live ? ' <small>live</small>' : ''}${e.test ? ' <small>test</small>' : ''}</button>`).join('');
// Who may see a team's mission-by-mission breakdown: the team itself, admins, hosts and referees — not the public.
const canSeeDetail = (u, teamId, scoreable = []) => Boolean(u) && (u.role === 'admin' || Boolean(u.host) || scoreable.length > 0 || (u.teams || []).some((x) => x.teamId === teamId));
// 1×1 PNG: test events sign their generated scores with this
const TEST_SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const EV_KEY = 'gb-event';
const MANAGE_KEY = 'gb-manage-event';
// The event shown on the public dashboard: the visitor's last pick, else the live one, else the newest.
function pickEvent(events) {
  let saved = null; try { saved = localStorage.getItem(EV_KEY); } catch { /* ignore */ }
  return events.find((e) => e.id === saved) || events.find((e) => e.live)
    || events.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
}

// ───────────────────────────── Public dashboard ─────────────────────────────
export function dashboardView(root, ctx) {
  root.innerHTML = `
    <section class="hero">
      <div><p class="eyebrow"><span class="live" aria-hidden="true"></span> Live standings</p>
        <h1 id="d-event">Event</h1><p class="muted" id="d-sub"></p></div>
      <dl class="stats" id="d-stats"></dl>
    </section>
    <div class="toolbar"><div class="evchips" id="d-ev" role="radiogroup" aria-label="Event"></div><label class="search"><span class="sr">Find a team</span><input id="d-q" type="search" placeholder="Find a team or number…" autocomplete="off"></label><button type="button" class="btn" id="d-big">⛶ Big screen</button></div>
    <div class="cols">
      <section class="card"><h2>Team standings</h2><p class="muted small" id="d-rankhint">Ranked by best official match.</p>
        <div id="d-rows"></div><p class="empty" id="d-empty" hidden>No teams yet.</p></section>
      <aside class="card"><h2>Latest scores</h2><ul class="feed" id="d-feed"></ul><p class="empty" id="d-feedempty" hidden>Scores will appear here as referees submit them.</p></aside>
    </div>`;
  const $ = (s) => root.querySelector(s);
  let q = '', big = null;
  const rankNote = (boards) => (boards.length > 1 ? `Founders: best of ${MATCHES_PER_TEAM} official matches · Future: average of ${MATCHES_PER_TEAM}`
    : boards[0]?.future ? `average of ${MATCHES_PER_TEAM} official matches` : `best of ${MATCHES_PER_TEAM} official matches`);
  const bigData = () => {
    const ev = pickEvent(ctx.events());
    const boards = eventBoards(ev, ctx.teams(), ctx.scores());
    return { title: ev?.name || 'FIRST LEGO League', sub: `${SEASON.name} ${SEASON.years} · ${rankNote(boards)}`, boards };
  };
  $('#d-big').addEventListener('click', () => { big?.close(); big = openBigScreen(bigData, () => { big = null; }); });
  $('#d-q').addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); render(); });
  $('#d-ev').addEventListener('click', (e) => { const b = e.target.closest('[data-ev]'); if (!b) return; try { localStorage.setItem(EV_KEY, b.dataset.ev); } catch { /* ignore */ } render(); });

  function render() {
    const events = ctx.events(), ev = pickEvent(events);
    const evSel = $('#d-ev');
    evSel.hidden = events.length < 2;
    evSel.innerHTML = evChips(events, ev?.id);
    const boards = eventBoards(ev, ctx.teams(), ctx.scores());
    const teams = boards.flatMap((b) => b.rows.map((r) => r.team)), scores = ctx.scores().filter((x) => x.eventId === ev?.id && teams.some((t) => t.id === x.teamId));
    $('#d-event').textContent = ev?.name || 'FIRST LEGO League';
    $('#d-sub').textContent = `${SEASON.name} ${SEASON.years}${ev?.date ? ` · ${ev.date}` : ''} · ${rankNote(boards)}`;
    $('#d-rankhint').textContent = boards.length > 1 ? 'Founders ranked by best match, Future by the average of matches.' : boards[0]?.future ? 'Ranked by the average of official matches.' : 'Ranked by best official match.';
    const top = Math.max(0, ...boards.flatMap((b) => b.rows.map((r) => r.best ?? 0)));
    $('#d-stats').innerHTML = [
      ['Teams', teams.length], ['Scores in', scores.length], ['High score', scores.length ? top : '—'], ['Max possible', Math.max(...boards.map((b) => max(b.ed).total))],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    let shownN = 0;
    $('#d-rows').innerHTML = boards.map((b) => {
      const shown = b.rows.filter((r) => !q || `${r.team.number} ${r.team.name}`.toLowerCase().includes(q));
      shownN += shown.length;
      const list = shown.map((r) => {
        const chips = Array.from({ length: MATCHES_PER_TEAM }, (_, i) => {
          const s = r.rounds[i + 1];
          return `<span class="rd ${!b.future && s && s.total === r.best ? 'best' : ''}" title="Match ${i + 1}"><i>M${i + 1}</i>${s ? s.total : '—'}</span>`;
        }).join('');
        const medal = r.rank && r.rank <= 3 ? ` medal-${r.rank}` : '';
        return `<li class="row${medal}" tabindex="0" role="button" data-team="${esc(r.team.id)}" aria-label="${esc(r.team.name)}, rank ${r.rank ?? 'none'}, ${b.future ? 'average' : 'best'} score ${r.value ?? 'none'}. Open details.">
        <span class="rk">${r.rank ?? '–'}</span>
        <span class="who"><b>${teamDots(r.team)}${esc(r.team.name)}</b><small>Team #${esc(r.team.number)}${r.tied ? ' · <span class="tie" title="Equal scores — decided by local officials">tied</span>' : ''}</small></span>
        <span class="rounds">${chips}</span>
        <span class="bestv"><b>${r.value ?? '—'}</b><small>${b.future ? 'avg' : 'best'}</small></span></li>`;
      }).join('');
      return `${boards.length > 1 ? `<h3 class="edhead">${esc(b.label)} <small>${b.future ? 'ranked by average' : 'ranked by best match'}</small></h3>` : ''}<ol class="standings" data-ed="${b.ed}">${list}</ol>`;
    }).join('');
    $('#d-empty').hidden = shownN > 0;
    $('#d-empty').textContent = teams.length ? 'No team matches your search.' : 'No teams yet.';
    const feed = scores.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 8);
    $('#d-feed').innerHTML = feed.map((s) => `<li><span class="fs">${s.total}</span><span><b>${esc(s.name)}</b><small>Match ${s.round}${s.table ? ` · table ${esc(s.table)}` : ''} · ${timeAgo(s.createdAt)}</small></span></li>`).join('');
    $('#d-feedempty').hidden = feed.length > 0;
    big?.render();
  }

  function open(id) {
    const t = ctx.teams().find((x) => x.id === id); if (!t) return;
    const ev = pickEvent(ctx.events());
    const rs = ctx.scores().filter((s) => s.teamId === id && s.eventId === ev?.id && editionOf(s) === teamEdition(t)).sort((a, b) => a.round - b.round);
    const detail = canSeeDetail(ctx.user(), id, ctx.scoringEvents());
    const body = rs.length ? (detail ? rs.map((s) => `
      <details class="round" ${rs.length === 1 ? 'open' : ''}><summary><b>Match ${s.round}</b><span>${s.total} pts</span></summary>
        <table class="rv-table"><tbody>
          ${resultRows(s.result)}
          ${s.result.missions.map((m) => `<tr class="${m.points ? 'has' : ''}"><td>M${String(m.num).padStart(2, '0')} ${esc(m.name)}</td><td class="num">${m.points}</td></tr>`).join('')}
        </tbody><tfoot><tr><th>Total</th><th class="num">${s.total}</th></tr></tfoot></table>
        <p class="muted small">Gracious Professionalism: ${s.gp} (Core Values) · scored ${timeAgo(s.createdAt)}</p></details>`).join('')
      : `<table class="rv-table"><tbody>${rs.map((s) => `<tr><td>Match ${s.round}</td><td class="num">${s.total} pts</td></tr>`).join('')}</tbody></table><p class="muted small">Mission-by-mission scores are only shown to the team and event staff.</p>`)
      : '<p class="empty">No official scores yet.</p>';
    modal(body, { title: `#${t.number} ${t.name}` });
  }
  root.addEventListener('click', (e) => { const r = e.target.closest('[data-team]'); if (r) open(r.dataset.team); });
  root.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-team]')) { e.preventDefault(); open(e.target.dataset.team); } });
  const tick = setInterval(render, 30000);
  render();
  return { update: render, destroy: () => { clearInterval(tick); big?.close(); } };
}

// ───────────────────────────── Scoring tool (calculator — saves nothing) ─────────────────────────────
export function toolView(root, ctx) {
  root.innerHTML = '<h1 class="page-title">Scoring tool</h1><div id="sc"></div>';
  const sc = mountScorer(root.querySelector('#sc'), { mode: 'tool', store: ctx.store, teams: ctx.teams, scores: ctx.scores, events: ctx.events, user: ctx.user });
  return { destroy: () => sc.destroy() };
}

// ───────────────────────────── Login ─────────────────────────────
export function loginView(root, ctx) {
  const demo = ctx.store.mode === 'demo';
  root.innerHTML = `
    <section class="card narrow">
      <h1>Sign in</h1>
      <p class="muted">GlowBoard is a closed system. <b>Coaches, referees, event hosts and admins</b> sign in with the Google account they were added with. Viewers don’t need an account — the standings are public.</p>
      ${demo ? '' : '<button id="lg-google" class="btn primary big" type="button">Sign in with Google</button>'}
      <div id="lg-err" class="error" role="alert" hidden></div>
      <div class="or"><span>team members</span></div>
      <form id="tl" novalidate><p class="muted small">No Google account? Use your team number and password.</p>
        <div class="tl-grid"><label class="field"><span>Team number</span><input id="tl-num" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" required></label>
        <label class="field"><span>Team password</span><input id="tl-pw" autocomplete="off" autocapitalize="none" spellcheck="false" required></label></div>
        <label class="field"><span>Your name <small>(optional — shown on your practice runs)</small></span><input id="tl-name" maxlength="40" autocomplete="name"></label>
        <button class="btn big" type="submit">Join with team password</button></form>
      ${demo ? `<div class="demo-hint"><b>Demo mode</b> — Firebase isn’t configured yet, so Google sign-in is simulated. Try a role:
        <p class="small">Team sign-in demo: team <code>4201</code>, password <code>424242</code>.</p>
        <div class="demo-roles">${DEMO_ACCOUNTS.map((a) => `<button class="btn" type="button" data-demo="${esc(a.email)}">${esc(ROLE_LABEL[a.role])}<small>${esc(a.email)}</small></button>`).join('')}</div></div>` : ''}
    </section>
    ${registerCardHTML()}`;
  bindRegister(root, ctx, () => ctx.go('#/team'));
  const $ = (s) => root.querySelector(s);
  const fail = (x) => { const er = $('#lg-err'); er.hidden = false; er.textContent = x.message; };
  if (ctx.store.notice) { fail({ message: ctx.store.notice }); ctx.store.notice = null; }
  $('#tl').addEventListener('submit', async (e) => {
    e.preventDefault(); $('#lg-err').hidden = true;
    const num = $('#tl-num').value.trim(), pw = $('#tl-pw').value.trim();
    if (!num || !pw) return fail({ message: 'Enter your team number and the team password.' });
    const btn = e.submitter; btn.disabled = true;
    try { await ctx.store.signInTeam(num, pw, $('#tl-name').value); ctx.go('#/team'); } catch (x) { fail(x); } finally { btn.disabled = false; }
  });
  $('#lg-google')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; $('#lg-err').hidden = true; btn.disabled = true;
    try { await ctx.store.signInGoogle(); ctx.go(ctx.afterLogin || '#/'); } catch (x) { fail(x); } finally { btn.disabled = false; }
  });
  root.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', async () => {
    $('#lg-err').hidden = true;
    try { await ctx.store.signInAs(b.dataset.demo); ctx.go(ctx.afterLogin || '#/'); } catch (x) { fail(x); }
  }));
  return {};
}

const gate = (root, msg, ctx) => { root.innerHTML = `<section class="card narrow"><h1>Sign in required</h1><p class="muted">${esc(msg)}</p><a class="btn primary" href="#/login">Sign in</a></section>`; ctx.afterLogin = location.hash; return {}; };

// ---- public "Register a team": anyone can add an unofficial team (practice tracking only) with number, name and coach Gmail ----
const registerCardHTML = (open) => `<section class="card narrow" id="rg-card"><h2>Register a team</h2>
  <p class="muted small">No account needed. Register your team to track practice runs and see your stats. A new registration is <b>unofficial</b> until an event host or admin adds your team to an event — then it becomes an official team.</p>
  <form id="rg-form" class="grid-user" novalidate>
    <label class="field"><span>Team number</span><input id="rg-num" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" required></label>
    <label class="field"><span>Team name</span><input id="rg-name" maxlength="60" autocomplete="off" required></label>
    <label class="field"><span>Coach’s Gmail</span><input id="rg-coach" type="email" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="email" required></label>
    <label class="field"><span>Edition</span><select id="rg-ed">${editionOptions(['founders', 'future'], 'founders')}</select></label>
    <button class="btn primary">Register team</button></form>
  <div id="rg-err" class="error" role="alert" hidden></div></section>`;
function bindRegister(root, ctx, onDone) {
  const form = root.querySelector('#rg-form'); if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const er = root.querySelector('#rg-err'); er.hidden = true;
    const btn = e.submitter; btn.disabled = true;
    try {
      const r = await ctx.store.registerTeam({ number: root.querySelector('#rg-num').value, name: root.querySelector('#rg-name').value, coachEmail: root.querySelector('#rg-coach').value, edition: root.querySelector('#rg-ed').value });
      const dlg = modal(`<p><b>#${esc(r.number)} ${esc(r.name)}</b> is registered. Save the team password — teammates join from the Sign in page with the team number and this password:</p>
        <div class="pwbox"><code>${esc(r.password)}</code><button class="btn small" id="rg-copy" type="button">Copy</button></div>
        <p class="muted small">Your team is <b>unofficial</b> until an event host or admin adds it to an event. Practice runs and stats work right away.</p>`, { title: 'Team registered' });
      dlg.querySelector('#rg-copy')?.addEventListener('click', async (ev) => { if (await copyText(r.password)) ev.currentTarget.textContent = 'Copied'; });
      form.reset(); onDone?.(r);
    } catch (x) { er.hidden = false; er.textContent = x.message; } finally { btn.disabled = false; }
  });
}

// ---- team password helpers (admin, host and coach all use these) ----
const copyText = async (t) => { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } };
async function openTeamPassword(ctx, teamId) {
  const team = ctx.teams().find((t) => t.id === teamId); const u = ctx.user();
  if (!team || !u) return;
  // Only admins and the team's coaches may read the password; the host who created the team can only replace it.
  const canSee = u.role === 'admin' || isCoachOn(u, teamId);
  let secret = null;
  if (canSee) { try { secret = await ctx.store.get('teamSecrets', teamId); } catch (x) { return toast(x.message, 'err'); } }
  const dlg = modal('<div id="pw-body"></div>', { title: `Team password · #${team.number} ${team.name}` });
  // A coach changing it marks it as "chosen by the coach" (stops the change-your-password reminder); admin/host resets don't.
  const write = async (patch, okMsg) => {
    const next = { password: secret?.password, enabled: secret ? secret.enabled !== false : true, ...patch };
    if (!canSee) { next.enabled = true; }
    try {
      await ctx.store.put('teamSecrets', teamId, { password: next.password, enabled: next.enabled, isDefault: patch.isDefault ?? !isCoachOn(u, teamId), updatedBy: u.email, updatedAt: Date.now() });
      if (canSee) secret = { ...next, isDefault: patch.isDefault ?? !isCoachOn(u, teamId) };
      paint(); toast(okMsg, 'ok');
    } catch (x) { toast(x.message, 'err'); }
  };
  const on = () => secret ? secret.enabled !== false : true;
  function paint() {
    dlg.querySelector('#pw-body').innerHTML = `
      <p class="muted small">Team members can join with this password.${canSee ? '' : ' Only the coach and admins can see it.'}</p>
      ${!canSee ? '' : secret ? `<div class="pwbox ${on() ? '' : 'off'}"><code id="pw-code" aria-label="Team password">${esc(secret.password)}</code><button class="btn small" id="pw-copy" type="button">Copy</button></div>
        <p class="pwstate" id="pw-state">Password sign-in is <b>${on() ? 'ON' : 'OFF'}</b>${on() ? '' : ' — nobody can join with the password, and people who did are removed'}.
          ${isCoachOn(u, teamId) || u.role === 'admin' ? `<button class="btn ghost small" id="pw-toggle" type="button">${on() ? 'Turn off' : 'Turn on'}</button>` : ''}</p>` : '<p class="empty">No team password yet.</p>'}
      <div class="row-actions"><button class="btn primary" id="pw-new" type="button">${canSee && !secret ? 'Create a 6-digit code' : 'New random 6-digit code'}</button></div>
      <form id="pw-form" class="inline" novalidate><label class="field grow"><span>Or choose your own <small>(6+ characters)</small></span><input id="pw-custom" autocomplete="off" maxlength="64"></label><button class="btn">Save</button></form>
      <div id="pw-err" class="error" role="alert" hidden></div>
      <p class="muted small">Changing the password signs out everyone who joined with the old one.</p>`;
  }
  dlg.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'pw-copy') toast((await copyText(secret.password)) ? 'Copied' : 'Select the code and copy it', 'ok');
    if (b.id === 'pw-new' && (!canSee || !secret || confirm('Generate a new code? Everyone using the old one will be signed out.'))) write({ password: genCode(), enabled: true }, 'Team password updated — anyone using the old one is removed from the team');
    if (b.id === 'pw-toggle') write({ enabled: !on() }, on() ? 'Password sign-in turned off' : 'Password sign-in turned on');
  });
  dlg.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = dlg.querySelector('#pw-custom').value.trim(); const er = dlg.querySelector('#pw-err'); er.hidden = true;
    if (v.length < 6) { er.hidden = false; er.textContent = 'The team password needs at least 6 characters.'; return; }
    write({ password: v, enabled: true }, 'Team password updated — anyone using the old one is removed from the team');
  });
  dlg.addEventListener('close', () => ctx.passwordChanged?.());
  paint();
}
// Coaches whose team password is still the one an admin/host generated get a reminder to change (or keep / turn off) it.
let pwPrompting = false;
export async function promptDefaultPasswords(ctx) {
  const u = ctx.user(); if (!u || pwPrompting) return;
  let seen = []; try { seen = JSON.parse(sessionStorage.getItem('gb-pw-prompted')) || []; } catch { /* ignore */ }
  const todo = coachTeamIds(u).filter((id) => !seen.includes(id));
  if (!todo.length) return;
  pwPrompting = true;
  try {
    const found = [];
    for (const id of todo) {
      let sec = null; try { sec = await ctx.store.get('teamSecrets', id); } catch { /* not readable */ }
      seen.push(id);
      if (sec && sec.enabled !== false && sec.isDefault !== false) found.push({ id, password: sec.password, team: ctx.teams().find((t) => t.id === id) });
    }
    try { sessionStorage.setItem('gb-pw-prompted', JSON.stringify(seen)); } catch { /* ignore */ }
    if (!found.length || ctx.user()?.uid !== u.uid) return;
    const dlg = modal(`<p><b>Please change your team password.</b> ${found.length === 1 ? 'It is' : 'They are'} still the random code made when the team was set up, so it may have been shared widely.</p>
      <ul class="admin-list">${found.map((f) => `<li><span><b>#${esc(f.team?.number ?? f.id.slice(1))} ${esc(f.team?.name ?? '')}</b><small class="block">current code <code>${esc(f.password)}</code></small></span>
        <span class="acts"><button class="btn primary small" data-pwchange="${esc(f.id)}">Change it</button><button class="btn ghost small" data-pwkeep="${esc(f.id)}">Keep this one</button><button class="btn ghost small" data-pwoff="${esc(f.id)}">Turn off</button></span></li>`).join('')}</ul>
      <p class="muted small">You can change it any time on the Teams tab.</p>`, { title: 'Change your team password' });
    dlg.dataset.pwprompt = '1';
    dlg.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (d.pwchange) { dlg.close(); openTeamPassword(ctx, d.pwchange); return; }
      const id = d.pwkeep || d.pwoff; if (!id) return;
      const f = found.find((x) => x.id === id);
      try {
        await ctx.store.put('teamSecrets', id, { password: f.password, enabled: !d.pwoff, isDefault: false, updatedBy: u.email, updatedAt: Date.now() });
        toast(d.pwoff ? 'Password sign-in turned off' : 'Kept — we won’t ask again', 'ok');
        b.closest('li').remove(); if (!dlg.querySelector('li')) dlg.close();
      } catch (x) { toast(x.message, 'err'); }
    });
  } finally { pwPrompting = false; }
}
function showTeamCreated(res, showPw = true) {
  const coachLine = { added: `Designated coach: <b>${esc(res.coachEmail)}</b> — they sign in with Google, and can coach several teams.`, failed: `<b>${esc(res.coachEmail)}</b> couldn’t be added as coach — add them again from the Teams or Admin page.`, none: 'No coach yet — add one from the Admin page.' }[res.coach];
  const dlg = modal(`<p><b>#${esc(res.number)} ${esc(res.name)}</b> is set up.</p><p>${coachLine}</p>
    ${showPw ? `<p class="muted small">Team password — share it so members can join:</p>
    <div class="pwbox"><code>${esc(res.password)}</code><button class="btn small" id="pw-copy" type="button">Copy</button></div>
    <p class="muted small">The coach will be reminded to replace this code with their own.</p>` : '<p class="muted small">The coach signs in, opens the team and finds the team password there.</p>'}`, { title: 'Team created' });
  dlg.querySelector('#pw-copy')?.addEventListener('click', async () => toast((await copyText(res.password)) ? 'Copied' : 'Select the code and copy it', 'ok'));
}

// ───────────────────────────── Judge ─────────────────────────────
export function judgeView(root, ctx) {
  const u = ctx.user();
  if (!u) return gate(root, 'Referees, event hosts and admins sign in to enter official scores.', ctx);
  if (!canScore(u, ctx.scoringEvents())) { root.innerHTML = '<section class="card narrow"><h1>Referees only</h1><p class="muted">This account isn’t a referee or host for any event. Ask an admin to add it as a referee (Admin → People) or a host to add it as a referee.</p></section>'; return {}; }
  root.innerHTML = '<h1 class="page-title">Official scoring</h1><div id="sc"></div>';
  const sc = mountScorer(root.querySelector('#sc'), { mode: 'official', store: ctx.store, teams: ctx.teams, scores: ctx.scores, events: ctx.scoringEvents, user: ctx.user });
  return { update: () => sc.refresh(), destroy: () => sc.destroy() };
}

// ───────────────────────────── Team stats ─────────────────────────────
export function statsView(root, ctx, { onEdit = () => {}, readOnly = false } = {}) {
  const u = ctx.user();
  if (!u?.teamId) return { destroy() {} };
  root.innerHTML = '<div id="st"></div>';
  let allRuns = [], range = 'all', edSel = null;
  const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : '—');
  const r0 = (n) => Math.round(n);
  const mname = (m) => `M${String(m.num).padStart(2, '0')} ${m.name}`;

  function spark(vals) {
    if (vals.length < 2) return '<p class="muted small">Save two or more practice runs to see your trend.</p>';
    const W = 320, H = 90, P = 8, mx = Math.max(...vals, 1), step = (W - 2 * P) / (vals.length - 1);
    const pts = vals.map((v, i) => [P + i * step, H - P - (v / mx) * (H - 2 * P)]);
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Practice score trend, from ${vals[0]} to ${vals[vals.length - 1]}">
      <polyline fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" points="${pts.map((p) => p.join(',')).join(' ')}"/>
      ${pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="var(--accent)"><title>Run ${i + 1}: ${vals[i]}</title></circle>`).join('')}</svg>`;
  }
  const bar = (p, cls = '') => `<span class="bt ${cls}"><i style="width:${Math.max(0, Math.min(100, p))}%"></i></span>`;
  const rel = (list, empty, cls) => (list.length ? `<ol class="rel">${list.map((m) => `<li><span class="bl"><b>${esc(mname(m))}</b><small>${r0(m.fullRate)}% full marks · avg ${f1(m.avg)} / ${m.max}</small></span>${bar(m.fullRate, cls)}<span class="bv">${r0(m.fullRate)}%</span></li>`).join('')}</ol>` : `<p class="muted small">${empty}</p>`);

  function render() {
    const el = root.querySelector('#st');
    const present = [...new Set(allRuns.map(editionOf))];
    const teamEd = teamEdition(ctx.teams().find((t) => t.id === u.teamId));
    const ed = edSel && present.includes(edSel) ? edSel : present.includes(teamEd) || !present.length ? teamEd : present[0];
    const runs = allRuns.filter((r) => editionOf(r) === ed);
    const set = filterRuns(runs, range);
    const st = computeStats(set, ed);
    const o = st.overall;
    const official = ctx.scores().filter((x) => x.teamId === u.teamId).sort((a, b) => a.round - b.round);
    if (!runs.length) { el.innerHTML = '<section class="card"><p class="empty">No practice runs saved yet — tap <b>➕ Practice run</b> above to score one. Everyone on your team shares these stats.</p></section>'; return; }
    const trend = o.trend == null ? '' : `<small class="${o.trend >= 0 ? 'up' : 'down'}">${o.trend >= 0 ? '▲' : '▼'} ${Math.abs(r0(o.trend))} vs the 5 before</small>`;
    el.innerHTML = `
      <div class="toolbar"><label class="field evsel"><span>Runs to analyse</span><select id="st-range">
        ${[['all', 'All runs'], ['5', 'Last 5'], ['10', 'Last 10'], ['20', 'Last 20']].map(([v, l]) => `<option value="${v}" ${range === v ? 'selected' : ''}>${l}${v !== 'all' && runs.length < +v ? '' : ''}</option>`).join('')}</select></label>
        ${present.length > 1 ? `<label class="field evsel"><span>Edition</span><select id="st-ed">${editionOptions(present, ed)}</select></label>` : ''}
        <p class="muted small grow">Analysing <b>${o.n}</b> of ${runs.length} saved run${runs.length === 1 ? '' : 's'}, from the whole team.</p></div>
      <section class="kpis">
        <div class="kpi"><span>Practice runs</span><b>${o.n}</b></div>
        <div class="kpi"><span>Average</span><b>${r0(o.avg)}</b><small>${r0(o.avgPctOfMax)}% of ${o.max}</small></div>
        <div class="kpi"><span>Best</span><b>${o.best}</b><small>worst ${o.worst}</small></div>
        <div class="kpi"><span>Last 5 avg</span><b>${o.last5Avg == null ? '—' : r0(o.last5Avg)}</b>${trend}</div>
        <div class="kpi"><span>Consistency</span><b>±${r0(o.std)}</b><small>median ${r0(o.median)}</small></div>
        <div class="kpi"><span>Best official</span><b>${official.length ? Math.max(...official.map((x) => x.total)) : '—'}</b></div>
      </section>
      <div class="cols">
        <section class="card"><h2>Score trend</h2>${spark(filterRuns(runs, range).map((r) => r.total))}
          ${official.length ? `<h3>Official matches</h3><ul class="chips">${official.map((x) => `<li>Match ${x.round}: <b>${x.total}</b></li>`).join('')}</ul>` : ''}
          ${ed === 'future' ? '' : `<p class="muted small">Equipment inspection done in <b>${r0(st.equip.rate)}%</b> of runs · precision tokens left on average: <b>${f1(st.tokens.avgRemaining)}</b> of ${st.tokens.max} (${f1(st.tokens.avgPoints)} pts).</p>`}</section>
        <section class="card"><h2>Biggest points left on the table</h2>${st.pointsLeft.length ? `<ul class="focus">${st.pointsLeft.map((m) => `<li><b>${esc(mname(m))}</b><small>${f1(m.left)} pts per run on average</small></li>`).join('')}</ul>` : ''}</section>
      </div>
      <div class="cols">
        <section class="card"><h2>Most reliable missions</h2><p class="muted small">Full marks most often.</p>${rel(st.mostReliable, 'Nothing yet.', 'good')}</section>
        <section class="card"><h2>Least reliable missions</h2><p class="muted small">Full marks least often — practise these first.</p>${rel(st.leastReliable, 'Nothing yet.', 'bad')}</section>
      </div>
      <div class="cols">
        <section class="card"><h2>Never full marks</h2>${st.neverFull.length ? `<ul class="chips">${st.neverFull.map((m) => `<li>${esc(mname(m))} <small>avg ${r0(m.avgPct)}%</small></li>`).join('')}</ul>` : '<p class="muted small">Every mission has scored full marks at least once. 🎉</p>'}</section>
        <section class="card"><h2>Most inconsistent</h2><p class="muted small">Scores swing a lot from run to run (needs 3+ runs).</p>${st.inconsistent.length ? `<ul class="focus">${st.inconsistent.map((m) => `<li><b>${esc(mname(m))}</b><small>±${f1(m.std)} pts · avg ${f1(m.avg)} / ${m.max}</small></li>`).join('')}</ul>` : '<p class="muted small">Not enough runs yet.</p>'}</section>
      </div>
      <section class="card"><h2>Weakest individual tasks</h2><p class="muted small">The single steps that succeed least often.</p>
        <ul class="bars">${st.weakestTasks.map((t) => `<li><span class="bl">M${String(t.num).padStart(2, '0')} · ${esc(t.label)}</span>${bar(t.rate, 'bad')}<span class="bv">${r0(t.rate)}%</span></li>`).join('')}</ul></section>
      <section class="card"><h2>Every mission</h2><p class="muted small">Tap a mission for its tasks.</p>
        <div class="mlist">${st.missions.map((m) => `<details class="mrow"><summary><span class="bl"><b>${esc(mname(m))}</b><small>avg ${f1(m.avg)} / ${m.max} · scored in ${r0(m.scoredRate)}% of runs</small></span>${bar(m.fullRate, m.fullRate >= 70 ? 'good' : m.fullRate < 30 ? 'bad' : '')}<span class="bv">${r0(m.fullRate)}%<small> full</small></span></summary>
          <ul class="bars sub">${m.tasks.map((t) => `<li><span class="bl">${esc(t.label)}${t.kind === 'count' ? `<small>avg ${f1(t.avg)} of ${t.max}</small>` : ''}</span>${bar(t.rate)}<span class="bv">${r0(t.rate)}%</span></li>`).join('')}</ul></details>`).join('')}</div></section>
      <section class="card"><h2>Practice history</h2><ul class="history">${runs.slice().sort((a, b) => b.createdAt - a.createdAt).map((r) => `
        <li><button class="linkish" data-run="${esc(r.id)}"><b>${r.total}</b> pts <small>${new Date(r.createdAt).toLocaleString()}${r.by ? ` · ${esc(r.by)}` : ''}${r.note ? ` · “${esc(r.note)}”` : ''}</small></button>
        ${readOnly ? '' : `<button class="btn ghost small" data-edit="${esc(r.id)}" aria-label="Edit run from ${new Date(r.createdAt).toLocaleString()}">Edit</button><button class="btn ghost small" data-del="${esc(r.id)}" aria-label="Delete run from ${new Date(r.createdAt).toLocaleString()}">Delete</button>`}</li>`).join('')}</ul></section>`;
  }
  root.addEventListener('change', (e) => { if (e.target.id === 'st-range') { range = e.target.value; render(); } if (e.target.id === 'st-ed') { edSel = e.target.value; render(); } });
  root.addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]'); if (ed) return onEdit(ed.dataset.edit);
    const d = e.target.closest('[data-del]'), v = e.target.closest('[data-run]');
    if (d && confirm('Delete this practice run?')) { try { await ctx.store.remove('practice', d.dataset.del); } catch (x) { toast(x.message, 'err'); } }
    if (v) {
      const r = allRuns.find((x) => x.id === v.dataset.run); if (!r) return;
      modal(`<table class="rv-table"><tbody>${resultRows(r.result)}
        ${r.result.missions.map((m) => `<tr class="${m.points ? 'has' : ''}"><td>M${String(m.num).padStart(2, '0')} ${esc(m.name)}</td><td class="num">${m.points}</td></tr>`).join('')}</tbody><tfoot><tr><th>Total</th><th class="num">${r.total}</th></tr></tfoot></table>${r.note ? `<p class="muted small">Note: ${esc(r.note)}</p>` : ''}`, { title: 'Practice run' });
    }
  });
  const unsub = ctx.store.subscribe('practice', (r) => { allRuns = r.filter((x) => x.teamId === u.teamId); render(); });
  return { update: render, destroy: unsub };
}

// ───────────────────────────── Teams tab ─────────────────────────────
// Everyone can be on many teams. Your role is per team: a coach of one team is just a member (or parent) of another
// unless a coach there added them as a coach. Teams you were added to appear here automatically; "Add a team" joins one
// with its number + password (remembered on this device, and linked to your Google account when you're signed in).
export function teamView(root, ctx) {
  let u = ctx.user();
  if (!u && /[?&]tab=/.test(location.hash)) return gate(root, 'Sign in to see your teams — or join one with its team number and password.', ctx);
  if (!u) { // the public side of the Teams tab: sign in, join or register all live on the Sign in page
    ctx.afterLogin = '#/team';
    root.innerHTML = `<h1 class="page-title">Teams</h1>
      <section class="card"><h2>Already on a team?</h2><p class="muted small">Sign in with your Google account, or join with your team number and the team password. New team? You can register it on the Sign in page too.</p><a class="btn primary" href="#/login">Sign in, join or register a team</a></section>`;
    return {};
  }
  let people = [], joined = [], secret = null, colors = [], sig = '', panels = {};
  const hk = location.hash.replace(/^#\/?/, '').split('?');
  let tab = { practice: 'practice', advanced: 'advanced', manage: 'manage' }[new URLSearchParams(hk[1] || '').get('tab')] || 'stats';
  let pendingEdit = new URLSearchParams(hk[1] || '').get('edit'); if (pendingEdit) tab = 'practice';
  const $ = (q) => root.querySelector(q);
  const run = async (fn) => { try { await fn(); } catch (x) { toast(x.message, 'err'); } };
  const teamOf = (id) => ctx.teams().find((t) => t.id === id);
  const label = (id) => { const t = teamOf(id); return t ? `#${t.number} ${t.name}` : id; };
  const coach = () => isCoachOn(u, u.teamId);
  const signature = () => JSON.stringify([u.teams.map((t) => [t.teamId, t.role]), u.teamId]);

  // The team page is one place: stats (automatic), advanced analytics, practice runs (add / edit) and, for coaches, settings.
  function showTab(name, edit = null) {
    if (!u?.teamId) return;
    if (name === 'manage' && !coach()) name = 'stats';
    tab = name;
    root.querySelectorAll('[data-tab]').forEach((b) => { const on = b.dataset.tab === name; b.setAttribute('aria-selected', String(on)); b.classList.toggle('on', on); });
    for (const t of ['stats', 'advanced', 'practice', 'manage']) { const p = $('#tp-' + t); if (p) p.hidden = t !== name; }
    if (name === 'advanced' && !panels.advanced) panels.advanced = analyticsView($('#tp-advanced'), ctx);
    if (name === 'practice') mountPractice(edit); else unmountPractice();
  }
  function unmountPractice() { panels.practice?.destroy?.(); panels.practice = null; const p = $('#tp-practice'); if (p) p.innerHTML = ''; }
  function mountPractice(editId) {
    unmountPractice();
    const host = $('#tp-practice'); const done = () => showTab('stats');
    const mount = (editRun) => { if (tab !== 'practice') return; host.innerHTML = `${editRun ? '<h3>Edit practice run</h3>' : ''}<div id="sc"></div>`; panels.practice = mountScorer(host.querySelector('#sc'), { mode: 'practice', store: ctx.store, teams: ctx.teams, scores: ctx.scores, user: ctx.user, lockedTeamId: u.teamId, editRun, onDone: done }); };
    if (!editId) return mount(null);
    ctx.store.get('practice', editId).then((r) => { if (r && r.teamId === u.teamId) mount(r); else { toast('That run isn’t on this team', 'err'); done(); } }).catch((x) => { toast(x.message, 'err'); done(); });
  }
  function mountPanels() {
    Object.values(panels).forEach((p) => p?.destroy?.()); panels = {};
    if (!u.teamId) return;
    panels.stats = statsView($('#tp-stats'), ctx, { onEdit: (id) => showTab('practice', id) });
    const edit = pendingEdit; pendingEdit = null;
    showTab(tab, edit);
  }
  async function loadSecret() { secret = coach() ? await ctx.store.get('teamSecrets', u.teamId).catch(() => null) : null; paintPw(); }
  function build() {
    u = ctx.user(); if (!u) return;
    sig = signature(); colors = [...(teamOf(u.teamId)?.colors || [])];
    root.innerHTML = `<h1 class="page-title">Teams</h1>
      <section class="card"><h2>Your teams</h2>
        <ul class="teamlist" id="tm-list"></ul>
        <p class="muted small">Tap a team to see its stats and add practice runs.</p></section>
      <section class="teamdetail" id="tm-detail" ${u.teamId ? '' : 'hidden'}>
        <div class="card"><h2 id="td-title">Team</h2>
          <div class="tabs" role="tablist">
            <button type="button" role="tab" id="td-stats" data-tab="stats">📊 Stats</button>
            <button type="button" role="tab" id="td-advanced" data-tab="advanced">📈 Advanced</button>
            <button type="button" role="tab" id="td-practice" data-tab="practice">➕ Practice run</button>
            ${coach() ? '<button type="button" role="tab" id="td-manage" data-tab="manage">⚙️ Manage</button>' : ''}</div></div>
        <div id="tp-stats" class="tabpanel"></div>
        <div id="tp-advanced" class="tabpanel" hidden></div>
        <div id="tp-practice" class="tabpanel" hidden></div>
        ${coach() ? `<div id="tp-manage" class="tabpanel" hidden>
      <section class="card teamhead"><h2 id="t-title">Team</h2>
        <form id="t-rename" class="inline"><label class="field grow"><span>Team name</span><input id="t-name" maxlength="60" required></label><button class="btn primary">Save name</button></form>
        <h3>Team colors <small>(up to 3)</small></h3>
        <div class="colorrow" id="t-colors"></div>
        <div class="row-actions"><button class="btn small" id="t-addcolor" type="button">Add color</button><button class="btn primary small" id="t-savecolors" type="button">Save colors</button></div></section>
      <section class="card"><h2>Team password</h2>
        <p class="muted small">Members join with this password. Turn it off to add people by email instead.</p>
        <p class="pwstate" id="t-pwstate"></p>
        <div class="row-actions"><button class="btn primary" id="t-pw" type="button">Show / change team password</button><button class="btn ghost" id="t-pwtoggle" type="button">Turn off</button></div>
        <h3>Joined with the password <small id="t-pwcount"></small></h3><ul class="admin-list" id="t-pwlist"></ul></section>
      <section class="card"><h2>People on this team</h2>
        <p class="muted small">Add people by Google email. Coaches can also manage the team.</p>
        <form id="t-add" class="grid-user" novalidate><label class="field"><span>Google email</span><input id="t-email" type="email" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="off" required></label>
          <label class="field"><span>Role on this team</span><select id="t-role"><option value="member">Team member</option><option value="coach">Coach</option></select></label>
          <label class="field"><span>Name or note <small>(optional)</small></span><input id="t-pname" maxlength="40" placeholder="e.g. Sam’s mom"></label>
          <button class="btn primary">Add person</button></form>
        <div id="t-err" class="error" role="alert" hidden></div>
        <ul class="admin-list" id="t-people"></ul></section></div>` : ''}
      </section>
      <section class="card"><h2>Add a team</h2>
        <p class="muted small">Enter the team’s <b>number and name</b> and its <b>team password</b> (ask the coach). It’s saved on this device${u.email ? ' and linked to your Google account, so it follows you to other devices' : ''}. Teams a coach adds you to show up above automatically.</p>
        <form id="tm-add" class="grid-user" novalidate>
          <label class="field"><span>Team number</span><input id="tm-num" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" required></label>
          <label class="field"><span>Team name</span><input id="tm-tname" list="tm-names" maxlength="60" autocomplete="off" required></label>
          <label class="field"><span>Team password</span><input id="tm-pw" autocomplete="off" autocapitalize="none" spellcheck="false" required></label>
          <button class="btn primary">Add team</button></form>
        <datalist id="tm-names"></datalist>
        <div id="tm-err" class="error" role="alert" hidden></div></section>
      ${registerCardHTML()}`;
    bindRegister(root, ctx);
    $('#tm-add').addEventListener('submit', onJoin);
    $('#tm-num').addEventListener('input', autofill); $('#tm-tname').addEventListener('input', autofill);
    if (coach()) bindManage();
    mountPanels();
    render(); loadSecret();
  }

  function render() {
    u = ctx.user(); if (!u) return;
    if (signature() !== sig) return build();
    $('#tm-names').innerHTML = ctx.teams().slice().sort((a, b) => a.number - b.number).map((t) => `<option value="${esc(t.name)}">#${esc(t.number)}</option>`).join('');
    $('#tm-list').innerHTML = u.teams.map((t) => {
      const team = teamOf(t.teamId), active = t.teamId === u.teamId;
      return `<li class="trow ${active ? 'on' : ''}" data-tid="${esc(t.teamId)}"><span class="tmain">${teamDots(team)}<b>${esc(team ? `#${team.number} ${team.name}` : t.teamId)}</b>
        <span class="badge ${t.role === 'coach' ? 'live-b' : ''}">${t.role === 'coach' ? 'Coach' : 'Member'}</span>${team?.registered ? ' <span class="badge" title="Registered by the public — practice only until an event host or admin adds it to an event">Unofficial</span>' : ''}<small class="block">${t.via === 'password' ? 'joined with the team password' : t.role === 'coach' ? 'you coach this team' : 'added by a coach'}</small></span>
        <span class="acts">${active ? '<span class="badge on">Active</span>' : `<button class="btn small" data-use="${esc(t.teamId)}">Open</button>`}${t.role === 'coach' ? '' : `<button class="btn ghost small danger" data-leave="${esc(t.teamId)}" aria-label="Leave ${esc(label(t.teamId))}">Leave</button>`}</span></li>`;
    }).join('') || '<li class="empty">You aren’t on a team yet — add one below.</li>';
    const dt = teamOf(u.teamId);
    if (u.teamId) panels.practice?.refresh?.();
    $('#td-title').textContent = dt ? `#${dt.number} ${dt.name}` : 'Team';
    if (!coach()) return;
    const t = teamOf(u.teamId);
    $('#t-title').textContent = t ? `Manage #${t.number} ${t.name}` : 'Manage team';
    if (document.activeElement?.id !== 't-name' && t) $('#t-name').value = t.name;
    const mine = people.filter((p) => p.teamId === u.teamId);
    $('#t-people').innerHTML = mine.slice().sort((a, b) => (a.role === 'coach' ? 0 : 1) - (b.role === 'coach' ? 0 : 1) || a.email.localeCompare(b.email)).map((p) => `<li>
      <span><b>${esc(p.name || p.email.split('@')[0])}</b> ${p.email === u.email ? '<span class="badge">you</span> ' : ''}<span class="badge ${p.role === 'coach' ? 'live-b' : ''}">${p.role === 'coach' ? 'Coach' : 'Member'}</span><small class="block">${esc(p.email)}</small></span>
      ${p.role === 'member' || (p.role === 'coach' && p.email !== u.email && (p.addedBy === u.email || u.role === 'admin')) ? `<button class="btn ghost small danger" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.email)}">Remove</button>` : ''}</li>`).join('') || '<li class="empty">Nobody yet.</li>';
    const pw = joined.filter((m) => m.teamId === u.teamId);
    $('#t-pwcount').textContent = `(${pw.length})`;
    $('#t-pwlist').innerHTML = pw.map((m) => `<li><span><b>${esc(m.name || 'Team member')}</b><small class="block">joined ${esc(timeAgo(m.createdAt))}</small></span><button class="btn ghost small danger" data-rmpw="${esc(m.id)}" aria-label="Remove ${esc(m.name || 'this member')}">Remove</button></li>`).join('') || '<li class="empty">Nobody has used the team password yet.</li>';
    paintColors();
  }
  function paintPw() {
    const st = $('#t-pwstate'), tg = $('#t-pwtoggle'); if (!st) return;
    const on = !secret || secret.enabled !== false;
    st.innerHTML = secret ? `Password sign-in is <b class="${on ? 'okt' : 'offt'}">${on ? 'ON' : 'OFF'}</b>${secret.isDefault !== false && on ? ' — <b>still the generated code, please change it</b>' : ''}.` : 'No team password yet — create one.';
    tg.hidden = !secret; tg.textContent = on ? 'Turn off' : 'Turn on';
  }
  function paintColors() {
    const box = $('#t-colors'); if (!box) return;
    box.innerHTML = colors.map((c, i) => `<span class="colorpick"><input type="color" value="${esc(c)}" data-ci="${i}" aria-label="Team color ${i + 1}"><button class="btn ghost small" data-rmcolor="${i}" aria-label="Remove color ${i + 1}">✕</button></span>`).join('') || '<span class="muted small">No colors yet.</span>';
    $('#t-addcolor').disabled = colors.length >= 3;
  }

  function autofill(e) {
    const num = parseInt($('#tm-num').value, 10), nm = $('#tm-tname').value.trim().toLowerCase();
    if (e.target.id === 'tm-num') { const t = teamOf(`t${num}`); if (t && !$('#tm-tname').value.trim()) $('#tm-tname').value = t.name; }
    else { const t = ctx.teams().find((x) => x.name.toLowerCase() === nm); if (t && !$('#tm-num').value.trim()) $('#tm-num').value = t.number; }
  }
  async function onJoin(e) {
    e.preventDefault();
    const er = $('#tm-err'); er.hidden = true;
    const bad = (m) => { er.hidden = false; er.textContent = m; };
    const num = parseInt($('#tm-num').value, 10), nm = $('#tm-tname').value.trim(), pw = $('#tm-pw').value.trim();
    if (!(num > 0)) return bad('Enter the team number.');
    if (!nm) return bad('Enter the team name.');
    if (!pw) return bad('Enter the team password.');
    const t = teamOf(`t${num}`);
    if (!t) return bad(`There’s no team #${num}. Check the number.`);
    if (t.name.trim().toLowerCase() !== nm.toLowerCase()) return bad(`Team #${num} is called “${t.name}”, not “${nm}”.`);
    if (u.teams.some((x) => x.teamId === t.id)) return bad('You’re already on that team — pick it above.');
    const btn = e.submitter; btn.disabled = true;
    try { await ctx.store.joinTeam(num, pw, u.name); ctx.store.setActiveTeam(t.id); e.target.reset(); toast(`Added #${t.number} ${t.name}`, 'ok'); } catch (x) { bad(x.message); } finally { btn.disabled = false; }
  }
  function bindManage() {
    $('#t-rename').addEventListener('submit', (e) => { e.preventDefault(); const name = $('#t-name').value.trim(); if (!name) return; run(async () => { await ctx.store.patch('teams', u.teamId, { name }); toast('Team name saved', 'ok'); }); });
    $('#t-add').addEventListener('submit', async (e) => {
      e.preventDefault();
      const er = $('#t-err'); er.hidden = true;
      const email = normEmail($('#t-email').value);
      try {
        if (!EMAIL_RE.test(email)) throw new Error('Enter a valid Google email address.');
        if (people.some((p) => p.teamId === u.teamId && p.email === email)) throw new Error('That person is already on this team.');
        await addTeamPerson(ctx.store, u, u.teamId, email, $('#t-role').value, $('#t-pname').value.trim());
        e.target.reset(); toast(`Added ${email}`, 'ok'); $('#t-email').focus();
      } catch (x) { er.hidden = false; er.textContent = x.code === 'permission-denied' ? 'Couldn’t add that address — check it and try again.' : x.message; }
    });
    ctx.passwordChanged = loadSecret;
  }
  root.addEventListener('input', (e) => { if (e.target.matches('[data-ci]')) colors[+e.target.dataset.ci] = e.target.value; });
  root.addEventListener('click', (e) => {
    const g = (sel) => e.target.closest(sel);
    if (g('#t-pw')) return openTeamPassword(ctx, u.teamId);
    if (g('#t-pwtoggle')) { if (!secret) return; const on = secret.enabled !== false; return run(async () => { await ctx.store.put('teamSecrets', u.teamId, { password: secret.password, enabled: !on, isDefault: false, updatedBy: u.email, updatedAt: Date.now() }); await loadSecret(); toast(on ? 'Password sign-in turned off — people who joined with it were removed' : 'Password sign-in turned on', 'ok'); }); }
    if (g('#t-addcolor')) { if (colors.length < 3) { colors.push('#1a9e6b'); paintColors(); } return; }
    if (g('#t-savecolors')) return run(async () => { await ctx.store.patch('teams', u.teamId, { colors: colors.slice(0, 3) }); toast('Team colors saved', 'ok'); });
    const rc = g('[data-rmcolor]'); if (rc) { colors.splice(+rc.dataset.rmcolor, 1); return paintColors(); }
    const tb = g('[data-tab]'); if (tb) return showTab(tb.dataset.tab);
    const row = g('#tm-list .trow'); const use = g('[data-use]') || (row && !g('button, a') && row.dataset.tid !== u.teamId ? { dataset: { use: row.dataset.tid } } : null); if (use) return ctx.store.setActiveTeam(use.dataset.use);
    const lv = g('[data-leave]');
    if (lv) { if (confirm(`Leave ${label(lv.dataset.leave)}? You can add it again later.`)) run(async () => { await ctx.store.leaveTeam(lv.dataset.leave); toast('Left the team', 'ok'); }); return; }
    const w = g('[data-rmpw]');
    if (w) { if (confirm('Remove this person from the team? (They can rejoin with the password — change it to lock them out.)')) run(() => ctx.store.remove('teamMembers', w.dataset.rmpw)); return; }
    const b = g('[data-rm]');
    if (b && confirm('Remove this person from your team? They keep any other teams they’re on.')) run(() => ctx.store.remove('roster', b.dataset.rm));
  });
  const unsubs = [ctx.store.subscribe('roster', (r) => { people = r; render(); }), ctx.store.subscribe('teamMembers', (r) => { joined = r.filter((x) => x.uid !== u.uid); render(); })];
  build();
  return { update: render, destroy: () => { unsubs.forEach((f) => f()); Object.values(panels).forEach((p) => p?.destroy?.()); ctx.passwordChanged = null; } };
}

// ───────────────────────────── Admin ─────────────────────────────
export function adminView(root, ctx) {
  const u = ctx.user();
  if (!u) return gate(root, 'Admins sign in to manage the event.', ctx);
  if (u.role !== 'admin') { root.innerHTML = '<section class="card narrow"><h1>Admins only</h1><p class="muted">Admin only.</p></section>'; return {}; }
  let people = [], roster = [], regs = [];
  const demo = ctx.store.mode === 'demo';
  root.innerHTML = `<h1 class="page-title">Admin console</h1>
    <section class="card"><h2>Events</h2>
      <form id="a-ev" class="inline"><label class="field grow"><span>Event name</span><input id="a-evn" maxlength="80" required></label>
        <label class="field"><span>Editions</span><select id="a-eved">${EVENT_EDITION_CHOICES.map((c) => `<option value="${c.v}">${c.label}</option>`).join('')}</select></label><label class="field"><span>Date</span><input id="a-evd" type="date"></label><button class="btn primary">Add event</button></form>
      <p class="muted small">The <b>live</b> event is what visitors see first. Standings are kept separately for each event.</p>
      <ul class="admin-list" id="a-events"></ul></section>
    <section class="card"><h2>Teams</h2>
      <form id="a-team" class="grid-user" novalidate><label class="field"><span>Number <small>(required)</small></span><input id="a-tn" inputmode="numeric" pattern="[0-9]*" maxlength="6" required></label>
        <label class="field"><span>Team name <small>(required)</small></span><input id="a-tname" maxlength="60" required></label>
        <label class="field"><span>Edition</span><select id="a-ted">${editionOptions(['founders', 'future'], 'founders')}</select></label>
        <label class="field"><span>Designated coach’s Google email</span><input id="a-tcoach" type="email" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="off" required></label><button class="btn primary">Add team</button></form>
      <p class="muted small">Each new team gets a team password.</p>
      <div id="a-terr" class="error" role="alert" hidden></div>
      <details class="bulk"><summary>Bulk add (paste “number, name, coach@gmail.com” per line — coach optional; uses the edition chosen above)</summary><textarea id="a-bulk" aria-label="Teams to add, one per line" rows="4" placeholder="4201, Robo Rangers, coach@gmail.com&#10;5530, Byte Me"></textarea><button class="btn ghost" id="a-bulkgo" type="button">Add all</button></details>
      <label class="field search"><span class="sr-only">Search teams</span><input id="a-qteams" type="search" placeholder="Search teams by number, name or coach…" autocomplete="off"></label>
      <ul class="admin-list" id="a-teams"></ul></section>
    <section class="card"><h2>Public registrations <small id="a-regcount"></small></h2>
      <p class="muted small">Teams that signed up from the Teams tab. They work like normal teams for practice runs and stats, but stay <b>unofficial</b> and out of events until a host or admin adds them to an event — or you verify them here.</p>
      <label class="field search"><span class="sr-only">Search registrations</span><input id="a-qreg" type="search" placeholder="Search registrations by number, name or coach email…" autocomplete="off"></label>
      <ul class="admin-list" id="a-reg"></ul></section>
    <section class="card"><h2>People &amp; access</h2>
      <p class="muted small">Add coaches, referees, hosts and admins by Google email. Hosts are set per event.</p>
      <form id="a-user" class="grid-user" novalidate><label class="field"><span>Google email</span><input id="a-ue" type="email" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="off" required></label>
        <label class="field"><span>Role</span><select id="a-ur"><option value="coach">Coach of a team</option><option value="member">Team member</option><option value="judge">Referee</option><option value="host">Event host</option><option value="admin">Admin</option></select></label>
        <label class="field" id="a-ut-wrap"><span>Team</span><select id="a-ut"></select></label>
        <label class="field"><span>Name <small>(optional)</small></span><input id="a-un" maxlength="40"></label><button class="btn primary">Add person</button></form>
      <div id="a-uerr" class="error" role="alert" hidden></div>
      <label class="field search"><span class="sr-only">Search people</span><input id="a-qpeople" type="search" placeholder="Search people by name, email, role or team…" autocomplete="off"></label>
      <div id="a-users"></div></section>
    <section class="card"><h2>Official scores</h2><div class="row-actions"><button class="btn ghost" id="a-csv">Export CSV</button>${demo ? '<button class="btn ghost danger" id="a-reset">Reset demo data</button>' : ''}</div>
      <div class="table-scroll"><table class="data"><thead><tr><th>Event</th><th>Team</th><th>Match</th><th class="num">Score</th><th>Referee</th><th></th></tr></thead><tbody id="a-scores"></tbody></table></div></section>`;
  const $ = (s) => root.querySelector(s);
  const hostCount = (id) => (ctx.eventHosts().find((h) => h.id === id)?.emails || []).length;
  const evName = (id) => ctx.events().find((e) => e.id === id)?.name || '—';
  const teamName = (id) => { const t = ctx.teams().find((x) => x.id === id); return t ? `#${t.number} ${t.name}` : id; };

  function render() {
    const teams = ctx.teams().slice().sort((a, b) => a.number - b.number);
    const events = ctx.events().slice().sort((a, b) => (b.live - a.live) || (b.createdAt || 0) - (a.createdAt || 0));
    $('#a-events').innerHTML = events.map((e) => `<li><span><b>${esc(e.name)}</b>${e.live ? ' <span class="badge live-b">live</span>' : ''}${e.test ? ' <span class="badge">test</span>' : ''}<small class="block">${e.date ? esc(e.date) + ' · ' : ''}${eventEditions(e).map((x) => EDITIONS[x].label).join(' + ')} · ${eventTeams(e, ctx.teams()).length} team${eventTeams(e, ctx.teams()).length === 1 ? "" : "s"} · ${hostCount(e.id)} host${hostCount(e.id) === 1 ? '' : 's'}${e.schedule?.rows?.length ? ' · schedule ✓' : ''}</small></span>
      <span class="acts"><select class="evedsel" data-evedsel="${esc(e.id)}" aria-label="Editions for ${esc(e.name)}">${EVENT_EDITION_CHOICES.map((c) => `<option value="${c.v}"${editionChoice(e) === c.v ? ' selected' : ''}>${c.label}</option>`).join('')}</select><button class="btn ghost small" data-evrename="${esc(e.id)}">Rename</button><button class="btn ghost small" data-evmanage="${esc(e.id)}">Manage</button><button class="btn ghost small" data-evhosts="${esc(e.id)}">Hosts</button><button class="btn ghost small" data-evlive="${esc(e.id)}">${e.live ? 'End live' : 'Make live'}</button><button class="btn ghost small danger" data-delev="${esc(e.id)}" aria-label="Delete event ${esc(e.name)}">Delete</button></span></li>`).join('') || '<li class="empty">No events yet — add one so judges can score.</li>';
    const qv = (id) => $(id).value.trim().toLowerCase();
    const has = (q, ...parts) => !q || parts.join(' ').toLowerCase().includes(q);
    const coachMails = (t) => roster.filter((p) => p.role === 'coach' && p.teamId === t.id).map((p) => p.email).join(' ');
    $('#a-teams').innerHTML = teams.filter((t) => !t.registered && has(qv('#a-qteams'), t.number, t.name, coachMails(t))).map((t) => `<li><span><b>#${esc(t.number)}</b> ${esc(t.name)} <span class="badge ed-${teamEdition(t)}">${EDITIONS[teamEdition(t)].label}</span><small class="block">${esc(roster.filter((p) => p.role === 'coach' && p.teamId === t.id).map((p) => p.email).join(', ') || 'no coach yet')}</small></span><span class="acts"><button class="btn ghost small" data-teamed="${esc(t.id)}" aria-label="Switch edition of ${esc(t.name)}">${teamEdition(t) === 'future' ? 'Make Founders' : 'Make Future'}</button><button class="btn ghost small" data-teampw="${esc(t.id)}" aria-label="Team password for ${esc(t.name)}">Password</button><button class="btn ghost small" data-rename="${esc(t.id)}" aria-label="Rename team ${esc(t.name)}">Rename</button><button class="btn ghost small danger" data-delteam="${esc(t.id)}" aria-label="Delete team ${esc(t.name)}">Delete</button></span></li>`).join('') || `<li class="empty">${qv('#a-qteams') ? 'No teams match.' : 'No teams yet.'}</li>`;
    const allPending = teams.filter((t) => t.registered);
    const pending = allPending.filter((t) => has(qv('#a-qreg'), t.number, t.name, regs.find((r) => r.id === t.id)?.coachEmail));
    $('#a-regcount').textContent = `(${pending.length === allPending.length ? allPending.length : `${pending.length} of ${allPending.length}`})`;
    $('#a-reg').innerHTML = pending.map((t) => { const rg = regs.find((r) => r.id === t.id); return `<li><span><b>#${esc(t.number)}</b> ${esc(t.name)} <span class="badge ed-${teamEdition(t)}">${EDITIONS[teamEdition(t)].label}</span> <span class="badge">Unofficial</span><small class="block">${esc(rg?.coachEmail || 'no coach email')}${rg?.createdAt ? ` · registered ${esc(timeAgo(rg.createdAt))}` : ''}</small></span><span class="acts"><button class="btn small primary" data-verify="${esc(t.id)}" aria-label="Verify ${esc(t.name)}">Verify</button><button class="btn ghost small" data-teampw="${esc(t.id)}" aria-label="Team password for ${esc(t.name)}">Password</button><button class="btn ghost small" data-rename="${esc(t.id)}" aria-label="Rename team ${esc(t.name)}">Rename</button><button class="btn ghost small danger" data-delteam="${esc(t.id)}" aria-label="Delete team ${esc(t.name)}">Delete</button></span></li>`; }).join('') || `<li class="empty">${qv('#a-qreg') ? 'No registrations match.' : 'No public registrations.'}</li>`;
    const sel = $('#a-ut'); const cur = sel.value;
    sel.innerHTML = teams.map((t) => `<option value="${esc(t.id)}">${esc(t.number)} ${esc(t.name)}</option>`).join(''); sel.value = cur;
    $('#a-ut-wrap').hidden = !['coach', 'member'].includes($('#a-ur').value);
    const grp = (role, title) => {
      const rows = people.filter((p) => p.role === role && has(qv('#a-qpeople'), p.name, p.id, ROLE_LABEL[p.role], p.teamId && teamName(p.teamId))).sort((a, b) => (a.teamId || '').localeCompare(b.teamId || '') || a.id.localeCompare(b.id));
      if (!rows.length) return '';
      return `<h3>${title} <small>(${rows.length})</small></h3><ul class="admin-list">${rows.map((p) => `<li><span><b>${esc(p.name || p.id.split('@')[0])}</b>${p.id === u.email ? ' <span class="badge">you</span>' : ''}${p.host && p.role !== 'host' ? ' <span class="badge live-b">host</span>' : ''}${p.role === 'judge' && p.eventIds?.length ? ` <span class="badge">${p.eventIds.map((id) => esc(evName(id))).join(', ')}</span>` : ''}<small class="block">${esc(p.id)}${p.teamId ? ` · ${esc(teamName(p.teamId))}` : ''}</small></span>
        ${p.id === u.email ? '' : `<button class="btn ghost small danger" data-rmp="${esc(p.id)}" aria-label="Remove ${esc(p.id)}">Remove</button>`}</li>`).join('')}</ul>`;
    };
    const rosterRows = roster.filter((r) => has(qv('#a-qpeople'), r.name, r.email, r.role === 'coach' ? 'coach' : 'member', teamName(r.teamId))).sort((a, b) => a.teamId.localeCompare(b.teamId) || (a.role === 'coach' ? 0 : 1) - (b.role === 'coach' ? 0 : 1) || a.email.localeCompare(b.email));
    const rosterHtml = rosterRows.length ? `<h3>Team rosters <small>(${rosterRows.length})</small></h3><ul class="admin-list">${rosterRows.map((r) => `<li><span><b>${esc(r.name || r.email.split('@')[0])}</b> <span class="badge ${r.role === 'coach' ? 'live-b' : ''}">${r.role === 'coach' ? 'Coach' : 'Member'}</span><small class="block">${esc(r.email)} · ${esc(teamName(r.teamId))}</small></span>
      <span class="acts"><button class="btn ghost small" data-setrole="${esc(r.id)}" data-role="${r.role === 'coach' ? 'member' : 'coach'}">${r.role === 'coach' ? 'Make member' : 'Make coach'}</button>
      <button class="btn ghost small danger" data-rmroster="${esc(r.id)}" aria-label="Remove ${esc(r.email)} from ${esc(teamName(r.teamId))}">Remove</button></span></li>`).join('')}</ul>` : '';
    $('#a-users').innerHTML = grp('admin', 'Admins') + grp('host', 'Event hosts') + grp('judge', 'Referees') + rosterHtml || `<p class="empty">${qv('#a-qpeople') ? 'Nobody matches.' : 'Nobody listed.'}</p>`;
    const sc = ctx.scores().slice().sort((a, b) => (a.eventId || '').localeCompare(b.eventId || '') || a.number - b.number || a.round - b.round);
    $('#a-scores').innerHTML = sc.map((s) => `<tr><td>${esc(evName(s.eventId))}</td><td>#${esc(s.number)} ${esc(s.name)}</td><td>${s.round}</td><td class="num"><b>${s.total}</b></td><td>${esc(s.judgeName || '—')}${s.judgeEmail ? `<small class="block">${esc(s.judgeEmail)}</small>` : ''}</td>
      <td class="acts"><button class="btn ghost small" data-sig="${esc(s.id)}">Signature</button><button class="btn ghost small danger" data-delscore="${esc(s.id)}" aria-label="Delete score for ${esc(s.name)} match ${s.round}">Delete</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No scores yet.</td></tr>';
  }
  const run = async (fn) => { try { await fn(); } catch (x) { toast(x.message, 'err'); } };

  function openHosts(eventId) {
    const ev = ctx.events().find((x) => x.id === eventId); if (!ev) return;
    const dlg = modal('<div id="h-body"></div>', { title: `Hosts · ${ev.name}` });
    const emails = () => (ctx.eventHosts().find((h) => h.id === eventId)?.emails || []);
    const paint = () => {
      dlg.querySelector('#h-body').innerHTML = `<p class="muted small">Hosts manage this event’s teams, schedule and scores.</p>
        <ul class="admin-list">${emails().map((m) => `<li><span>${esc(m)}</span><button class="btn ghost small danger" data-hrm="${esc(m)}" aria-label="Remove host ${esc(m)}">Remove</button></li>`).join('') || '<li class="empty">No hosts yet.</li>'}</ul>
        <form id="h-add" class="inline" novalidate><label class="field grow"><span>Host’s Google email</span><input id="h-email" type="email" inputmode="email" autocapitalize="none" autocomplete="off" required></label><button class="btn primary">Add host</button></form>
        <div id="h-err" class="error" role="alert" hidden></div>`;
    };
    const fail = (m) => { const er = dlg.querySelector('#h-err'); er.hidden = false; er.textContent = m; };
    dlg.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = normEmail(dlg.querySelector('#h-email').value);
      try {
        if (!EMAIL_RE.test(email)) return fail('Enter a valid Google email address.');
        if (emails().includes(email)) return fail('Already a host of this event.');
        const existing = people.find((p) => p.id === email);
        if (!existing) await ctx.store.put('access', email, { role: 'host', name: '', addedBy: u.email, addedAt: Date.now() });
        else if (existing.role !== 'admin' && existing.role !== 'host' && !existing.host) { const { id: _i, ...rest } = existing; await ctx.store.put('access', email, { ...rest, host: true }); }
        await ctx.store.put('eventHosts', eventId, { emails: [...emails(), email] });
        toast(`${email} is now a host`, 'ok'); paint();
      } catch (x) { fail(x.message); }
    });
    dlg.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-hrm]'); if (!b) return;
      const email = b.dataset.hrm;
      try {
        await ctx.store.put('eventHosts', eventId, { emails: emails().filter((m) => m !== email) });
        const stillHosts = ctx.eventHosts().some((h) => h.id !== eventId && (h.emails || []).includes(email));
        const person = people.find((p) => p.id === email);
        if (!stillHosts && person?.role === 'host') await ctx.store.remove('access', email);          // host-only person → no more access
        else if (!stillHosts && person?.host) { const { id: _i, host: _h, ...rest } = person; await ctx.store.put('access', email, rest); } // coach/judge stays, loses the host flag
        paint();
      } catch (x) { fail(x.message); }
    });
    dlg.hostsRefresh = paint;
    paint();
  }
  $('#a-ev').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#a-evn').value.trim(); if (!name) return;
    run(async () => {
      const first = ctx.events().length === 0;
      await ctx.store.put('events', ctx.store.newId('e'), { name, date: $('#a-evd').value || '', live: first, ...eventKind($('#a-eved').value), teamIds: [], createdAt: Date.now() });
      e.target.reset(); toast(`Event “${name}” added`, 'ok');
    });
  });
  $('#a-ur').addEventListener('change', render);
  $('#a-team').addEventListener('submit', (e) => {
    e.preventDefault();
    const er = $('#a-terr'); er.hidden = true;
    const number = parseInt($('#a-tn').value, 10), name = $('#a-tname').value.trim(), coachEmail = normEmail($('#a-tcoach').value);
    const bad = (m) => { er.hidden = false; er.textContent = m; };
    if (!(number > 0)) return bad('A team number is required.');
    if (!name) return bad('A team name is required.');
    if (!EMAIL_RE.test(coachEmail)) return bad('Enter the designated coach’s Google email address.');
    if (ctx.teams().some((t) => t.number === number)) return bad(`Team #${number} already exists.`);
    const edition = $('#a-ted').value; run(async () => { const res = await createTeam(ctx.store, u, { number, name, coachEmail, edition }); e.target.reset(); $('#a-tn').focus(); showTeamCreated(res, true); });
  });
  $('#a-bulkgo').addEventListener('click', () => run(async () => {
    const lines = $('#a-bulk').value.split('\n').map((l) => l.trim()).filter(Boolean);
    const made = [];
    for (const l of lines) {
      const m = l.match(/^(\d{1,6})\s*[,\t]\s*([^,\t]+?)\s*(?:[,\t]\s*(\S+@\S+))?$/); if (!m || !+m[1]) continue;
      if (ctx.teams().some((t) => t.number === +m[1]) || made.some((r) => r.number === +m[1])) continue;
      made.push(await createTeam(ctx.store, u, { number: +m[1], name: m[2].trim(), coachEmail: m[3] || '', edition: $('#a-ted').value }));
    }
    $('#a-bulk').value = '';
    if (made.length) { const dlg = modal(`<p>${made.length} team${made.length === 1 ? '' : 's'} added. Team passwords:</p><div class="table-scroll"><table class="data"><thead><tr><th>Team</th><th>Password</th><th>Coach</th></tr></thead><tbody>${made.map((r) => `<tr><td>#${esc(r.number)} ${esc(r.name)}</td><td><code>${esc(r.password)}</code></td><td>${esc(r.coach === 'added' ? r.coachEmail : r.coach === 'none' ? '—' : `${r.coachEmail} (not changed)`)}</td></tr>`).join('')}</tbody></table></div>`, { title: 'Teams created' }); void dlg; } else toast('No new teams to add', 'err');
  }));
  $('#a-user').addEventListener('submit', async (e) => {
    e.preventDefault();
    const er = $('#a-uerr'); er.hidden = true;
    const email = normEmail($('#a-ue').value), role = $('#a-ur').value;
    try {
      if (!EMAIL_RE.test(email)) throw new Error('Enter a valid Google email address.');
      const teamPart = ['coach', 'member'].includes(role);
      if (teamPart && !$('#a-ut').value) throw new Error('Pick the team (add the team first).');
      if (teamPart) {
        if (roster.some((r) => r.teamId === $('#a-ut').value && r.email === email)) throw new Error('That person is already on this team.');
        await addTeamPerson(ctx.store, u, $('#a-ut').value, email, role, $('#a-un').value.trim());
      } else {
        // never overwrite an existing account's role by accident — upgrade it instead
        const ex = people.find((p) => p.id === email);
        if (ex && role === 'host') { const { id: _i, ...rest } = ex; await ctx.store.put('access', email, ex.role === 'admin' ? rest : { ...rest, host: true }); }
        else if (ex && ex.role === 'admin') throw new Error(`${email} is already an admin.`);
        else await ctx.store.put('access', email, { role, name: $('#a-un').value.trim(), addedBy: u.email, addedAt: Date.now() });
      }
      e.target.reset(); toast(`${email} added as ${teamPart ? `${role} of ${teamName($('#a-ut').value || '')}`.replace(/ of $/, '') : ROLE_LABEL[role].toLowerCase()}`, 'ok');
    } catch (x) { er.hidden = false; er.textContent = x.message; }
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-evedsel]'); if (!sel) return;
    const ev = ctx.events().find((x) => x.id === sel.dataset.evedsel); if (!ev) return;
    const kind = eventKind(sel.value), next = kind.editions;
    const dropped = eventEditions(ev).filter((x) => !next.includes(x));
    const hasScores = dropped.length && ctx.scores().some((sc) => sc.eventId === ev.id && dropped.includes(editionOf(sc)));
    if (hasScores && !confirm(`This event already has ${dropped.map((x) => EDITIONS[x].label).join(' / ')} scores. They stay saved but won’t show on the leaderboard while that edition is off. Change anyway?`)) { sel.value = editionChoice(ev); return; }
    run(async () => { await ctx.store.patch('events', ev.id, kind); toast('Event editions updated', 'ok'); });
  });
  root.addEventListener('input', (e) => { if (e.target.matches('#a-qteams, #a-qreg, #a-qpeople')) render(); });
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if (d.teampw) openTeamPassword(ctx, d.teampw);
    if (d.teamed) { const cur = ctx.teams().find((x) => x.id === d.teamed); run(() => ctx.store.patch('teams', d.teamed, { edition: teamEdition(cur) === 'future' ? 'founders' : 'future' })); }
    if (d.delteam && confirm('Delete this team? Its official scores stay in the database but no longer show.')) run(async () => { const reg = regs.some((r) => r.id === d.delteam); await ctx.store.remove('teams', d.delteam); if (reg) await ctx.store.remove('registrations', d.delteam); });
    if (d.verify) run(async () => {
      const team = ctx.teams().find((x) => x.id === d.verify), rg = regs.find((r) => r.id === d.verify);
      await ctx.store.patch('teams', d.verify, { registered: false });
      let note = '';
      if (rg?.coachEmail && !roster.some((r) => r.teamId === d.verify && r.email === rg.coachEmail)) { try { await addTeamPerson(ctx.store, u, d.verify, rg.coachEmail, 'coach'); note = ` ${rg.coachEmail} can now sign in as its coach.`; } catch { note = ' (The coach couldn’t be added — add them under People.)'; } }
      toast(`#${team?.number} ${team?.name} is now an official team.${note}`, 'ok');
    });
    if (d.rename) { const cur = ctx.teams().find((x) => x.id === d.rename); const name = prompt('New team name', cur?.name || ''); if (name?.trim()) run(() => ctx.store.patch('teams', d.rename, { name: name.trim() })); }
    if (d.delscore && confirm('Delete this official score? The match can then be re-scored.')) run(() => ctx.store.remove('scores', d.delscore));
    if (d.rmp && confirm(`Remove ${d.rmp}? They will no longer be able to sign in.`)) run(async () => { for (const r of roster.filter((x) => x.email === d.rmp)) await ctx.store.remove('roster', r.id); await ctx.store.remove('access', d.rmp); });
    if (d.setrole) run(async () => { await ctx.store.patch('roster', d.setrole, { role: d.role }); toast(d.role === 'coach' ? 'Now a coach of this team' : 'Now a team member', 'ok'); });
    if (d.rmroster && confirm('Remove this person from the team? (Their account and other teams stay.)')) run(() => ctx.store.remove('roster', d.rmroster));
    if (d.delev && confirm('Delete this event? Its scores stay in the database but no longer show on the dashboard.')) run(async () => { await ctx.store.remove('events', d.delev); if (ctx.eventHosts().some((h) => h.id === d.delev)) await ctx.store.remove('eventHosts', d.delev); });
    if (d.evrename) { const cur = ctx.events().find((x) => x.id === d.evrename); const name = prompt('Event name', cur?.name || ''); if (name?.trim() && name.trim() !== cur?.name) run(async () => { await ctx.store.patch('events', d.evrename, { name: name.trim().slice(0, 80) }); toast('Event renamed', 'ok'); }); }
    if (d.evmanage) { try { localStorage.setItem(MANAGE_KEY, d.evmanage); } catch { /* ignore */ } ctx.go('#/event'); }
    if (d.evhosts) openHosts(d.evhosts);
    if (d.evlive) run(async () => { const ev = ctx.events().find((x) => x.id === d.evlive); await ctx.store.patch('events', d.evlive, { live: !ev?.live }); toast(ev?.live ? 'Event is no longer live' : 'Event is live (any number of events can be live at once)', 'ok'); });
    if (d.sig) run(async () => {
      const g = await ctx.store.get('signatures', d.sig);
      modal(g?.signature && g.signature.startsWith('data:') ? `<img class="sigimg" src="${g.signature}" alt="Team signature">` : '<p class="empty">No drawn signature on file (demo seed data).</p>', { title: 'Team signature' });
    });
  });
  $('#a-csv').addEventListener('click', () => {
    const cols = [...MISSIONS, ...FUTURE_MISSIONS];
    const head = ['event', 'edition', 'team_number', 'team_name', 'match', 'total', 'gp', 'table', 'referee', 'referee_email', 'submitted_at', ...cols.map((m) => m.id)];
    const rows = ctx.scores().slice().sort((a, b) => (a.eventId || '').localeCompare(b.eventId || '') || a.number - b.number || a.round - b.round).map((s) => [
      evName(s.eventId), editionOf(s), s.number, s.name, s.round, s.total, s.gp, s.table, s.judgeName, s.judgeEmail || '', new Date(s.createdAt).toISOString(),
      ...cols.map((m) => s.result.missions.find((x) => x.id === m.id)?.points ?? '')]);
    download('glowboard-scores.csv', [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n'));
  });
  $('#a-reset')?.addEventListener('click', () => { if (confirm('Replace ALL demo data with fresh sample data?')) run(() => ctx.store.resetDemo()); });
  const unsub = ctx.store.subscribe('access', (r) => { people = r; render(); });
  const unsubRoster = ctx.store.subscribe('roster', (r) => { roster = r; render(); });
  const unsubRegs = ctx.store.subscribe('registrations', (r) => { regs = r; render(); });
  return { update: () => { render(); document.querySelector('dialog[open]')?.hostsRefresh?.(); }, destroy: () => { unsub(); unsubRoster(); unsubRegs(); } };
}

// ───────────────────────────── Public schedule ─────────────────────────────
const teamLabel = (t) => (t ? `#${t.number} ${t.name}` : '—');
function scheduleTableHTML(sched, teams, q = '') {
  const byId = Object.fromEntries(teams.map((t) => [t.id, t]));
  const T = sched.config?.tables || 1;
  const hit = (t) => q && t && `${t.number} ${t.name}`.toLowerCase().includes(q);
  return groupSchedule(sched.rows).map((g) => `
    <h3>Round ${g.round}</h3>
    <div class="table-scroll"><table class="data sched"><thead><tr><th>Time</th>${Array.from({ length: T }, (_, i) => `<th>Table ${tableLabel(i + 1, T)}</th>`).join('')}</tr></thead><tbody>
      ${g.slots.map((sl) => `<tr><th scope="row">${esc(sl.time)}</th>${Array.from({ length: T }, (_, i) => {
        const t = byId[sl.tables[i + 1]];
        return `<td class="${hit(t) ? 'hit' : ''}">${t ? `<b>#${esc(t.number)}</b> ${esc(t.name)}` : '<span class="muted">—</span>'}</td>`;
      }).join('')}</tr>`).join('')}
    </tbody></table></div>`).join('');
}

export function scheduleView(root, ctx) {
  root.innerHTML = `<h1 class="page-title">Match schedule</h1>
    <div class="toolbar"><div class="evchips" id="s-ev" role="radiogroup" aria-label="Event"></div>
      <label class="search"><span class="sr">Find a team</span><input id="s-q" type="search" placeholder="Find a team or number…" autocomplete="off"></label><button type="button" class="btn" id="s-print">🖨️ Print schedule</button></div>
    <section class="card"><div id="s-mine"></div><div id="s-body"></div></section>`;
  const $ = (x) => root.querySelector(x);
  let q = '';
  $('#s-q').addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); render(); });
  $('#s-ev').addEventListener('click', (e) => { const b = e.target.closest('[data-ev]'); if (!b) return; try { localStorage.setItem(EV_KEY, b.dataset.ev); } catch { /* ignore */ } render(); });
  $('#s-print').addEventListener('click', () => window.print());
  function render() {
    const events = ctx.events(), ev = pickEvent(events);
    const sel = $('#s-ev');
    sel.hidden = events.length < 2;
    sel.innerHTML = evChips(events, ev?.id);
    $('#s-print').hidden = !ev?.schedule?.rows?.length;
    const sched = ev?.schedule;
    if (!sched?.rows?.length) { $('#s-mine').innerHTML = ''; $('#s-body').innerHTML = `<p class="empty">${ev ? 'The schedule for this event hasn’t been published yet.' : 'No events yet.'}</p>`; return; }
    const teams = ctx.teams();
    const matches = q ? teams.filter((t) => `${t.number} ${t.name}`.toLowerCase().includes(q)) : [];
    $('#s-mine').innerHTML = matches.length === 1
      ? `<p class="mine"><b>${esc(teamLabel(matches[0]))}</b> plays: ${sched.rows.filter((r) => r.teamId === matches[0].id).sort((a, b) => a.slot - b.slot).map((r) => `<span class="chip">R${r.round} · ${esc(r.time)} · table ${esc(r.table)}</span>`).join(' ')}</p>` : '';
    $('#s-body').innerHTML = `<p class="muted small">${esc(ev.name)} · ${sched.config.rounds} rounds · ${sched.config.tables} tables · ${sched.stats?.teams ?? ''} teams · finishes about ${esc(sched.stats?.endsAt || '')}</p>` + scheduleTableHTML(sched, teams, q);
  }
  render();
  return { update: render };
}

// ───────────────────────────── Event management (hosts + admins) ─────────────────────────────
export function eventView(root, ctx) {
  const u = ctx.user();
  if (!u) return gate(root, 'Event hosts sign in to manage their event.', ctx);
  if (!(u.role === 'admin' || u.host)) { root.innerHTML = '<section class="card narrow"><h1>Hosts only</h1><p class="muted">Event pages are for event hosts and admins.</p></section>'; return {}; }
  root.innerHTML = '<h1 class="page-title">Event</h1><div id="ev"></div>';
  const host = root.querySelector('#ev');
  let selId = null, pickKey = '', editing = false, draft = null, seed = 1, cfgIn = null, people = [], regs = [], refs = [], refsFor = '';
  try { selId = localStorage.getItem(MANAGE_KEY); } catch { /* ignore */ }
  const run = async (fn) => { try { await fn(); } catch (x) { toast(x.message, 'err'); } };
  const mine = () => hostedEvents(u, ctx.events(), ctx.eventHosts()).sort((a, b) => (b.live - a.live) || (b.createdAt || 0) - (a.createdAt || 0));
  const cur = () => { const list = mine(); return list.find((e) => e.id === selId) || list[0] || null; };

  const newEventForm = (u) => (u.role === 'admin' ? `<section class="card"><h2>Add an event</h2>
        <form id="e-newev" class="inline"><label class="field grow"><span>Event name</span><input id="e-nevn" maxlength="80" required></label>
          <label class="field"><span>Editions</span><select id="e-neved">${EVENT_EDITION_CHOICES.map((c) => `<option value="${c.v}">${c.label}</option>`).join('')}</select></label><label class="field"><span>Date</span><input id="e-nevd" type="date"></label><button class="btn primary">Add event</button></form></section>` : '');
  function draw() {
    const list = mine(), ev = cur();
    if (!ev) { host.innerHTML = newEventForm(u) + `<section class="card narrow"><h2>No events yet</h2><p class="muted">${u.role === 'admin' ? 'Add one above.' : 'An admin needs to assign you to an event. Ask them to add your Google account under Events → Hosts.'}</p></section>`; return; }
    const teams = ctx.teams().slice().sort((a, b) => a.number - b.number);
    if (pickKey !== ev.id) { pickKey = ev.id; draft = null; cfgIn = null; seed = 1; }
    if (refsFor !== ev.id) { refsFor = ev.id; refs = []; setTimeout(loadRefs, 0); }
    const cfg = cfgIn || ev.schedule?.config || SCHEDULE_DEFAULTS;
    const shown = draft || ev.schedule || null;
    const evTeams = eventTeams(ev, teams);
    host.innerHTML = `
      ${newEventForm(u)}
      ${list.length > 1 ? `<div class="evchips" id="e-sel" role="radiogroup" aria-label="Event">${evChips(list, ev.id)}</div>` : ''}
      <h2 class="evtitle">${esc(ev.name)}${ev.test ? ' <span class="badge">test event</span>' : ''} ${u.role === 'admin' ? '<button class="btn ghost small" id="e-rename" type="button">Rename</button>' : ''}</h2>
      <section class="card"><h2>Teams at this event <small id="e-teamcount">(${evTeams.length})</small></h2>
        <p class="muted small">Only the teams you add here play in this event. A team number that already exists is the same team — it is added, not copied.</p>
        <form id="e-team" class="grid-user" novalidate><label class="field"><span>Number <small>(required)</small></span><input id="e-tn" inputmode="numeric" pattern="[0-9]*" maxlength="6" required></label>
          <label class="field"><span>Team name <small>(new teams)</small></span><input id="e-tname" maxlength="60"></label>
          ${eventEditions(ev).length > 1 ? `<label class="field"><span>Edition <small>(new teams)</small></span><select id="e-ted">${editionOptions(eventEditions(ev), eventEditions(ev)[0])}</select></label>` : ''}
          <label class="field"><span>Designated coach’s Google email <small>(new teams)</small></span><input id="e-tcoach" type="email" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="off"></label><button class="btn primary">Add team</button></form>
        <div id="e-terr" class="error" role="alert" hidden></div>
        <details class="bulk" open><summary>Bulk add (paste “number, name, coach@gmail.com” per line — coach optional)</summary><textarea id="e-bulk" aria-label="Teams to add, one per line" rows="4" placeholder="4201, Robo Rangers, coach@gmail.com&#10;5530, Byte Me"></textarea><button class="btn ghost" id="e-bulkgo" type="button">Add all</button></details>
        ${Array.isArray(ev.teamIds) ? '' : '<p class="muted small">This is an older event that still shows every team. Adding a team (or this button) switches it to a team list you control. <button class="btn ghost small" id="e-legacy" type="button">Switch to a team list</button></p>'}
        <ul class="admin-list" id="e-teamlist">${teamListHTML(ev, evTeams)}</ul>
        <h3>Registered by the public</h3>
        <p class="muted small">Teams that signed up themselves are unofficial. Adding one to this event verifies it and makes it an official team.</p>
        <ul class="admin-list" id="e-pubreg">${pubRegHTML(ev)}</ul></section>
      ${ev.test ? `<section class="card"><h2>Test tools</h2><p class="muted small">This is a test event: make teams and scores without scoring by hand.</p>
        <div class="row-actions"><button class="btn" id="t-teams" type="button">Add 12 demo teams</button><button class="btn" id="t-scores" type="button">Generate random scores</button><button class="btn ghost danger" id="t-clear" type="button">Clear all scores</button></div></section>` : ''}
      <section class="card"><h2>Referees</h2>
        <p class="muted small">Referees can enter scores for this event.</p>
        <form id="e-ref" class="grid-user" novalidate><label class="field"><span>Google email</span><input id="r-email" type="email" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="off" required></label>
          <label class="field"><span>Name <small>(optional)</small></span><input id="r-name" maxlength="40"></label><button class="btn primary">Add referee</button></form>
        <div id="r-err" class="error" role="alert" hidden></div>
        <ul class="admin-list" id="e-reflist">${refsHTML()}</ul></section>
      <section class="card"><h2>Match schedule</h2>
        <p class="muted small">Builds a schedule for ${evTeams.length} team${evTeams.length === 1 ? '' : 's'}.</p>
        <form id="e-cfg" class="sched-form" novalidate>
          <label class="field"><span>Rounds</span><input id="c-rounds" type="number" inputmode="numeric" min="${LIMITS.rounds[0]}" max="${LIMITS.rounds[1]}" value="${cfg.rounds}"></label>
          <label class="field"><span>Tables</span><input id="c-tables" type="number" inputmode="numeric" min="${LIMITS.tables[0]}" max="${LIMITS.tables[1]}" value="${cfg.tables}"></label>
          <label class="field"><span>First match</span><input id="c-start" type="time" value="${esc(cfg.start)}"></label>
          <label class="field"><span>Minutes per match</span><input id="c-interval" type="number" inputmode="numeric" min="${LIMITS.interval[0]}" max="${LIMITS.interval[1]}" value="${cfg.interval}"></label>
          <label class="field"><span>Break between rounds (min)</span><input id="c-break" type="number" inputmode="numeric" min="${LIMITS.breakMin[0]}" max="${LIMITS.breakMin[1]}" value="${cfg.breakMin}"></label>
          <div class="row-actions"><button class="btn primary" id="e-gen" type="submit">${draft ? 'Shuffle again' : 'Generate schedule'}</button></div></form>
        <div id="e-sched">${shown?.rows?.length ? schedBlock(shown, ev, evTeams) : '<p class="empty">No schedule yet — set the options above and generate one.</p>'}</div></section>
      <section class="card"><h2>Official scores</h2>
        <p class="muted small">Delete a score so the match can be scored again.</p>
        <ul class="admin-list" id="e-scores">${scoresHTML(ev)}</ul></section>`;
  }
  const pubRegHTML = (ev) => {
    const eds = eventEditions(ev), inEv = Array.isArray(ev.teamIds) ? ev.teamIds : [];
    const list = ctx.teams().filter((t) => t.registered && eds.includes(teamEdition(t)) && !inEv.includes(t.id)).sort((a, b) => a.number - b.number);
    return list.map((t) => `<li><span><b>#${esc(t.number)}</b> ${esc(t.name)} <span class="badge ed-${teamEdition(t)}">${EDITIONS[teamEdition(t)].label}</span> <span class="badge">Unofficial</span><small class="block">${esc(regs.find((r) => r.id === t.id)?.coachEmail || '')}</small></span><button class="btn small primary" data-pubadd="${esc(t.id)}" aria-label="Add ${esc(t.name)} to this event">Add to event</button></li>`).join('') || '<li class="empty">No unverified public registrations for this event’s editions.</li>';
  };
  const teamListHTML = (ev, evTeams) => evTeams.slice().sort((a, b) => a.number - b.number).map((t) => `<li><span><b>#${esc(t.number)}</b> ${esc(t.name)} <span class="badge ed-${teamEdition(t)}">${EDITIONS[teamEdition(t)].label}</span></span>${Array.isArray(ev.teamIds) ? `<button class="btn ghost small danger" data-rmteam="${esc(t.id)}" aria-label="Remove team ${esc(t.number)} from this event">Remove</button>` : ''}</li>`).join('') || '<li class="empty">No teams yet — add some above.</li>';
  // An older event with no team list keeps the teams it shows today when its first team is added.
  // Adding a publicly registered team to an event is what makes it official: the host/admin vouches for it.
  const addToEvent = async (ev, ids) => {
    for (const id of ids) if (ctx.teams().find((t) => t.id === id)?.registered) await ctx.store.patch('teams', id, { registered: false });
    const base = Array.isArray(ev.teamIds) ? ev.teamIds : eventTeams(ev, ctx.teams()).map((t) => t.id); await ctx.store.patch('events', ev.id, { teamIds: [...new Set([...base, ...ids])] });
  };
  // Refresh just the lists (not the forms), so typing / Enter-to-submit never loses focus or half-typed input.
  function refreshLists() {
    const ev = cur(); if (!ev) return;
    const teams = ctx.teams().slice().sort((a, b) => a.number - b.number);
    const c = host.querySelector('#e-teamlist'); if (c) c.innerHTML = teamListHTML(ev, eventTeams(ev, teams));
    const pr = host.querySelector('#e-pubreg'); if (pr) pr.innerHTML = pubRegHTML(ev);
    const r = host.querySelector('#e-reflist'); if (r) r.innerHTML = refsHTML();
    const sl = host.querySelector('#e-scores'); if (sl) sl.innerHTML = scoresHTML(ev);
    const h = host.querySelector('#e-teamcount'); if (h) h.textContent = `(${eventTeams(ev, ctx.teams()).length})`;
  }
  function scoresHTML(ev) {
    const rows = ctx.scores().filter((x) => x.eventId === ev.id).sort((x, y) => x.number - y.number || x.round - y.round);
    return rows.map((x) => `<li><span><b>#${esc(x.number)} ${esc(x.name)}</b> · match ${x.round} · <b>${x.total}</b> pts<small class="block">${x.table ? `table ${esc(x.table)} · ` : ''}Refereed by ${esc(x.judgeName || 'unknown')}${x.judgeEmail ? ` (${esc(x.judgeEmail)})` : ''}</small></span>
      <button class="btn ghost small danger" data-delscore="${esc(x.id)}" aria-label="Delete score for ${esc(x.name)} match ${x.round}">Delete</button></li>`).join('') || '<li class="empty">No scores yet.</li>';
  }
  function refsHTML() {
    return refs.map((email) => { const p = people.find((x) => x.id === email); return `<li><span><b>${esc(p?.name || email.split('@')[0])}</b><small class="block">${esc(email)}${p && p.role !== 'judge' ? ` · also ${esc(ROLE_LABEL[p.role].toLowerCase())}` : ''}</small></span>
      <button class="btn ghost small danger" data-rmref="${esc(email)}" aria-label="Remove referee ${esc(email)}">Remove</button></li>`; }).join('') || '<li class="empty">No referees added for this event yet.</li>';
  }
  async function loadRefs() { const ev = cur(); if (!ev) return; try { refs = (await ctx.store.get('eventJudges', ev.id))?.emails || []; } catch { refs = []; } const l = host.querySelector('#e-reflist'); if (l) l.innerHTML = refsHTML(); }
  function editorHTML(sch, evTeams) {
    const T = sch.config.tables, opts = (sel) => `<option value="">—</option>${evTeams.slice().sort((a, b) => a.number - b.number).map((t) => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>#${esc(t.number)} ${esc(t.name)}</option>`).join('')}`;
    return groupSchedule(sch.rows).map((g) => `<h3>Round ${g.round}</h3><div class="table-scroll"><table class="data sched"><thead><tr><th>Time</th>${Array.from({ length: T }, (_, i) => `<th>Table ${tableLabel(i + 1, T)}</th>`).join('')}</tr></thead><tbody>
      ${g.slots.map((sl) => `<tr><th scope="row"><input type="time" class="sched-time" data-slottime="${sl.slot}" value="${esc(sl.time)}" aria-label="Round ${g.round} slot ${sl.slot} time"></th>${Array.from({ length: T }, (_, i) => `<td><select data-cell="${sl.slot}|${i + 1}" aria-label="Round ${g.round} ${esc(sl.time)} table ${tableLabel(i + 1, T)}">${opts(sl.tables[i + 1])}</select></td>`).join('')}</tr>`).join('')}</tbody></table></div>`).join('');
  }
  function schedBlock(sch, ev, evTeams) {
    const st = sch.stats || {};
    const warn = st.minGap != null && st.minGap < 2 && st.slotsPerRound >= 2;
    const issues = editing ? scheduleIssues(sch.rows, sch.config) : [];
    return `<div class="sched-meta"><b>${draft ? 'Preview (not published)' : 'Published schedule'}</b> · ${st.teams} teams · ${st.slotsPerRound} slot${st.slotsPerRound === 1 ? '' : 's'} per round · ${sch.config.rounds} rounds · ends about ${esc(st.endsAt || '')}
        ${st.minGap != null && Number.isFinite(st.minGap) ? ` · shortest rest between a team’s matches: ${st.minGap - 1} slot${st.minGap - 1 === 1 ? '' : 's'}` : ''}${warn ? ' <span class="badge warnb">tight</span>' : ''}</div>
      <div class="row-actions">
        ${draft ? '<button class="btn primary" id="e-save" type="button">Publish schedule</button>' : ''}
        <button class="btn ${editing ? 'primary' : 'ghost'}" id="e-edit" type="button">${editing ? 'Done editing' : '✏️ Edit by hand'}</button>
        <button class="btn ghost" id="e-print" type="button">🖨️ Print</button>
        <button class="btn ghost" id="e-csv" type="button">Download CSV</button>
        <button class="btn ghost" id="e-copy" type="button">Copy for Google Sheets</button>
        ${!draft && ev.schedule ? '<button class="btn ghost danger" id="e-clear" type="button">Unpublish schedule</button>' : ''}</div>
      ${editing ? `<p class="muted small">Pick a team for any table, or edit a row’s start time. Changes are a preview until you press Publish schedule.</p>${issues.length ? `<ul class="issues">${issues.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '<p class="muted small">✓ Every team plays each round once.</p>'}${editorHTML(sch, evTeams)}` : scheduleTableHTML(sch, evTeams)}`;
  }
  const readCfg = () => clampConfig({ rounds: root.querySelector('#c-rounds').value, tables: root.querySelector('#c-tables').value, start: root.querySelector('#c-start').value, interval: root.querySelector('#c-interval').value, breakMin: root.querySelector('#c-break').value });
  const exportTable = () => { const ev = cur(); return scheduleTable(draft || ev.schedule, eventTeams(ev, ctx.teams()), ev.name); };


  host.addEventListener('change', (e) => {
    const st = e.target.dataset?.slottime;
    if (st && draft && e.target.value) {
      const slot = Number(st);
      for (const r of draft.rows) if (r.slot === slot) r.time = e.target.value;
      const box = host.querySelector('#e-sched'); const ev = cur(); if (box) box.innerHTML = schedBlock(draft, ev, eventTeams(ev, ctx.teams()));
      return;
    }
    const c = e.target.dataset?.cell; if (!c || !draft) return;
    const [slot, tableNo] = c.split('|').map(Number), T = draft.config.tables;
    const row = draft.rows.find((r) => r.slot === slot && r.tableNo === tableNo);
    const sib = draft.rows.find((r) => r.slot === slot);
    if (!e.target.value) draft.rows = draft.rows.filter((r) => r !== row);
    else if (row) row.teamId = e.target.value;
    else if (sib) draft.rows.push({ round: sib.round, slot, time: sib.time, table: tableLabel(tableNo, T), tableNo, teamId: e.target.value });
    draft.rows.sort((a, b) => a.slot - b.slot || a.tableNo - b.tableNo);
    draft.stats = restat(draft.rows, draft.config);
    const box = host.querySelector('#e-sched'); const ev = cur(); if (box) box.innerHTML = schedBlock(draft, ev, eventTeams(ev, ctx.teams()));
  });
  host.addEventListener('submit', (e) => {
    e.preventDefault();
    const ev = cur();
    if (e.target.id === 'e-newev') {
      const name = host.querySelector('#e-nevn').value.trim(); if (!name) return;
      run(async () => {
        const id = ctx.store.newId('e');
        await ctx.store.put('events', id, { name, date: host.querySelector('#e-nevd').value || '', live: ctx.events().length === 0, ...eventKind(host.querySelector('#e-neved').value), teamIds: [], createdAt: Date.now() });
        selId = id; pickKey = ''; try { localStorage.setItem(MANAGE_KEY, id); } catch { /* ignore */ }
        toast(`Event “${name}” added`, 'ok'); draw();
      });
      return;
    }
    if (e.target.id === 'e-team') {
      const er = host.querySelector('#e-terr'); er.hidden = true;
      const number = parseInt(host.querySelector('#e-tn').value, 10), name = host.querySelector('#e-tname').value.trim(), coachEmail = normEmail(host.querySelector('#e-tcoach').value);
      const bad = (m) => { er.hidden = false; er.textContent = m; };
      if (!(number > 0)) return bad('A team number is required.');
      const existing = ctx.teams().find((t) => t.number === number);
      if (existing) { // the number IS the team: reuse it, whatever name or coach is typed
        return run(async () => { await addToEvent(ev, [existing.id]); e.target.reset(); toast(`Team #${number} ${existing.name} added to ${ev.name}`, 'ok'); });
      }
      if (!name) return bad('A team name is required for a new team.');
      if (!EMAIL_RE.test(coachEmail)) return bad('Enter the designated coach’s Google email address.');
      run(async () => {
        const res = await createTeam(ctx.store, u, { number, name, coachEmail, edition: host.querySelector('#e-ted')?.value || eventEditions(ev)[0] });
        await addToEvent(ev, [res.id]);
        e.target.reset(); host.querySelector('#e-tn').focus(); showTeamCreated(res, false);
      });
    }
    if (e.target.id === 'e-ref') {
      const er = host.querySelector('#r-err'); er.hidden = true;
      const email = normEmail(host.querySelector('#r-email').value);
      const bad = (m) => { er.hidden = false; er.textContent = m; };
      if (!EMAIL_RE.test(email)) return bad('Enter a valid Google email address.');
      if (refs.includes(email)) return bad('Already a referee of this event.');
      (async () => {
        // Someone new needs an account to sign in; people who already have one just get added to this event's list.
        const known = u.role === 'admin' && people.some((p) => p.id === email);
        if (!known) { try { await ctx.store.put('access', email, { role: 'judge', name: host.querySelector('#r-name').value.trim(), addedBy: u.email, addedAt: Date.now(), eventIds: [ev.id] }); } catch { /* already has an account — fine */ } }
        await ctx.store.put('eventJudges', ev.id, { emails: [...new Set([...refs, email])] });
        refs = [...new Set([...refs, email])]; e.target.reset(); toast(`${email} can now score ${ev.name}`, 'ok'); loadRefs();
      })().catch((x) => bad(x.message));
    }
    if (e.target.id === 'e-cfg') {
      cfgIn = readCfg();
      const ids = eventTeams(ev, ctx.teams()).map((t) => t.id);
      if (!ids.length) return toast('Add or tick some teams first.', 'err');
      seed = Math.floor(Math.random() * 1e9) + 1; editing = false; // a fresh random shuffle every time
      draft = generateSchedule(ids, cfgIn, seed);
      draw();
    }
  });
  host.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const ev = cur();
    if (b.dataset.rmref && confirm(`Remove ${b.dataset.rmref} as a referee of this event? (Any other role they have stays.)`)) run(async () => {
      const email = b.dataset.rmref;
      await ctx.store.put('eventJudges', ev.id, { emails: refs.filter((m) => m !== email) });
      refs = refs.filter((m) => m !== email);
      // a referee-only account this person was created for goes away once they referee nothing you can see
      const p = people.find((x) => x.id === email);
      if (p?.role === 'judge' && p.eventIds?.length === 1 && p.eventIds[0] === ev.id) { try { await ctx.store.remove('access', email); } catch { /* not allowed / already gone */ } }
      loadRefs();
    });
    if (b.closest('#e-sel') && b.dataset.ev) { selId = b.dataset.ev; try { localStorage.setItem(MANAGE_KEY, selId); } catch { /* ignore */ } pickKey = ''; draw(); return; }
    if (b.id === 'e-rename') { const name = prompt('Event name', ev.name); if (name?.trim() && name.trim() !== ev.name) run(async () => { await ctx.store.patch('events', ev.id, { name: name.trim().slice(0, 80) }); toast('Event renamed', 'ok'); draw(); }); }
    if (b.dataset.rmteam) run(async () => { await ctx.store.patch('events', ev.id, { teamIds: (ev.teamIds || []).filter((x) => x !== b.dataset.rmteam) }); draft = null; draw(); });
    if (b.dataset.pubadd) run(async () => { const t = ctx.teams().find((x) => x.id === b.dataset.pubadd); await addToEvent(ev, [b.dataset.pubadd]); toast(`#${t?.number} ${t?.name} verified and added to ${ev.name}`, 'ok'); });
    if (b.id === 'e-legacy') run(async () => { await ctx.store.patch('events', ev.id, { teamIds: eventTeams(ev, ctx.teams()).map((t) => t.id) }); draw(); });
    if (b.id === 'e-bulkgo') run(async () => {
      const lines = host.querySelector('#e-bulk').value.split('\n').map((l) => l.trim()).filter(Boolean);
      const made = [], joined = [], seen = new Set();
      for (const l of lines) {
        const m = l.match(/^(\d{1,6})\s*(?:[,\t]\s*([^,\t]*?)\s*(?:[,\t]\s*(\S+@\S+))?)?$/); if (!m || !+m[1] || seen.has(+m[1])) continue;
        seen.add(+m[1]);
        const existing = ctx.teams().find((t) => t.number === +m[1]);
        if (existing) { joined.push(existing.id); continue; } // same number = same team
        if (!m[2]) continue; // a new team needs a name
        made.push(await createTeam(ctx.store, u, { number: +m[1], name: m[2].trim(), coachEmail: m[3] || '', edition: host.querySelector('#e-ted')?.value || eventEditions(ev)[0] }));
      }
      const ids = [...joined, ...made.map((r) => r.id)];
      if (ids.length) await addToEvent(ev, ids);
      host.querySelector('#e-bulk').value = '';
      if (made.length) modal(`<p>${made.length} new team${made.length === 1 ? '' : 's'} created${joined.length ? `; ${joined.length} existing team${joined.length === 1 ? '' : 's'} added by number` : ''}. Team passwords:</p><div class="table-scroll"><table class="data"><thead><tr><th>Team</th><th>Password</th><th>Coach</th></tr></thead><tbody>${made.map((r) => `<tr><td>#${esc(r.number)} ${esc(r.name)}</td><td><code>${esc(r.password)}</code></td><td>${esc(r.coach === 'added' ? r.coachEmail : r.coach === 'none' ? '—' : `${r.coachEmail} (not changed)`)}</td></tr>`).join('')}</tbody></table></div>`, { title: 'Teams created' });
      else if (joined.length) toast(`${joined.length} existing team${joined.length === 1 ? '' : 's'} added by number`, 'ok'); else toast('No teams to add — each line needs a number (and a name for a new team)', 'err');
    });
    if (b.dataset.delscore && confirm('Delete this official score? The match can then be scored again.')) run(async () => { await ctx.store.remove('scores', b.dataset.delscore); toast('Score deleted', 'ok'); });
    if (b.id === 'e-edit') {
      if (!editing) { draft = draft || JSON.parse(JSON.stringify(ev.schedule)); editing = true; } else editing = false;
      draw(); return;
    }
    if (b.id === 'e-print') { document.body.classList.add('print-sched'); window.print(); setTimeout(() => document.body.classList.remove('print-sched'), 500); }
    if (b.id === 't-teams') run(async () => {
      const ids = [];
      for (let i = 1; i <= 12; i++) {
        const number = 9000 + i, ed = eventEditions(ev)[i % eventEditions(ev).length];
        const ex = ctx.teams().find((t) => t.number === number);
        ids.push(ex ? ex.id : (await createTeam(ctx.store, u, { number, name: `Test Team ${i}`, coachEmail: '', edition: ed })).id);
      }
      await addToEvent(ev, ids); toast('12 demo teams added', 'ok');
    });
    if (b.id === 't-scores') run(async () => {
      const rand = Math.random, made = [];
      const existing = new Set(ctx.scores().filter((x) => x.eventId === ev.id).map((x) => x.id));
      for (const t of eventTeams(ev, ctx.teams())) {
        const ed = teamEdition(t), skill = 0.25 + rand() * 0.6;
        for (let round = 1; round <= MATCHES_PER_TEAM; round++) {
          if (existing.has(scoreId(ev.id, t.id, round))) continue;
          const res = scoreAll(randomState(ed, rand, Math.min(0.95, skill + (rand() - 0.5) * 0.2)), ed);
          const row = ev.schedule?.rows?.find((r) => r.teamId === t.id && r.round === round);
          await ctx.store.submitScore({ eventId: ev.id, eventName: ev.name, teamId: t.id, number: t.number, name: t.name, round, total: res.total, gp: res.gp, edition: ed, state: res.state, result: slim(res), judgeUid: u.uid, judgeName: `${u.name} (test)`, judgeEmail: u.email || '', table: row ? String(row.table) : '', createdAt: Date.now() }, TEST_SIGNATURE);
          made.push(1);
        }
      }
      toast(made.length ? `${made.length} random scores generated` : 'Every match already has a score', 'ok');
    });
    if (b.id === 't-clear' && confirm('Delete every score in this test event?')) run(async () => { for (const x of ctx.scores().filter((y) => y.eventId === ev.id)) await ctx.store.remove('scores', x.id); toast('Scores cleared', 'ok'); });
    if (b.id === 'e-save') run(async () => { await ctx.store.patch('events', ev.id, { schedule: { ...draft, generatedAt: Date.now(), generatedBy: u.email } }); draft = null; editing = false; draw(); toast('Schedule published — it’s now on the Schedule page', 'ok'); });
    if (b.id === 'e-clear' && confirm('Unpublish the schedule? It will disappear from the Schedule page.')) run(async () => { await ctx.store.patch('events', ev.id, { schedule: null }); draw(); });
    if (b.id === 'e-csv') downloadCSV(`${ev.name.replace(/\W+/g, '-').toLowerCase()}-schedule.csv`, exportTable());
    if (b.id === 'e-copy') run(async () => { toast((await copyForSheets(exportTable())) ? 'Copied — paste into Google Sheets (Ctrl+V)' : 'Couldn’t copy; use the CSV download', 'ok'); });
  });
  draw();
  const unsubRegs = ctx.store.subscribe('registrations', (r) => { regs = r; refreshLists(); });
  const unsubPeople = ctx.store.subscribe('access', (r) => { people = r; const ev = cur(); const l = host.querySelector('#e-reflist'); if (l && ev) l.innerHTML = refsHTML(ev); });
  return { update: () => { if (host.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return refreshLists(); draw(); }, destroy: () => { unsubPeople(); unsubRegs(); } };
}
