import { apply, CHECKS, empty } from '/fold.mjs';

const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
// Everything on this page was written by agents, so text is only ever set as text.
function el(tag, attrs = {}, ...kids) {
  const svg = ['svg', 'g', 'path', 'circle', 'text', 'rect', 'title'].includes(tag), n = svg ? document.createElementNS(NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'on') n.addEventListener('click', v); else if (k === 'style') Object.assign(n.style, v); else if (v != null && v !== false) n.setAttribute(k, v);
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
const cap = s => s[0].toUpperCase() + s.slice(1);
const time = at => new Date(at).toLocaleTimeString([], { hour12: false });
const VOTE = { approve: 'pass', reject: 'fail', error: 'fail', running: 'run', skipped: 'skip' };

let state = empty(), picked = decodeURIComponent(location.hash.slice(1)), pending = false, rules = null, learned = null, hasRules = false, hasLearned = false, view = 'tasks';

const last = t => t.rounds.at(-1);
const active = (t, stage) => t.status === 'running' && t.stage === stage;

function stages(t) {
  const r = last(t), stuck = t.status === 'attention';
  const ready = VOTE[t.ready?.vote] || (t.rounds.length ? 'pass' : '');
  const isolate = t.worktree ? 'pass' : active(t, 'isolate') ? 'run' : stuck ? 'fail' : '';
  const build = r?.commit ? 'pass' : active(t, 'build') ? 'run' : stuck && r && t.stage === 'build' ? 'fail' : '';
  const prove = r?.gate ? (r.gate.passed ? 'pass' : 'fail') : active(t, 'prove') ? 'run' : stuck && t.stage === 'prove' ? 'fail' : '';
  const deliver = t.status === 'delivered' ? 'pass' : active(t, 'deliver') ? 'run' : stuck && t.stage === 'deliver' ? 'fail' : '';
  return { isolate, ready, build, prove, deliver };
}

function words(t) {
  if (t.status === 'attention') return t.ready?.vote === 'reject' ? 'Needs an answer from you' : 'Needs you';
  if (t.ready?.vote === 'running') return 'Checking that the task is clear';
  if (t.status === 'delivered') return t.rounds.length === 1 ? 'Delivered in 1 round' : `Delivered in ${t.rounds.length} rounds`;
  if (t.status === 'queued') return 'Waiting';
  const what = { isolate: 'Creating the worktree', build: t.step === 'test' ? 'Writing a failing test' : 'Building', prove: 'Proving', deliver: 'Delivering' }[t.stage];
  return last(t) ? `${what}, round ${last(t).n}` : what;
}

function map(t) {
  const s = stages(t), r = last(t), out = [];
  const Y = [48, 114, 180, 246], MID = 147, votes = CHECKS.map(n => VOTE[r?.checks[n]?.vote] || '');
  const rail = (d, c) => out.push(el('path', { d, class: `rail ${c === 'skip' ? '' : c}` }));
  const stop = (x, y, c, big) => {
    out.push(el('circle', { cx: x, cy: y, r: big ? 17 : 11, class: `stop ${c}` }));
    const k = big ? 1 : .62;
    if (c === 'pass') out.push(el('path', { class: 'mark', d: `M${x - 7 * k} ${y}l${5 * k} ${5 * k} ${9 * k}-${10 * k}` }));
    if (c === 'fail') out.push(el('path', { class: 'mark', d: `M${x - 5 * k} ${y - 5 * k}l${10 * k} ${10 * k}m0-${10 * k}l-${10 * k} ${10 * k}` }));
  };
  const label = (x, y, text, sub, anchor = 'middle') => out.push(el('text', { x, y, 'text-anchor': anchor }, text), el('text', { x, y: y + 17, class: 'sub', 'text-anchor': anchor }, sub));
  rail(`M50 ${MID}H140`, s.isolate === 'pass' ? (s.ready === 'run' ? 'run' : 'pass') : '');
  rail(`M140 ${MID}H230`, s.ready === 'pass' ? (s.build === 'run' ? 'run' : r ? 'pass' : '') : '');
  Y.forEach((y, i) => {
    const c = votes[i], done = c === 'pass' || c === 'fail';
    rail(`M230 ${MID}C300 ${MID} 290 ${y} 350 ${y}H400`, done ? 'pass' : c);
    rail(`M400 ${y}H560C620 ${y} 610 ${MID} 680 ${MID}`, r?.gate || done ? (c === 'skip' ? '' : c) : '');
  });
  rail(`M680 ${MID}H850`, r?.gate?.passed ? (s.deliver === 'run' ? 'run' : 'pass') : '');
  stop(50, MID, s.isolate, true); stop(140, MID, s.ready); label(140, MID + 42, 'Ready', { pass: 'clear', fail: 'not clear', run: 'reading' }[s.ready] || ''); label(50, MID + 42, 'Isolate', t.worktree ? t.base.slice(0, 8) : 'worktree');
  stop(230, MID, s.build, true); label(230, MID + 42, 'Build', r?.commit ? `${r.commit.sha.slice(0, 8)}` : t.rounds[0]?.red?.ok ? 'test fails' : 'test first');
  CHECKS.forEach((n, i) => { stop(400, Y[i], votes[i] === 'skip' ? '' : votes[i]); label(422, Y[i] - 10, cap(n), '', 'start'); out.push(el('text', { x: 422, y: Y[i] + 21, class: 'sub' }, { approve: 'approved', reject: 'sent back', error: 'no verdict', running: 'reading', skipped: 'not asked' }[r?.checks[n]?.vote] || '')); });
  const votesIn = CHECKS.filter(n => r?.checks[n]?.vote === 'approve').length;
  stop(680, MID, r?.gate ? (r.gate.passed ? 'pass' : 'fail') : '', true); label(680, MID + 42, `${votesIn} of 4`, 'approvals');
  const d = t.delivery;
  stop(850, MID, s.deliver, true); label(850, MID + 42, 'Deliver', d?.url ? `PR #${d.url.split('/').at(-1)}${d.ci ? `, CI ${{ pass: 'passed', fail: 'failed', pending: 'running', none: 'not set up' }[d.ci]}` : ''}` : d ? 'branch ready' : '');
  return el('div', { class: 'map' }, el('svg', { viewBox: '0 0 920 285', role: 'img', 'aria-label': `${words(t)}. ${votesIn} of 4 approvals.` }, out));
}

const points = list => (list.length ? el('ul', {}, list.map(f => el('li', { class: f.severity }, el('code', {}, f.where), ` ${f.problem}`))) : null);

function rounds(t) {
  const c = t.ready, ready = c && c.vote !== 'running' && el('section', { class: 'round' }, el('h3', {}, 'Is the task ready?'), el('dl', {}, el('dt', { class: VOTE[c.vote] }, c.vote === 'approve' ? 'Yes' : 'Not yet'), el('dd', {}, c.summary || 'No usable answer.', points(c.findings))));
  if (!t.rounds.length) return ready || el('p', { class: 'none' }, 'No rounds yet.');
  return [...t.rounds].reverse().map(r => el('section', { class: 'round' },
    el('h3', {}, `Round ${r.n}`, r.commit && el('span', {}, el('span', { class: 'sha' }, r.commit.sha.slice(0, 8)), ` ${r.commit.files} ${r.commit.files === 1 ? 'file' : 'files'}, +${r.commit.added} −${r.commit.removed}`)),
    el('dl', {}, r.red && [el('dt', { class: r.red.ok ? 'pass' : 'fail' }, 'Test first'), el('dd', {}, r.red.ok ? 'The new test failed before the code existed.' : 'The new test passed too early.')],
      r.tests && [el('dt', { class: r.tests.ok ? 'pass' : 'fail' }, 'Test suite'), el('dd', {}, r.tests.ok ? 'Passes.' : [`Fails.`, el('details', {}, el('summary', {}, 'Output'), el('pre', { tabindex: 0 }, r.tests.output))])],
      CHECKS.filter(n => r.checks[n]).map(n => { const c = r.checks[n];
        return [el('dt', { class: VOTE[c.vote] }, cap(n)), el('dd', {}, c.summary || 'Reading the change.', points(c.findings))]; }).flat()))).concat(ready || []);
}

const say = e => ({
  'task.started': 'Started', 'worktree.ready': `Worktree on ${e.branch}`, 'round.started': `Round ${e.round}`,
  ready: { approve: 'Task is ready', reject: 'Task is not ready' }[e.vote],
  'agent.started': e.role?.startsWith('review-') ? null : `${e.role === 'test' ? 'Test writer' : 'Builder'} ${e.resumed ? 'resumed' : 'started a session'}`,
  handoff: `Context at ${e.pct}%, handing over to a new session`, red: e.ok ? 'New test fails, as it should' : 'New test passes too early',
  commit: `Commit ${e.sha?.slice(0, 8)}`, tests: e.ok ? 'Test suite passes' : 'Test suite fails',
  check: ['approve', 'reject'].includes(e.vote) ? `${cap(e.name || ' ')} ${e.vote === 'approve' ? 'approved' : 'sent it back'}` : null,
  gate: `Gate ${e.passed ? 'open' : 'closed'}, ${e.approvals} of 4`, delivery: e.url ? 'Pull request opened' : 'Branch ready', ci: `CI: ${e.state}`,
  'task.delivered': 'Delivered', 'task.attention': 'Needs you', 'task.retry': 'Put back in the queue',
}[e.type]);

function detail(t) {
  const c = t.context, feed = state.activity.filter(e => e.task === t.id && say(e)).slice(-14).reverse();
  return el('article', { class: 'sheet' },
    el('header', {}, el('h2', {}, t.title), el('code', {}, t.branch || t.id)),
    t.reason && el('p', { class: 'reason' }, `${t.reason} Edit the task, then run: provelane retry ${t.id}`),
    t.delivery?.url?.startsWith('https://') && el('p', {}, el('a', { href: t.delivery.url, rel: 'noopener' }, 'Open the pull request')),
    map(t),
    el('div', { class: 'cols' }, el('div', {}, rounds(t)), el('aside', {},
      el('section', {}, el('h3', {}, 'Builder context'), c ? [
        el('p', { class: 'big' }, `${c.pct}%`), el('div', { class: 'meter' }, el('i', { class: c.pct >= c.limit ? 'over' : '', style: { width: `${Math.min(c.pct, 100)}%` } }), el('u', { style: { left: `${c.limit}%` } })),
        el('p', {}, `Above ${c.limit}%, the next round starts a new session.`),
        el('p', {}, `${t.sessions} ${t.sessions === 1 ? 'session' : 'sessions'}, ${t.resumes} resumed, $${t.cost.toFixed(2)} spent`)] : el('p', {}, 'No session yet.')),
      el('section', {}, el('h3', {}, 'Activity'), el('ol', { class: 'feed' }, feed.map(e => el('li', {}, el('time', { datetime: e.at }, time(e.at)), say(e))))))));
}

const RULES = { current: ['pass', 'Up to date'], waiting: ['run', 'Update waits for a merge'], outdated: ['fail', 'Out of date'], missing: ['fail', 'No shared rules'], edited: ['fail', 'Edited locally'], error: ['fail', 'Cannot be read'] };
const behind = () => rules?.repositories.filter(r => !['current', 'waiting'].includes(r.state)).length || 0;

function rulesView() {
  if (!rules) return el('p', { class: 'none' }, 'Reading the repositories.');
  if (rules.error) return el('p', { class: 'reason' }, rules.error);
  const n = rules.repositories.length, late = behind();
  return el('article', { class: 'sheet' },
    el('header', {}, el('h2', {}, late ? `${late} of ${n} repositories need the current rules` : 'Every repository has the current rules'), el('code', {}, `${rules.file} ${rules.version}`)),
    el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Repository', 'Shared rules', 'Version'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, rules.repositories.map(r => el('tr', {}, el('th', { scope: 'row' }, r.name), el('td', {}, el('span', { class: RULES[r.state][0] }, RULES[r.state][1]), (r.detail || r.branch) && el('small', {}, r.detail || r.branch)), el('td', {}, el('code', {}, r.version || 'none'))))))),
    late > 0 && el('p', { class: 'hint' }, 'Run ', el('code', {}, 'provelane rules sync'), ' to put the update on a branch in each one. A locally edited copy is only replaced with ', el('code', {}, '--force'), '.'));
}

const VIEWS = { tasks: 'tasksTab', project: 'projectTab', rules: 'rulesTab' };
const waiting = () => learned?.doubts.filter(d => !d.answer).length || 0;

function drawViews() {
  $('tabs').hidden = !hasRules && !hasLearned;
  $('rulesTab').hidden = !hasRules;
  $('projectTab').hidden = !hasLearned;
  $('rulesTab').textContent = behind() ? `Rules (${behind()} behind)` : 'Rules';
  $('projectTab').textContent = waiting() ? `Project (${waiting()} ${waiting() === 1 ? 'question' : 'questions'})` : 'Project';
  for (const [name, tab] of Object.entries(VIEWS)) {
    name === view ? $(tab).setAttribute('aria-current', 'page') : $(tab).removeAttribute('aria-current');
    $(name).hidden = name !== view;
  }
  if (view === 'rules') $('rules').replaceChildren(rulesView());
}
const load = async path => { const r = await fetch(path); return r.ok ? r.json() : null; };
async function readViews() {
  if (document.hidden) return;
  try {
    if (hasRules) rules = await load('/rules.json') || rules;
    if (hasLearned) {
      const next = await load('/learn.json');
      // Drawn only when it changed, so nobody loses the place where they are reading.
      if (next && JSON.stringify(next) !== JSON.stringify(learned)) { learned = next; $('project').replaceChildren(projectView()); }
    }
    drawViews();
  } catch { /* the status line already says the server is gone */ }
}
const pick = name => { view = name; drawViews(); };
for (const [name, tab] of Object.entries(VIEWS)) $(tab).addEventListener('click', () => pick(name));
setInterval(readViews, 5000);

const LABEL = { bug: 'It is a bug', correct: 'The code is right', unknown: 'I don\'t know' };
async function reply(d, answer, box) {
  const r = await fetch('/answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id, answer }) }).catch(() => null);
  if (!r?.ok) { box.textContent = r ? await r.text() || 'The answer was not saved.' : 'The dashboard server is not answering.'; return; }
  await readViews();
  $('project').querySelector(`[data-doubt="${d.id}"]`)?.focus();
}

function doubtView(d, n) {
  const box = el('p', { role: 'status', class: 'reason' });
  return el('li', { class: 'doubt', 'data-doubt': d.id, tabindex: -1 },
    el('h3', {}, `${n}. ${d.says}`),
    el('dl', {}, el('dt', {}, d.quote ? 'Document' : 'Source'), el('dd', {}, d.quote ? [el('q', {}, d.quote), ' ', el('code', {}, d.doc)] : 'A rule the agent proposed. No document says so.'),
      el('dt', {}, 'Code'), el('dd', {}, d.does, ' ', el('code', {}, d.code)), el('dt', {}, 'Impact'), el('dd', {}, cap(d.impact), d.private && '. This is a security question, so it stays on this machine.')),
    el('details', {}, el('summary', {}, 'The test that found it'), el('pre', { tabindex: 0 }, d.test)),
    d.answer ? el('p', { class: 'answered' }, `${d.by} answered on ${d.on}: ${LABEL[d.answer].toLowerCase()}.${d.answer === 'bug' ? ' A task to fix it is in the queue.' : d.answer === 'correct' && d.doc ? ' A task to correct the document is in the queue.' : ''}`)
      : el('p', { class: 'answers' }, Object.entries(LABEL).map(([k, label]) => el('button', { on: () => reply(d, k, box) }, k === 'correct' && d.quote ? 'The document is out of date' : label))), box);
}

function projectView() {
  const l = learned, of = state => l.items.filter(i => i.state === state), seen = l.mutants.filter(m => m.noticed).length, quiet = l.mutants.filter(m => !m.noticed), todo = waiting();
  const group = (title, hint, items, extra) => items.length > 0 && el('section', {}, el('h3', {}, title, el('span', {}, ` ${items.length}`)), el('p', { class: 'hint' }, hint), el('ul', {}, items.map(i => el('li', {}, i.says, el('small', {}, extra(i))))));
  return el('article', { class: 'sheet' },
    el('header', {}, el('h2', {}, todo ? `${todo} ${todo === 1 ? 'question needs' : 'questions need'} you` : 'No open questions'), el('code', {}, l.branch || l.base.slice(0, 8))),
    el('p', { class: 'summary' }, l.summary),
    l.doubts.length > 0 && el('ol', { class: 'doubts' }, l.doubts.slice(0, Math.max(10, l.doubts.length - todo)).map((d, i) => doubtView(d, i + 1))),
    el('div', { class: 'thirds' },
      group('Tested, with a source', 'A document says so, and a test checks it.', of('proven'), i => [el('q', {}, i.quote), ` ${i.doc}`]),
      group('True today, but unconfirmed', 'Rules the agent proposed. They hold, but nobody has said that they must.', of('observed'), i => i.test),
      group('Not tested', 'No usable test yet.', of('untested'), i => i.why || i.doc || '')),
    l.mutants.length > 0 && el('section', {}, el('h3', {}, 'Do the tests notice a mistake?'), el('p', { class: 'hint' }, `${l.mutants.length} lines were broken on purpose, one at a time. The tests noticed ${seen}.`),
      el('ul', {}, quiet.map(m => el('li', {}, el('code', {}, `${m.file}:${m.line}`), ' can become ', el('code', {}, m.after), ' and no test fails.')))));
}

function draw() {
  pending = false;
  const all = [...state.tasks.values()];
  const t = state.tasks.get(picked) || all.find(x => x.status === 'running') || all.find(x => x.status === 'attention') || all[0];
  const focused = document.activeElement?.dataset?.task, open = [...document.querySelectorAll('details')].map(d => d.open), left = document.querySelector('.map')?.scrollLeft;
  $('queue').replaceChildren(...all.map(x => { const s = stages(x);
    return el('button', { 'data-task': x.id, 'aria-current': x === t ? 'true' : null, on: () => { picked = x.id; history.replaceState(null, '', '#' + encodeURIComponent(x.id)); draw(); } },
      el('b', {}, x.title), el('small', { class: x.status }, words(x)), el('span', { class: 'mini' }, Object.values(s).map(c => el('i', { class: c })))); }));
  $('task').replaceChildren(t ? detail(t) : el('p', { class: 'none' }, 'No tasks yet. Add a Markdown file to .provelane/tasks and start "provelane run".'));
  if (focused) document.querySelector(`[data-task="${CSS.escape(focused)}"]`)?.focus();
  document.querySelectorAll('details').forEach((d, i) => { d.open = !!open[i]; });
  if (left) document.querySelector('.map').scrollLeft = left;
}
const soon = () => { if (!pending) { pending = true; requestAnimationFrame(draw); } };

addEventListener('hashchange', () => { picked = decodeURIComponent(location.hash.slice(1)); draw(); });

const live = (on, text) => { if ($('live').textContent !== text) $('live').textContent = text; $('live').className = on ? 'on' : ''; };
const source = new EventSource('/events');
source.onmessage = m => { apply(state, JSON.parse(m.data)); soon(); };
source.addEventListener('pulse', m => {
  const p = JSON.parse(m.data);
  $('repo').textContent = p.repo; $('demo').hidden = !p.demo;
  if (p.rules !== hasRules || p.learned !== hasLearned) {
    const first = !hasLearned && p.learned && !state.tasks.size;
    hasRules = p.rules; hasLearned = p.learned;
    if (first) view = 'project';
    readViews();
  }
  live(p.alive, p.alive ? 'Controller running' : state.lastAt ? `Controller stopped. Last event ${time(state.lastAt)}` : 'Controller stopped');
});
source.onerror = () => live(false, 'Dashboard server is not answering');
draw();
