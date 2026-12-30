import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { makeDemo } from '../demo/make.mjs';
import { load } from '../src/config.mjs';
import { Controller } from '../src/controller.mjs';
import { fold } from '../src/fold.mjs';
import { Log } from '../src/log.mjs';
import { fakeGh, git, GOOD, repo } from './helpers.mjs';

const go = async cfg => (await new Controller(cfg).run()).tasks.get('one');
const calls = top => readFileSync(join(top, 'calls.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));

test('the demo delivers four tasks and hands one to a person', async () => {
  delete process.env.PROVELANE_WORKTREES;
  const dir = makeDemo(), state = await new Controller(load(dir)).run();
  assert.deepEqual([...state.tasks.values()].map(t => [t.status, t.rounds.length]), [['delivered', 1], ['delivered', 2], ['delivered', 3], ['delivered', 1], ['attention', 0]]);
  assert.equal(state.tasks.get('02-save-list').handoffs, 1);
  assert.equal(git(dir, 'status', '--porcelain'), '', 'the main checkout is untouched');
});

test('a test that passes before the code exists stops the task', async () => {
  const { cfg } = repo("if (role === 'test') save('notes.txt', session + round);");
  const t = await go(cfg);
  assert.equal(t.status, 'attention');
  assert.match(t.reason, /prove nothing/);
});

test('the builder cannot rewrite the tests it was given', async () => {
  const { cfg } = repo("if (role === 'test') save('want.txt', 'yes'); if (role === 'build') { save('want.txt', 'no'); save('have.txt', 'no'); }", { maxRounds: 1 });
  const t = await go(cfg);
  assert.equal(t.rounds[0].tests.ok, false);
  assert.equal(git(t.worktree, 'show', 'HEAD:want.txt'), 'yes');
});

test('an unclear task stops before anything is built, and retry checks it again', async () => {
  const { cfg, top, dir } = repo(GOOD + "if (role === 'review-ready' && !prompt.includes('since Monday')) verdict.findings.push({ severity: 'blocker', where: 'task', problem: 'Since when?' });");
  const t = await go(cfg);
  assert.deepEqual([t.status, t.rounds.length, t.ready.vote], ['attention', 0, 'reject']);
  assert.deepEqual(calls(top).map(c => c.role), ['review-ready']);
  writeFileSync(join(dir, '.provelane/tasks/one.md'), '# Do one thing\n\nCount since Monday.\n');
  new Log(cfg.state).append('task.retry', { task: 'one' });
  assert.equal((await go(cfg)).status, 'delivered');
});

test('after the last round a person is asked', async () => {
  const { cfg } = repo(GOOD + "if (role === 'build') save('n.txt', round); if (role === 'review-clarity') verdict.approve = false;");
  const t = await go(cfg);
  assert.equal(t.rounds.length, 3);
  assert.match(t.reason, /after 3 rounds/);
});

test('failing tests go back to the builder without asking the reviewers', async () => {
  const { cfg, top } = repo("if (role === 'test') save('want.txt', 'yes'); if (role === 'build') save('have.txt', round === '1' ? 'no' : 'yes');");
  const t = await go(cfg);
  assert.equal(t.status, 'delivered');
  assert.equal(calls(top).filter(c => c.role.startsWith('review-') && c.round === '1').length, 0);
  assert.match(calls(top).find(c => c.role === 'build' && c.round === '2').prompt, /have\.txt is wrong/);
});

test('a blocker closes the gate even when the reviewer says approve', async () => {
  const { cfg } = repo(GOOD + "if (role === 'review-code') verdict.findings.push({ severity: 'blocker', where: 'x', problem: 'y' });", { maxRounds: 1 });
  const t = await go(cfg);
  assert.equal(t.rounds[0].gate.passed, false);
  assert.equal(t.rounds[0].gate.approvals, 3);
});

test('a verdict without the right shape is never a pass', async () => {
  const { cfg } = repo(GOOD + "if (role === 'review-security') verdict = { looks: 'good' };");
  const t = await go(cfg);
  assert.equal(t.status, 'attention');
  assert.equal(t.rounds[0].checks.security.vote, 'error');
  assert.equal(t.rounds[0].gate, null);
});

test('a change to a protected path is sent back', async () => {
  const { cfg } = repo(GOOD + "if (role === 'build') save('.github/workflows/x.yml', 'x');", { maxRounds: 1 });
  const t = await go(cfg);
  assert.equal(t.rounds[0].checks.security.vote, 'reject');
  assert.equal(t.rounds[0].checks.security.findings[0].where, '.github/workflows/x.yml');
});

test('verdicts are void when the code moved during the review', async () => {
  const { cfg } = repo(GOOD + "if (role === 'review-code') save('have.txt', 'other');");
  assert.match((await go(cfg)).reason, /changed while it was being reviewed/);
});

test('a builder near its context limit hands over with the whole task', async () => {
  const { cfg, top } = repo(GOOD + "if (role === 'build') { used = 150000; save('n.txt', round); } if (role === 'review-code' && round === '1') verdict.approve = false;");
  const t = await go(cfg), second = calls(top).find(c => c.role === 'build' && c.round === '2');
  assert.equal(t.handoffs, 1);
  assert.equal(second.session, '');
  assert.match(second.prompt, /<task id="one">[\s\S]*<work-so-far>/);
});

test('a run that died after the commit continues with the review', async () => {
  const { cfg, top } = repo(GOOD);
  await go(cfg);
  const log = new Log(cfg.state), lines = readFileSync(log.file, 'utf8').split('\n');
  writeFileSync(log.file, lines.slice(0, lines.findIndex(l => l.includes('"type":"commit"')) + 1).join('\n') + '\n{"at":"2027');
  const before = calls(top).length, t = await go(cfg);
  assert.equal(t.status, 'delivered');
  assert.equal(t.rounds.length, 1);
  assert.ok(calls(top).slice(before).every(c => c.role.startsWith('review-')));
});

test('retry gives new rounds and shows the builder the edited task', async () => {
  const { cfg, top, dir } = repo(GOOD + "if (role === 'build') save('n.txt', round); if (role === 'review-behaviour' && round === '1') verdict.approve = false;", { maxRounds: 1 });
  assert.equal((await go(cfg)).status, 'attention');
  writeFileSync(join(dir, '.provelane/tasks/one.md'), '# Do one thing\n\nNow with a deadline.\n');
  new Log(cfg.state).append('task.retry', { task: 'one' });
  assert.equal((await go(cfg)).status, 'delivered');
  assert.match(calls(top).find(c => c.role === 'build' && c.round === '2').prompt, /deadline/);
});

test('github mode pushes the approved commit, opens one pull request and follows CI', async () => {
  const { cfg, top, dir } = repo(GOOD, { deliver: 'github' });
  git(top, 'init', '-q', '--bare', 'origin.git');
  git(dir, 'remote', 'add', 'origin', join(top, 'origin.git'));
  process.env.PROVELANE_CI_SECONDS = '0';
  fakeGh(top, `case "$1 $2" in "pr list") echo '[]';; "pr create") cat > "${top}/body.md"; echo https://github.com/a/b/pull/7;; "pr checks") if [ -f "${top}/ran" ]; then echo '[{"bucket":"pass"}]'; else touch "${top}/ran"; echo '[{"bucket":"pending"}]'; exit 8; fi;; esac`);
  const t = await go(cfg);
  assert.equal(t.status, 'delivered');
  assert.deepEqual([t.delivery.url, t.delivery.ci], ['https://github.com/a/b/pull/7', 'pass']);
  assert.equal(git(join(top, 'origin.git'), 'rev-parse', 'provelane/one'), t.rounds[0].gate.sha);
  assert.match(readFileSync(join(top, 'body.md'), 'utf8'), /4 of 4 approvals/);
});

test('a promise counts as tested only when its test exists', async () => {
  const { cfg } = repo("if (role === 'test') { save('want.txt', 'yes'); save('test/a.test.mjs', \"test('first')\"); } if (role === 'build') { save('have.txt', 'yes'); save('test/b.test.mjs', \"test('later')\"); }"
    + "if (role === 'review-behaviour') verdict.promises = [{ says: 'A', quote: 'Details.', file: 'test/a.test.mjs', test: 'first' }, { says: 'B', quote: 'Not in the task', file: 'test/b.test.mjs', test: 'later' }, { says: 'C', quote: '', file: 'test/a.test.mjs', test: 'invented' }];");
  assert.deepEqual((await go(cfg)).rounds[0].checks.behaviour.promises, [
    { says: 'A', quote: 'Details.', file: 'test/a.test.mjs', test: 'first', first: true },
    { says: 'B', quote: '', file: 'test/b.test.mjs', test: 'later', first: false },
    { says: 'C', quote: '' }]);
});

test('only one controller runs per repository', async () => {
  const { cfg } = repo(GOOD), first = new Controller(cfg).run();
  await assert.rejects(new Controller(cfg).run(), /already running/);
  await first;
  assert.ok(!existsSync(join(cfg.state, 'controller.pid')));
  assert.equal(fold(new Log(cfg.state).read()).tasks.get('one').status, 'delivered');
});
