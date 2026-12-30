import { apply, CHECKS, empty } from '/fold.mjs';

const $ = id => document.getElementById(id);
// Everything on this page was written by agents, so text is only ever set as text.
function el(tag, attrs = {}, ...kids) {
  const n = ['svg', 'path', 'circle', 'text'].includes(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'on') n.addEventListener('click', v); else if (k === 'style') Object.assign(n.style, v); else if (v != null && v !== false) n.setAttribute(k, v);
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
const cap = s => s[0].toUpperCase() + s.slice(1);
const time = at => new Date(at).toLocaleTimeString([], { hour12: false });
const VOTE = { approve: 'pass', reject: 'fail', error: 'fail', running: 'run', skipped: 'skip' };

let state = empty(), picked = decodeURIComponent(location.hash.slice(1)), pending = false, rules = null, learned = null, hasRules = false, hasLearned = false, view = 'tasks', drawn = null;

const last = t => t.rounds.at(-1);
function words(t) {
  if (t.status === 'attention') return t.ready?.vote === 'reject' ? 'Needs an answer from you' : 'Needs you';
  if (t.ready?.vote === 'running') return 'Checking that the task is clear';
  if (t.status === 'delivered') return t.rounds.length === 1 ? 'Delivered, first version' : `Delivered, version ${t.rounds.length}`;
  if (t.status === 'queued') return 'Waiting';
  const what = { isolate: 'Creating the worktree', build: t.step === 'test' ? 'Writing a failing test' : 'Building', prove: 'Testing and reviewing', deliver: 'Delivering' }[t.stage];
  return last(t) ? `${what}, version ${last(t).n}` : what;
}

const points = list => (list.length ? el('ul', {}, list.map(f => el('li', { class: f.severity }, el('code', {}, f.where), ` ${f.problem}`))) : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// What a person opened or closed stays that way while new events redraw the page.
const toggled = new Map();
function fold(key, title, open, ...kids) {
  const d = el('details', { 'data-key': key }, el('summary', {}, title), kids);
  d.open = toggled.get(key) ?? open;
  d.addEventListener('toggle', () => toggled.set(key, d.open));
  return d;
}

const judged = t => [...t.rounds].reverse().find(r => r.checks.behaviour?.promises?.length);

// The answer comes first: can this be trusted, and why?
function answer(t) {
  const list = judged(t)?.checks.behaviour.promises || [], bare = list.filter(p => !p.test).length, r = last(t);
  if (t.status === 'attention') return ['fail', t.ready?.vote === 'reject' ? 'Needs an answer' : 'Not proven', t.ready?.vote === 'reject' ? 'Nothing was built, because a builder would have to guess.' : t.reason];
  if (t.status === 'delivered') {
    if (!list.length) return ['pass', 'Delivered', 'The tests pass and four reviewers approved. This record has no list of promises.'];
    return bare ? ['wait', 'Partly proven', `${bare} of ${plural(list.length, 'promise')} ${bare === 1 ? 'has' : 'have'} no test.`]
      : ['pass', 'Proven', `${list.length === 1 ? 'The promise in this task has' : `Each of the ${list.length} promises in this task has`} a passing test.`];
  }
  if (t.status === 'queued') return ['', 'Waiting', 'This task has not started.'];
  return ['run', 'Not proven yet', `${words(t)}.`];
}

// One lane for each version. A lane ends where a check stopped it, and the way back carries the reason.
const STOPS = [['clear', 'Task is clear', 46], ['red', 'Test fails first', 156], ['written', 'Code written', 268], ['tests', 'Tests pass', 376],
  ['behaviour', 'Behaviour', 488], ['code', 'Code', 582], ['security', 'Security', 676], ['clarity', 'Clarity', 770], ['delivered', 'Delivered', 872]];
const X = Object.fromEntries(STOPS.map(([k, , x]) => [k, x]));
const short = s => (s.length > 88 ? `${s.slice(0, 87).trimEnd()}…` : s);

function lanes(t) {
  const out = [], TOP = 74, GAP = 104, many = Math.max(t.rounds.length, 1), now = t.status === 'running', height = TOP + (many - 1) * GAP + 46;
  const line = (d, c) => out.push(el('path', { d, class: `lane ${c}` }));
  const text = (x, y, words, c = '', anchor = 'middle') => out.push(el('text', { x, y, class: c, 'text-anchor': anchor }, words));
  const stop = (x, y, c) => {
    out.push(el('circle', { cx: x, cy: y, r: 10, class: `stop ${c}` }));
    if (c === 'pass') out.push(el('path', { class: 'mark', d: `M${x - 4.5} ${y}l3.2 3.2 5.8-6.4` }));
    if (c === 'fail') out.push(el('path', { class: 'mark', d: `M${x - 3.4} ${y - 3.4}l6.8 6.8m0-6.8l-6.8 6.8` }));
  };
  STOPS.forEach(([, label, x]) => text(x, 40, label));
  text((X.behaviour + X.clarity) / 2, 14, 'four separate reviewers', 'soft');
  line(`M${X.behaviour - 40} 20H${X.clarity + 40}`, 'thin');

  for (let i = 0; i < many; i++) {
    const r = t.rounds[i], y = TOP + i * GAP, end = i === many - 1, seen = {};
    if (i === 0) {
      seen.clear = VOTE[t.ready?.vote] || (r ? 'pass' : '');
      seen.red = r?.red ? (r.red.ok ? 'pass' : 'fail') : r?.commit ? 'skip' : now && t.step === 'test' ? 'run' : '';
    }
    seen.written = r?.commit ? 'pass' : now && end && t.step === 'build' ? 'run' : '';
    seen.tests = r?.tests ? (r.tests.ok ? 'pass' : 'fail') : now && end && r?.commit ? 'run' : '';
    for (const n of CHECKS) seen[n] = r?.tests?.ok ? VOTE[r.checks[n]?.vote] || '' : '';
    seen.delivered = r?.gate?.passed ? (t.status === 'delivered' ? 'pass' : now ? 'run' : 'fail') : '';
    const keys = STOPS.map(([k]) => k).filter(k => k in seen), bad = keys.filter(k => seen[k] === 'fail');
    const reached = keys.filter(k => ['pass', 'fail', 'run'].includes(seen[k])).at(-1), next = t.rounds[i + 1];
    const shown = end ? keys : keys.slice(0, keys.indexOf(reached) + 1);
    line(`M${X[keys[0]]} ${y}H${X[shown.at(-1)]}`, '');
    if (reached) line(`M${X[keys[0]]} ${y}H${X[reached]}`, 'pass');
    if (next) {
      const back = y + 40, left = X.written - 44;
      line(`M${Math.max(...(bad.length ? bad : [reached || 'written']).map(k => X[k]))} ${y}V${back - 12}q0 12 -12 12H${left + 12}q-12 0 -12 12V${y + GAP - 12}q0 12 12 12H${X.written}`, 'back');
      bad.slice(0, -1).forEach(k => line(`M${X[k]} ${y}V${back}`, 'back'));
      const why = r.tests && !r.tests.ok ? 'The tests failed.' : CHECKS.map(n => r.checks[n]).find(c => c?.vote === 'reject')?.summary || '';
      text(left + 16, back + 20, short(`Sent back: ${why}`), 'why', 'start');
    }
    shown.forEach(k => { if (seen[k] !== 'skip') stop(X[k], y, seen[k]); });
    if (r) text(i ? X.written - 60 : X.written, i ? y + 5 : y + 28, `Version ${r.n}`, 'soft', i ? 'end' : 'middle');
  }
  const said = t.rounds.map((r, i) => `Version ${r.n} ${t.rounds[i + 1] ? 'was sent back' : r.gate?.passed ? 'passed every check' : 'is not finished'}.`).join(' ');
  return el('div', { class: 'lanes' }, el('svg', { viewBox: `0 0 920 ${height}`, role: 'img', 'aria-label': said || answer(t)[2] }, out));
}

function promises(t) {
  const r = judged(t);
  if (!r) return t.rounds.length > 0 && el('section', { class: 'part' }, el('h3', {}, 'What the task promises'), el('p', { class: 'hint' }, 'The list appears once the tests pass and the change has been read.'));
  return el('section', { class: 'part' }, el('h3', {}, 'What the task promises'),
    el('ol', { class: 'claims' }, r.checks.behaviour.promises.map(p => el('li', { class: p.test ? 'pass' : 'wait' },
      el('div', {}, el('b', {}, p.says), p.quote && el('q', {}, p.quote.replaceAll('`', ''))),
      el('div', {}, p.test ? [el('b', {}, 'Tested'), el('span', {}, p.first ? 'Written first, and failing until the code existed.' : 'Written later, together with the code.'), el('code', {}, p.test), el('small', {}, p.file)]
        : [el('b', {}, 'No test'), el('span', {}, 'Nothing checks this automatically.')])))));
}

const code = text => el('pre', { class: 'diff', tabindex: 0 }, text.split('\n').filter(l => /^([-+ ](?![-+]{2} )|diff )/.test(l)).map(l => (l.startsWith('diff ') ? el('i', {}, l.split(' b/').at(-1) + '\n') : el('span', { class: l[0] === '+' ? 'add' : l[0] === '-' ? 'cut' : '' }, l + '\n'))));
const gist = output => {
  const lines = output.split('\n').map(l => l.trim());
  return (lines.find(l => /\S !=+ \S/.test(l)) || lines.find(l => /^(E\s+)?\w*(Error|Exception)\b/.test(l)) || '').slice(0, 160);
};

// Every problem that was stopped, with the change that answered it.
function caught(t) {
  const items = t.rounds.flatMap(r => {
    if (r.tests && !r.tests.ok) return [{ r, who: 'Test suite', what: 'The tests failed.', output: r.tests.output }];
    return CHECKS.filter(n => r.checks[n]?.vote === 'reject').map(n => ({ r, who: `${cap(n)} review`, what: r.checks[n].summary, findings: r.checks[n].findings }));
  });
  if (!items.length) return t.status === 'delivered' && el('section', { class: 'part' }, el('h3', {}, 'What was caught'), el('p', { class: 'hint' }, 'Nothing. The first version passed the tests and all four reviews.'));
  return el('section', { class: 'part' }, el('h3', {}, 'What was caught'), el('ol', { class: 'caught' }, items.map(({ r, who, what, findings, output }) => {
    const next = t.rounds.find(x => x.n === r.n + 1), fix = next?.commit?.fix, key = `${t.id}/${r.n}/${who}`;
    const same = who === 'Test suite' ? next?.tests?.ok : next?.checks[who.split(' ')[0].toLowerCase()]?.vote === 'approve';
    return el('li', {},
      el('p', { class: 'who' }, `Version ${r.n}, ${who.toLowerCase()}`),
      el('p', { class: 'what' }, what), findings && points(findings), output && [gist(output) && el('p', {}, el('code', {}, gist(output))), fold(`${key}/out`, 'Test output', false, el('pre', { tabindex: 0 }, output))],
      next ? el('div', { class: 'fixed' }, el('p', { class: same ? 'pass' : 'run' }, same ? `Fixed in version ${next.n}` : next.commit ? `Version ${next.n} tries to fix it` : `Version ${next.n} is being written`), fix && fold(`${key}/fix`, 'The change', fix.split('\n').length < 45, code(fix))) : el('p', { class: 'fail' }, 'Not fixed yet'));
  })));
}

function question(t) {
  if (t.status !== 'attention') return null;
  const c = t.ready, asks = c?.vote === 'reject' ? c.findings.filter(f => f.severity === 'blocker') : [];
  return el('section', { class: 'part ask' }, asks.length > 0 && el('ul', {}, asks.map(f => el('li', {}, f.where && el('q', {}, f.where), el('p', {}, f.problem)))),
    el('p', { class: 'hint' }, asks.length ? 'Write the answer in the task, then run ' : 'Edit the task if needed, then run ', el('code', {}, `provelane retry ${t.id}`)));
}

function reviews(t) {
  const r = last(t);
  if (!r || !Object.keys(r.checks).length) return null;
  const yes = CHECKS.filter(n => r.checks[n]?.vote === 'approve'), note = CHECKS.flatMap(n => r.checks[n]?.findings || []).filter(f => f.severity === 'note').length;
  return fold(`${t.id}/reviews`, `Reviews of version ${r.n}: ${yes.length} of 4 approved${note ? `, ${plural(note, 'note')}` : ''}`, false,
    el('dl', {}, CHECKS.filter(n => r.checks[n]).map(n => [el('dt', { class: VOTE[r.checks[n].vote] }, cap(n)), el('dd', {}, r.checks[n].summary || 'Reading the change.', points(r.checks[n].findings))]).flat()));
}

const say = e => ({
  'task.started': 'Started', 'worktree.ready': `Worktree on ${e.branch}`, 'round.started': `Version ${e.round}`,
  ready: { approve: 'Task is clear', reject: 'Task is not clear' }[e.vote],
  'agent.started': e.role?.startsWith('review-') ? null : `${e.role === 'test' ? 'Test writer' : 'Builder'} ${e.resumed ? 'resumed' : 'started a session'}`,
  handoff: `Context at ${e.pct}%, so a new session takes over`, red: e.ok ? 'New test fails, as it should' : 'New test passes too early',
  commit: `Commit ${e.sha?.slice(0, 8)}`, tests: e.ok ? 'Tests pass' : 'Tests fail',
  check: ['approve', 'reject'].includes(e.vote) ? `${cap(e.name || ' ')} ${e.vote === 'approve' ? 'approved' : 'sent it back'}` : null,
  gate: e.passed ? 'All four approved' : 'Sent back', delivery: e.url ? 'Pull request opened' : 'Branch ready', ci: `CI: ${e.state}`,
  'task.delivered': 'Delivered', 'task.attention': 'Needs you', 'task.retry': 'Put back in the queue',
}[e.type]);

function record(t) {
  const c = t.context, feed = state.activity.filter(e => e.task === t.id && say(e));
  return feed.length > 0 && fold(`${t.id}/record`, 'Run record', false,
    c && el('p', {}, `${plural(t.sessions, 'session')}, ${t.resumes} resumed, $${t.cost.toFixed(2)} spent. The last builder used ${c.pct}% of its context. Above ${c.limit}%, a new session takes over.`),
    el('ol', { class: 'feed' }, feed.map(e => el('li', {}, el('time', { datetime: e.at }, time(e.at)), say(e)))));
}

function detail(t) {
  const [tone, verdict, why] = answer(t), sha = last(t)?.commit?.sha, d = t.delivery;
  const ci = { pass: 'CI passed', fail: 'CI failed', pending: 'CI is running' }[d?.ci];
  return el('article', { class: 'proof' },
    el('header', {}, el('p', { class: 'title' }, t.title), el('h2', { class: tone }, verdict), el('p', { class: 'why' }, why),
      t.branch && el('p', { class: 'where' }, el('code', {}, t.branch), sha && [' at ', el('code', {}, sha.slice(0, 8))], d?.url?.startsWith('https://') && [' ', el('a', { href: d.url, rel: 'noopener' }, `Pull request #${d.url.split('/').at(-1)}`)], ci && `, ${ci}`)),
    lanes(t), question(t), promises(t), caught(t),
    el('div', { class: 'more' }, reviews(t), record(t)));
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
  const focused = document.activeElement?.dataset?.task, left = document.querySelector('.lanes')?.scrollLeft, same = t && drawn === t.id;
  $('queue').replaceChildren(...all.map(x => el('button', { 'data-task': x.id, 'aria-current': x === t ? 'true' : null, on: () => { picked = x.id; history.replaceState(null, '', '#' + encodeURIComponent(x.id)); draw(); } },
      el('b', {}, x.title), el('small', { class: x.status }, words(x)))));
  $('task').replaceChildren(t ? detail(t) : el('p', { class: 'none' }, 'No tasks yet. Add a Markdown file to .provelane/tasks and start "provelane run".'));
  if (same && left) document.querySelector('.lanes').scrollLeft = left;
  drawn = t?.id;
  if (focused) document.querySelector(`[data-task="${CSS.escape(focused)}"]`)?.focus();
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
