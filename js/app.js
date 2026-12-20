import { createStore } from './store.js';
import { timerView } from './timer.js';
import { helpView } from './help.js';
import { sampleView } from './sample.js';
import { resourcesView } from './resources.js';
import { homeView, sectionOf, SECTIONS } from './home.js';
import { plannerView } from './planner.js';
import { dashboardView, toolView, loginView, judgeView, teamView, adminView, scheduleView, eventView, promptDefaultPasswords } from './views.js';
import { hasRole, scoringEvents, canScore, ROLE_LABEL } from './store.js';
import { esc, toast, applyTheme, toggleTheme, modal } from './ui.js';
import { initI18n, LANGS, lang, setLang } from './i18n.js';
const i18nReady = initI18n().catch(() => {});
import { SEASON } from './missions.js';

// roles: names of roles, or pseudo-roles: 'host' = host of ≥1 event (a modifier, so coaches/judges can be hosts too),
// 'team' = on at least one team, 'signedin' = anyone signed in.
const ROUTES = {
  '': { view: homeView, label: 'Home', icon: '🏠', roles: null },
  practice: { view: (el, c) => homeView(el, c, { section: 'practice' }), label: 'Practice', icon: SECTIONS.practice.icon, roles: null },
  matchday: { view: (el, c) => homeView(el, c, { section: 'matchday' }), label: 'Match day', icon: SECTIONS.matchday.icon, roles: null },
  learn: { view: (el, c) => homeView(el, c, { section: 'learn' }), label: 'Learn', icon: SECTIONS.learn.icon, roles: null },
  scores: { view: dashboardView, label: 'Standings', roles: null },
  schedule: { view: scheduleView, label: 'Schedule', roles: null },
  planner: { view: plannerView, label: 'Run planner', roles: null },
  tool: { view: toolView, label: 'Scoring tool', roles: null },
  timer: { view: timerView, label: 'Timer', roles: null },
  judge: { view: judgeView, label: 'Referee', roles: ['scorer'] },
  team: { view: teamView, label: 'Teams', roles: ['signedin'] },
  event: { view: eventView, label: 'Event', roles: ['host', 'admin'] },
  admin: { view: adminView, label: 'Admin', roles: ['admin'] },
  sample: { view: sampleView, label: 'Sample team', roles: null },
  resources: { view: resourcesView, label: 'Resources', roles: null },
  help: { view: helpView, label: 'Help', roles: null },
  login: { view: loginView, label: 'Sign in', roles: null },
};
// The menu: Home plus the three things people come to do. Every page belongs to one of them.
const NAV = ['', 'practice', 'matchday', 'learn'];
const scorer = (u) => canScore(u, scoringEvents(u, data.events, data.eventHosts, data.eventJudges));

const main = document.getElementById('main');
// Live lists (teams, events, scores) refresh once a minute and only while a page that shows them is open. Every page gets
// teams and events once; the live pages poll all three; the Teams page loads the official scores once and then leaves them alone.
const LIVE = new Set(['', 'matchday', 'scores', 'schedule', 'judge', 'event', 'admin']);
const SCORES_ONCE = new Set(['team', 'practice', 'learn']);
let watching = {};
function syncWatches(key) {
  const live = LIVE.has(key);
  const want = { teams: live ? 'live' : 'once', events: live ? 'live' : 'once', scores: live ? 'live' : SCORES_ONCE.has(key) ? 'once' : null };
  for (const col of ['teams', 'events', 'scores']) {
    const w = watching[col];
    if (w && w.mode === want[col] && want[col] === 'live') continue; // already polling
    w?.stop(); delete watching[col];
    if (!want[col]) continue;
    watching[col] = { mode: want[col], stop: store.watch(col, (r) => { data[col] = r; refresh(); }, { once: want[col] === 'once' }) };
  }
}
let store, data = { teams: [], scores: [], events: [], eventHosts: [], eventJudges: [] }, current = null, ctx;

async function boot() {
  await i18nReady;
  document.getElementById('langcode').textContent = lang().toUpperCase();
  document.getElementById('langbtn').addEventListener('click', () => {
    const d = modal(`<div class="langs" role="list">${LANGS.map((l) => `<button type="button" class="btn ${l.code === lang() ? 'primary' : ''}" data-lang="${l.code}" lang="${l.code}" translate="no" ${l.code === lang() ? 'aria-current="true"' : ''}>${esc(l.name)}</button>`).join('')}</div>`, { title: 'Language' });
    d.addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (b && b.dataset.lang !== lang()) setLang(b.dataset.lang); });
  });
  try { store = await createStore(); } catch (e) {
    main.innerHTML = `<section class="card narrow"><h1>Can’t reach Firebase</h1><p class="muted">${esc(e.message)}. Check js/firebase-config.js and your connection.</p></section>`;
    return;
  }
  ctx = {
    store, teams: () => data.teams, scores: () => data.scores, events: () => data.events, eventHosts: () => data.eventHosts,
    eventJudges: () => data.eventJudges,
    scoringEvents: () => scoringEvents(store.user, data.events, data.eventHosts, data.eventJudges),
    user: () => store.user, go: (h) => { location.hash = h; }, afterLogin: '#/',
    canScore: () => scorer(store.user),
    logEvent: (name, params) => store.logEvent?.(name, params),
  };
  watching = {};
  let lastRole, lastTeam, lastUid, unsubHosts = null, unsubJudges = null;
  store.onAuth((u) => {
    if ((u?.uid ?? null) !== lastUid) { // (re)subscribe the per-person lists only when the person changes, not on every team update
      lastUid = u?.uid ?? null;
      document.querySelectorAll('dialog[open]').forEach((d) => d.close()); // pop-ups belong to the person they were opened for
      unsubJudges?.(); data.eventJudges = [];
      unsubJudges = store.subscribe('eventJudges', (r) => { data.eventJudges = r; renderChrome(); refresh(); });
      unsubHosts?.(); data.eventHosts = [];
      unsubHosts = store.subscribe('eventHosts', (r) => { data.eventHosts = r; refresh(); });
    }
    renderChrome();
    // role or active team changed → re-gate / reload the current page
    if (lastRole !== undefined && (lastRole !== (u?.role ?? null) || lastTeam !== (u?.teamId ?? null))) route();
    lastRole = u?.role ?? null; lastTeam = u?.teamId ?? null;
    if (u) promptDefaultPasswords(ctx).catch(() => {});
  });
  window.addEventListener('hashchange', route);
  document.getElementById('signout').addEventListener('click', async () => { await store.signOut(); ctx.go('#/'); });
  document.getElementById('theme').addEventListener('click', toggleTheme);
  const trackNav = (a) => {
    if (!a) return;
    const href = a.getAttribute('href') || '';
    const key = (href.replace(/^#\/?/, '') || '').split('?')[0];
    const r = ROUTES[key] || ROUTES[''];
    store.logEvent?.('nav_click', {
      nav_item: r?.label || a.textContent.trim(),
      nav_destination: key || 'standings',
    });
  };
  document.getElementById('nav')?.addEventListener('click', (e) => trackNav(e.target.closest('a')));
  document.querySelector('.brand')?.addEventListener('click', (e) => trackNav(e.target.closest('a')));
  applyTheme();
  renderChrome();
  route();
}

function refresh() { current?.update?.(); }

function renderChrome() {
  const u = store.user;
  const hash = (location.hash.replace(/^#\/?/, '') || '').split('?')[0];
  const here = hash === '' ? '' : sectionOf(hash);
  document.getElementById('nav').innerHTML = NAV.map((k) => {
    const r = ROUTES[k];
    return `<a href="#/${k}" ${here === k ? 'aria-current="page"' : ''}><span class="ni" aria-hidden="true">${r.icon}</span><span class="nl">${esc(r.label)}</span></a>`;
  }).join('');
  document.getElementById('who').innerHTML = u
    ? `<span class="user"><b>${esc(u.name)}</b><span class="badge">${esc(ROLE_LABEL[u.role] || u.role)}${u.host && u.role !== 'host' ? ' · host' : ''}${u.viaPassword ? ' · password' : ''}${u.role !== 'coach' && u.teams?.some((t) => t.role === 'coach') ? ' · coach' : ''}</span></span>`
    : '<a class="btn primary small" id="signin-link" href="#/login">Sign in</a>';
  document.getElementById('signout').hidden = !u;
  document.getElementById('modebar').hidden = store.mode !== 'demo';
}

function route() {
  current?.destroy?.();
  const key = (location.hash.replace(/^#\/?/, '') || '').split('?')[0];
  const r = ROUTES[key] || ROUTES[''];
  if (key && !ROUTES[key]) { ctx.go('#/'); return; }
  syncWatches(ROUTES[key] ? key : '');
  main.innerHTML = '';
  const el = document.createElement('div'); el.className = 'page'; main.append(el);
  current = r.view(el, ctx) || {};
  renderChrome();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
  document.title = `${key === '' ? 'Live FLL scoring' : r.label === 'Standings' ? 'Live standings' : r.label} · GlowBoard`;
  store.logEvent?.('page_view', {
    page_title: document.title,
    page_location: location.href,
    page_path: location.hash || '#/',
  });
}

document.getElementById('season').textContent = `${SEASON.name} ${SEASON.years}`;
window.addEventListener('error', (e) => toast(`Unexpected error: ${e.message}`, 'err'));
boot();
