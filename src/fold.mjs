// The only place where events become state. The controller uses it to resume after a crash and the
// browser uses the same file to draw the board, so the two can never disagree about what happened.
export const CHECKS = ['behaviour', 'code', 'security', 'clarity'];

export const empty = () => ({ tasks: new Map(), activity: [], cost: 0, lastAt: null });

const blankRound = n => ({ n, red: null, commit: null, tests: null, checks: {}, gate: null });

export function apply(state, e) {
  state.lastAt = e.at;
  if (e.cost) state.cost += e.cost;
  if (e.type !== 'agent.context') state.activity.push(e);
  if (!e.task) return state;

  if (!state.tasks.has(e.task)) {
    state.tasks.set(e.task, { id: e.task, title: e.task, status: 'queued', stage: null, step: null, rounds: [], triedFrom: 1,
      session: null, context: null, sessions: 0, resumes: 0, handoffs: 0, cost: 0 });
  }
  const t = state.tasks.get(e.task);
  if (e.cost) t.cost += e.cost;
  const round = () => t.rounds[t.rounds.length - 1];

  switch (e.type) {
    case 'task.queued': t.title = e.title; break;
    case 'task.started': t.status = 'running'; t.reason = null; t.stage ??= 'isolate'; break;
    case 'worktree.ready': Object.assign(t, { branch: e.branch, base: e.base, worktree: e.path }); break;
    case 'ready': t.ready = { vote: e.vote, summary: e.summary, findings: e.findings || [] }; break;
    case 'round.started': t.rounds.push(blankRound(e.round)); t.stage = 'build'; t.step = null; break;
    case 'agent.started':
      t.step = e.role;
      if (e.role === 'test' || e.role === 'build') e.resumed ? t.resumes++ : t.sessions++;
      break;
    case 'agent.context': t.context = { used: e.used, window: e.window, pct: e.pct, limit: e.limit }; break;
    case 'agent.finished': if (e.session && (e.role === 'test' || e.role === 'build')) t.session = e.session; break;
    case 'handoff': t.session = null; t.handoffs++; break;
    case 'red': round().red = { ok: e.ok, sha: e.sha }; break;
    case 'commit': round().commit = { sha: e.sha, files: e.files, added: e.added, removed: e.removed, fix: e.fix }; t.stage = 'prove'; t.step = null; break;
    case 'tests': round().tests = { ok: e.ok, output: e.output }; break;
    case 'check': round().checks[e.name] = { vote: e.vote, summary: e.summary, findings: e.findings || [], promises: e.promises || [] }; break;
    case 'gate':
      round().gate = { passed: e.passed, approvals: e.approvals, sha: e.sha };
      if (e.passed) t.stage = 'deliver';
      break;
    case 'delivery': t.delivery = { ...t.delivery, mode: e.mode, url: e.url, sha: e.sha }; break;
    case 'ci': t.delivery = { ...t.delivery, ci: e.state }; break;
    case 'task.delivered': t.status = 'delivered'; t.step = null; break;
    case 'task.attention': t.status = 'attention'; t.reason = e.reason; t.step = null; break;
    // The person may have edited the task, so the next builder has to read it again.
    case 'task.retry': t.session = null; t.ready = null; t.status = 'queued'; t.reason = null; t.triedFrom = t.rounds.length + 1; break;
  }
  return state;
}

export const fold = events => events.reduce(apply, empty());
