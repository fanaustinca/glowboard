// Home page: pick what you're doing on the left (Practice · Match day · Learn), tools for it on the right,
// with the most-used shortcuts always on top. Guests don't see team pages; staff tools ask them to sign in first.
import { eventBoards } from './store.js';
import { esc } from './ui.js';

export const SECTIONS = {
  practice: { icon: '🛠️', label: 'Practice', blurb: 'Plan your runs, score practice matches and track how your team is improving.' },
  matchday: { icon: '🏁', label: 'Match day', blurb: 'Live standings, the schedule, the match timer and official scoring.' },
  learn: { icon: '📚', label: 'Learn', blurb: 'Rulebooks, scoresheets, guides and help.' },
};
export const SECTION_IDS = Object.keys(SECTIONS);
// need: 'team' = signed in (hidden from guests); 'scorer' | 'host' | 'admin' = staff (guests see a sign-in lock, others only if they have the role)
export const TOOLS = [
  { k: 'planner', sec: 'practice', icon: '🗺️', label: 'Run planner', desc: 'Group missions into runs, draw each run on the mat and see the points you can expect. Your team votes on the best plan.', popular: true },
  { k: 'tool', sec: 'practice', icon: '🧮', label: 'Scoring tool', desc: 'Add up a match score mission by mission. Nothing is saved.', popular: true },
  { k: 'team', sec: 'practice', icon: '👥', label: 'My team', desc: 'Log practice runs and see your stats, charts and what to practise next.', need: 'team' },
  { k: 'login', sec: 'practice', icon: '🔑', label: 'Join or register a team', desc: 'Sign in with Google, join with your team number and password, or register a new team.', guestOnly: true },
  { k: 'sample', sec: 'practice', icon: '🧪', label: 'Sample team', desc: 'Try the stats and charts with made-up practice runs.' },
  { k: 'scores', sec: 'matchday', icon: '🏆', label: 'Standings', desc: 'Live team rankings, the latest scores and the big screen.', popular: true },
  { k: 'schedule', sec: 'matchday', icon: '🗓️', label: 'Schedule', desc: 'Which table each team plays on, and when.' },
  { k: 'timer', sec: 'matchday', icon: '⏱️', label: 'Match timer', desc: 'The 2:30 match clock with start and end sounds.', popular: true },
  { k: 'judge', sec: 'matchday', icon: '📝', label: 'Referee', desc: 'Score official matches with the team’s signature.', need: 'scorer' },
  { k: 'event', sec: 'matchday', icon: '🎪', label: 'Run event', desc: 'Add teams and referees, make the schedule and fix scores.', need: 'host' },
  { k: 'admin', sec: 'matchday', icon: '⚙️', label: 'Admin', desc: 'Events, hosts, people and access.', need: 'admin' },
  { k: 'help', sec: 'learn', icon: '❓', label: 'Help', desc: 'How GlowBoard works, plus live help from the organisers.' },
  { k: 'resources', sec: 'learn', icon: '📖', label: 'Rulebooks & resources', desc: 'Official rulebooks, scoresheets and referee training.' },
];
// Which menu section a page belongs to (for highlighting the menu).
export const sectionOf = (key) => (SECTION_IDS.includes(key) ? key : TOOLS.find((t) => t.k === key)?.sec || null);
const SEC_KEY = 'gb-home-sec';

// can = { scorer, host, admin } for the signed-in user. Returns 'show' | 'lock' (guest: sign in first) | null (hidden).
export function toolState(t, u, can) {
  if (t.guestOnly) return u ? null : 'show';
  if (!t.need) return 'show';
  if (t.need === 'team') return u ? 'show' : null;
  if (!u) return t.need === 'admin' ? null : 'lock';
  return can[t.need] ? 'show' : null;
}

export function homeView(root, ctx, { section } = {}) {
  let sec = section;
  if (!sec) { try { sec = localStorage.getItem(SEC_KEY); } catch { /* ignore */ } }
  if (!SECTIONS[sec]) sec = ctx.events().some((e) => e.live) ? 'matchday' : 'practice';
  try { localStorage.setItem(SEC_KEY, sec); } catch { /* ignore */ }
  const tile = (t, state, small = false) => `<a class="tool ${small ? 'mini' : ''} ${state === 'lock' ? 'locked' : ''}" href="#/${state === 'lock' ? 'login' : t.k}" data-tool="${t.k}">
    <span class="ti" aria-hidden="true">${t.icon}</span><span class="tt"><b>${esc(t.label)}</b>${small ? '' : `<small>${esc(t.desc)}</small>`}${state === 'lock' ? '<span class="lock">🔒 Sign in first</span>' : ''}</span></a>`;
  function render() {
    const u = ctx.user();
    const can = { scorer: ctx.canScore?.() ?? false, host: Boolean(u && (u.role === 'admin' || u.host)), admin: u?.role === 'admin' };
    const shown = TOOLS.map((t) => [t, toolState(t, u, can)]).filter(([, s]) => s);
    const popular = shown.filter(([t]) => t.popular);
    const mine = shown.filter(([t]) => t.sec === sec);
    const ev = ctx.events().find((e) => e.live);
    let live = '';
    if (sec === 'matchday' && ev) {
      const boards = eventBoards(ev, ctx.teams(), ctx.scores());
      const lead = boards[0]?.rows.find((r) => r.rank === 1);
      const n = ctx.scores().filter((s) => s.eventId === ev.id).length;
      live = `<a class="card livebox" href="#/scores"><span class="eyebrow"><span class="live" aria-hidden="true"></span> Live now</span><b>${esc(ev.name)}</b>
        <small>${boards.reduce((a, b) => a + b.rows.length, 0)} teams · ${n} scores in${lead ? ` · leading: ${esc(lead.team.name)} (${lead.value})` : ''}</small></a>`;
    }
    root.innerHTML = `<div class="home">
      <nav class="home-secs" aria-label="What are you doing?"><p class="eyebrow">What are you doing?</p>
        ${SECTION_IDS.map((id) => `<a href="#/${id}" class="sec ${id === sec ? 'on' : ''}" ${id === sec ? 'aria-current="true"' : ''}><span class="si" aria-hidden="true">${SECTIONS[id].icon}</span>
          <span><b>${esc(SECTIONS[id].label)}</b><small>${esc(SECTIONS[id].blurb)}</small></span></a>`).join('')}
        ${u ? '' : '<div class="home-signin"><p class="small muted">Coaches, referees, event hosts and admins:</p><a class="btn primary" href="#/login">Sign in</a></div>'}
      </nav>
      <div class="home-main">
        <section class="home-pop" aria-labelledby="h-pop"><h2 id="h-pop" class="eyebrow">Popular</h2><div class="tools mini">${popular.map(([t, s]) => tile(t, s, true)).join('')}</div></section>
        ${live}
        <section aria-labelledby="h-sec"><h1 id="h-sec" class="sec-title"><span aria-hidden="true">${SECTIONS[sec].icon}</span> ${esc(SECTIONS[sec].label)}</h1>
          <div class="tools">${mine.map(([t, s]) => tile(t, s)).join('')}</div></section>
      </div></div>`;
  }
  // Staff tools for guests: sign in first, then come back to that page.
  root.addEventListener('click', (e) => { const a = e.target.closest('a.tool.locked'); if (a) ctx.afterLogin = `#/${a.dataset.tool}`; });
  render();
  return { update: render };
}
