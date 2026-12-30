import { ask, readVerdict } from './agent.mjs';
import { tasks as readTasks } from './config.mjs';
import { checkContainer, command } from './container.mjs';
import { deliver, watchCi } from './deliver.mjs';
import { isTest } from './files.mjs';
import { apply, CHECKS, fold } from './fold.mjs';
import { addAll, addWorktree, changed, commitAll, discard, git, head, size } from './git.mjs';
import { Log, takeLock } from './log.mjs';
import { killAll, tail } from './proc.mjs';
import * as prompts from './prompts.mjs';

// Thrown when only a person can move the task on.
class Attention extends Error {}

export class Controller {
  constructor(cfg) {
    this.cfg = cfg;
    this.log = new Log(cfg.state);
    this.state = fold(this.log.read());
    this.stopping = false;
  }

  emit(type, data) { return apply(this.state, this.log.append(type, data)); }

  async run() {
    await checkContainer(this.cfg);
    const release = takeLock(this.cfg.state);
    try {
      this.emit('controller.started', { pid: process.pid });
      const todo = readTasks(this.cfg);
      for (const t of todo) if (!this.state.tasks.has(t.id)) this.emit('task.queued', { task: t.id, title: t.title });
      const open = todo.filter(t => ['queued', 'running'].includes(this.state.tasks.get(t.id).status));
      const worker = async () => { while (open.length && !this.stopping) await this.task(open.shift()); };
      await Promise.all(Array.from({ length: this.cfg.parallel }, worker));
      if (!this.stopping) this.emit('controller.finished');
    } finally { release(); }
    return this.state;
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.emit('controller.stopped');
    killAll();
  }

  async task(task) {
    const t = this.state.tasks.get(task.id);
    this.emit('task.started', { task: task.id });
    try {
      const cwd = await this.isolate(task, t);
      if (this.cfg.readiness && task.check && t.ready?.vote !== 'approve') await this.checkReady(task, t, cwd);
      let round = t.rounds.at(-1);
      while (!round?.gate?.passed) {
        // A round that was cut short continues. A round that was judged leads to the next one.
        if (!round || round.gate) {
          if (t.rounds.length - t.triedFrom + 1 >= this.cfg.maxRounds) throw new Attention(`Still blocked after ${this.cfg.maxRounds} rounds.`);
          this.emit('round.started', { task: task.id, round: t.rounds.length + 1 });
          round = t.rounds.at(-1);
        }
        if (!round.commit) await this.build(task, t, round, cwd);
        await this.prove(task, t, round, cwd);
      }
      await this.deliver(task, t, round, cwd);
      this.emit('task.delivered', { task: task.id });
    } catch (e) {
      // After Ctrl-C the task stays "running" in the log, which is what lets the next run pick it up.
      if (!this.stopping) this.emit('task.attention', { task: task.id, reason: e.message });
    }
  }

  // 1. Isolate: a branch and a folder that no other task can touch.
  async isolate(task, t) {
    const branch = `provelane/${task.id}`, path = `${this.cfg.worktrees}/${task.id}`;
    await addWorktree(this.cfg.root, path, branch, this.cfg.base, !!t.worktree);
    if (!t.worktree) {
      if (this.cfg.setup) await this.command(this.cfg.setup, path, 'Setup failed');
      this.emit('worktree.ready', { task: task.id, branch, path, base: await head(path) });
    }
    return path;
  }

  async command(cmd, cwd, failure) {
    const r = await command(this.cfg, cmd, cwd, { setup: cmd === this.cfg.setup });
    if (failure && r.code !== 0) throw new Attention(`${failure}: ${tail(r.err || r.out, 400)}`);
    return r;
  }

  // Before any money goes into building: would a builder have to guess?
  async checkReady(task, t, cwd) {
    this.emit('ready', { task: task.id, vote: 'running' });
    const v = await this.verdict('review-ready', task, t, prompts.ready(task), cwd);
    if (!v) { this.emit('ready', { task: task.id, vote: 'error' }); throw new Attention('The readiness check gave no usable verdict twice.'); }
    this.emit('ready', { task: task.id, vote: v.approve ? 'approve' : 'reject', summary: v.summary, findings: v.findings });
    if (!v.approve) throw new Attention('The task is not ready to build.');
  }

  // A reviewer that answers badly gets one more chance.
  async verdict(role, task, t, prompt, cwd) {
    let v = null;
    for (let i = 0; i < 2 && !v; i++) v = readVerdict(await this.agent(role, task, t, prompt, cwd));
    return v;
  }

  // 2. Build: a failing test first, then the code that makes it pass.
  async build(task, t, round, cwd) {
    await discard(cwd); // leftovers of a run that was cut short
    if (round.n === 1 && task.testFirst && !round.red?.ok) await this.writeFailingTests(task, t, cwd);

    const redSha = t.rounds[0].red?.sha, testFiles = redSha ? await changed(cwd, t.base, redSha) : [];
    if (t.session && t.context?.pct >= this.cfg.contextLimit) this.emit('handoff', { task: task.id, pct: t.context.pct });
    const fresh = !t.session, before = await head(cwd);
    const last = t.rounds.at(-2);
    const prompt = last ? prompts.fix(task, this.cfg, { fresh, feedback: feedback(last), diff: fresh ? await this.diff(t, cwd) : '' })
      : prompts.build(task, this.cfg, { fresh, testFiles });
    await this.agent('build', task, t, prompt, cwd);
    // The builder may not move the goalposts it was given in round one.
    if (round.n === 1 && redSha) await git(cwd, 'checkout', redSha, '--', ...testFiles);
    const sha = await commitAll(cwd, round.n === 1 ? task.title : `${task.title} (round ${round.n})`) || await head(cwd);
    if (sha === before) throw new Attention('The builder finished without changing any file.');
    // What the new round changed is kept, so the dashboard can show how a problem was fixed.
    const fix = last ? (await git(cwd, 'diff', '--no-color', '--no-ext-diff', before, sha)).slice(0, 6000) : undefined;
    this.emit('commit', { task: task.id, round: round.n, sha, fix, ...await size(cwd, t.base) });
  }

  async writeFailingTests(task, t, cwd) {
    await git(cwd, 'reset', '--hard', '-q', t.base);
    for (let attempt = 1; ; attempt++) {
      await this.agent('test', task, t, attempt === 1 ? prompts.writeTests(task, this.cfg) : prompts.testsPassed(this.cfg), cwd);
      await addAll(cwd);
      const wrote = !!(await git(cwd, 'status', '--porcelain'));
      const failed = wrote && (await this.command(this.cfg.test, cwd)).code !== 0;
      if (failed) { this.emit('red', { task: task.id, round: 1, ok: true, sha: await commitAll(cwd, `Failing test: ${task.title}`) }); return; }
      this.emit('red', { task: task.id, round: 1, ok: false });
      if (attempt === 2) throw new Attention('The new tests pass without the feature, so they prove nothing.');
    }
  }

  async agent(role, task, t, prompt, cwd) {
    const round = t.rounds.length, session = role.startsWith('review-') ? null : t.session;
    this.emit('agent.started', { task: task.id, round, role, resumed: !!session });
    let shown = -1;
    const onContext = role.startsWith('review-') ? null : ({ used, window }) => {
      const pct = Math.round(used / window * 1000) / 10;
      if (Math.abs(pct - shown) >= 0.5) { shown = pct; this.emit('agent.context', { task: task.id, used, window, pct, limit: this.cfg.contextLimit }); }
    };
    const a = await ask(this.cfg, { role, task: task.id, round, prompt, session, cwd, onContext });
    if (this.stopping) throw new Error('stopped');
    this.emit('agent.finished', { task: task.id, round, role, ok: a.ok, session: a.session, cost: a.cost, error: a.error });
    if (!a.ok && !role.startsWith('review-')) throw new Attention(`The ${role === 'test' ? 'test writer' : 'builder'} failed: ${a.error}`);
    return a;
  }

  async diff(t, cwd) {
    const text = await git(cwd, 'diff', t.base, 'HEAD');
    return text.length > 150e3 ? text.slice(0, 150e3) + '\n[The diff is longer than this. Read the changed files for the rest.]' : text;
  }

  // 3. Prove: the tests first, because they are free, then four reviewers at the same time.
  async prove(task, t, round, cwd) {
    const sha = round.commit.sha, vote = (name, v) => this.emit('check', { task: task.id, round: round.n, name, ...v });
    await git(cwd, 'reset', '--hard', '-q', sha);
    if (!round.tests?.ok) {
      const r = await this.command(this.cfg.test, cwd);
      if (this.stopping) throw new Error('stopped');
      this.emit('tests', { task: task.id, round: round.n, ok: r.code === 0, output: r.code === 0 ? '' : tail(r.out + r.err) });
    }
    if (!round.tests.ok) {
      vote('behaviour', { vote: 'reject', summary: 'The test suite fails.' });
      for (const name of CHECKS.slice(1)) vote(name, { vote: 'skipped', summary: 'Not asked, because the tests fail.' });
    } else {
      const diff = await this.diff(t, cwd), touched = (await changed(cwd, t.base)).filter(f => this.cfg.protected.some(p => f === p || (p.endsWith('/') && f.startsWith(p))));
      await Promise.all(CHECKS.filter(n => !['approve', 'reject'].includes(round.checks[n]?.vote)).map(async name => {
        if (name === 'security' && touched.length) {
          return vote(name, { vote: 'reject', summary: 'The change edits protected files.', findings: touched.map(f => ({ severity: 'blocker', where: f, problem: 'Agents may not change this path.' })) });
        }
        vote(name, { vote: 'running' });
        const v = await this.verdict(`review-${name}`, task, t, prompts.review(name, task, diff), cwd);
        const promises = v && name === 'behaviour' ? await this.evidence(task, t, sha, v.promises, cwd) : undefined;
        vote(name, v ? { vote: v.approve ? 'approve' : 'reject', summary: v.summary, findings: v.findings, promises } : { vote: 'error', summary: 'The reviewer gave no usable verdict twice.' });
      }));
      if (Object.values(round.checks).some(c => c.vote === 'error')) throw new Attention('A reviewer gave no usable verdict twice.');
      // The verdicts are about one commit. If the folder moved under the reviewers, they are void.
      if (await head(cwd) !== sha || await git(cwd, 'status', '--porcelain', '--untracked-files=no')) throw new Attention('The code changed while it was being reviewed.');
    }
    const approvals = CHECKS.filter(n => round.checks[n].vote === 'approve').length;
    this.emit('gate', { task: task.id, round: round.n, approvals, passed: approvals === CHECKS.length, sha });
  }

  // The reviewer names a test for each promise. The controller looks it up, because a name is easy to invent.
  async evidence(task, t, sha, promises, cwd) {
    const flat = s => s.replace(/\s+/g, ' ').trim(), at = (commit, file) => git(cwd, 'show', `${commit}:${file}`).catch(() => '');
    const red = t.rounds[0].red?.sha, out = [];
    for (const p of promises) {
      const known = !!p.file && !!p.test && isTest(p.file), found = known && (await at(sha, p.file)).includes(p.test);
      out.push({ says: p.says, quote: p.quote && flat(task.body).includes(flat(p.quote)) ? p.quote : '',
        ...(found && { file: p.file, test: p.test, first: !!red && (await at(red, p.file)).includes(p.test) }) });
    }
    return out;
  }

  // 4. Deliver: exactly the commit the gate approved. Merging stays with a person.
  async deliver(task, t, round, cwd) {
    if (!t.delivery) this.emit('delivery', { task: task.id, sha: round.gate.sha, ...await deliver(this.cfg, task, t, round, cwd) });
    if (t.delivery.mode !== 'github') return;
    const ci = await watchCi(t.delivery.url, cwd, state => { if (t.delivery.ci !== state) this.emit('ci', { task: task.id, state }); }, () => this.stopping);
    if (this.stopping) throw new Error('stopped');
    if (ci === 'fail') throw new Attention('The pull request is open, but its CI fails.');
  }
}

function feedback(round) {
  if (!round.tests.ok) return `<test-output>\n${round.tests.output}\n</test-output>`;
  return CHECKS.filter(n => round.checks[n].vote === 'reject').map(n => {
    const c = round.checks[n];
    return `<review name="${n}">\n${c.summary}\n${c.findings.map(f => `- ${f.severity}: ${f.where}: ${f.problem}`).join('\n')}\n</review>`;
  }).join('\n');
}
