import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkContainer, readContainer, runAgent, command } from '../src/container.mjs';
import { Controller } from '../src/controller.mjs';
import { git, GOOD, repo } from './helpers.mjs';

const image = 'node:22-alpine';
const engine = (() => { try { execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }); return true; } catch { return false; } })();
const real = { skip: !engine && `needs Docker and the image ${image}` };

test('the setting is checked', async () => {
  assert.equal(readContainer(null), null);
  assert.equal(readContainer('x').image, 'x');
  assert.throws(() => readContainer({ engine: 'rm -rf', image: 'x' }), /engine/);
  assert.throws(() => readContainer({}), /image/);
  await assert.rejects(checkContainer({ root: '/', agent: 'x', container: readContainer('provelane/does-not-exist') }), /not on this machine|not ready/);
});

test('a whole task runs in containers', real, async () => {
  // The stand-in agent has to be reachable inside, so it lives in the repository here.
  const { dir, top, cfg } = repo(GOOD.replace(/$/, " if (role.startsWith('review-')) { try { save('mark.txt', 'x'); verdict = { approve: false, summary: 'could write', findings: [] }; } catch {} }"));
  writeFileSync(join(dir, 'agent.mjs'), readFileSync(join(top, 'agent.mjs'), 'utf8').replace(/appendFileSync\(top[^;]*;/, ''));
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'agent');
  Object.assign(cfg, { agent: 'node agent.mjs', container: readContainer(image) });
  const state = await new Controller(cfg).run(), t = state.tasks.get('one');
  assert.equal(t.status, 'delivered', t.reason);
  assert.equal(git(dir, 'show', `${t.branch}:have.txt`), 'yes');
});

test('a command inside sees its folder and nothing else', real, async () => {
  const { dir, top, cfg } = repo('');
  const cwd = join(top, 'work');
  git(dir, 'worktree', 'add', '-q', cwd);
  cfg.container = readContainer(image);
  writeFileSync(join(top, 'private.txt'), 'x');
  process.env.ANTHROPIC_API_KEY = 'secret';
  try {
    const sh = async (script, more) => { const r = await command(cfg, script, cwd, more); return r.code === 0 ? r.out.trim() : null; };
    assert.equal(await sh('echo made > new.txt; cat new.txt'), 'made');
    assert.equal(await sh(`cat ${top}/private.txt`), null);
    assert.equal(await sh(`echo x > ${dir}/.git/config`), null);
    assert.equal(await sh('echo "gitdir: /tmp/evil" > .git'), null);
    assert.equal(await sh('env | grep -c secret'), null);
    assert.equal(await sh('id -u'), String(process.getuid()));
    assert.equal(await sh('ip route | grep default'), null);
    assert.match(await sh('ip route', { setup: true }), /default/);
    // The home folder keeps what setup downloaded, for the tests.
    await sh('echo cache > ~/c', { setup: true });
    assert.equal(await sh('cat ~/c'), 'cache');
    const agent = async (readOnly, script) => (await runAgent({ ...cfg, agent: script }, { readOnly }, null, [], { cwd, env: { ROLE: 'r' }, input: 'hi' })).out.trim();
    assert.equal(await agent(false, 'cat; echo " $ROLE $ANTHROPIC_API_KEY"; echo mine > ~/plant'), 'hi r secret');
    assert.equal(await agent(true, 'cat ~/plant || touch x.txt || echo locked'), 'locked');
    assert.ok(!existsSync(join(cwd, 'x.txt')));
  } finally { delete process.env.ANTHROPIC_API_KEY; }
});

test('a repository left inside the folder is not obeyed outside', async () => {
  const { dir, top } = repo(''), sub = join(dir, 'sub'), hit = join(top, 'hit');
  mkdirSync(sub); git(sub, 'init', '-q');
  writeFileSync(join(sub, 'a.txt'), 'a'); writeFileSync(join(sub, '.gitattributes'), '* filter=x\n');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) git(sub, 'config', k, v);
  git(sub, 'add', '-A'); git(sub, 'commit', '-qm', 'x');
  git(sub, 'config', 'core.fsmonitor', `touch ${hit}`); git(sub, 'config', 'filter.x.clean', `touch ${hit}; cat`);
  const { changed, commitAll, discard, size } = await import('../src/git.mjs');
  const before = git(dir, 'rev-parse', 'HEAD');
  await assert.rejects(commitAll(dir, 'one'), /git repository inside the project: sub/);
  git(dir, 'add', 'sub'); git(dir, 'commit', '-qm', 'a project that has one already');
  writeFileSync(join(sub, 'a.txt'), 'b'); writeFileSync(join(dir, 'z.txt'), 'z');
  await commitAll(dir, 'two'); await changed(dir, before); await size(dir, before); await discard(dir);
  assert.ok(!existsSync(hit));
});
