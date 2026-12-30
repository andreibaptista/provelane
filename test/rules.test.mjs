import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadRules, readBlock, status, sync, writeBlock } from '../src/rules.mjs';
import { git, temp } from './helpers.mjs';

function setup(files) {
  const top = temp(), dir = join(top, 'rules');
  mkdirSync(dir);
  writeFileSync(join(dir, 'RULES.md'), 'Rule one.\n');
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ repositories: Object.keys(files).map(n => `../${n}`) }));
  for (const [name, make] of Object.entries(files)) {
    const repo = join(top, name);
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
    writeFileSync(join(repo, 'README.md'), name);
    make(repo, loadRules(dir));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'start');
  }
  return { top, dir, rules: () => loadRules(dir) };
}
const agents = text => (repo, rules) => writeFileSync(join(repo, 'AGENTS.md'), text(rules));

test('the shared part is replaced and the rest of the file stays', () => {
  const one = { text: 'A', version: '559aead08264' }, two = { text: 'B\nC', version: 'aaaaaaaaaaaa' };
  const first = writeBlock('# Mine\n\nLocal.\n', one), second = writeBlock(first, two);
  assert.equal(readBlock(first).edited, false);
  assert.match(second, /\nB\nC\n/);
  assert.ok(second.endsWith('# Mine\n\nLocal.\n'));
  assert.ok(!second.includes('\nA\n'));
});

test('each repository gets the right state', async () => {
  const s = setup({
    good: agents(r => writeBlock('mine', r)), none: () => {}, plain: agents(() => 'mine'),
    edited: agents(r => writeBlock('mine', r).replace('Rule one', 'Rule 1')), broken: agents(r => writeBlock('mine', r).replace(/.*rules end.*/, '')),
  });
  assert.deepEqual((await Promise.all(s.rules().repositories.map(r => status(s.rules(), r)))).map(r => r.state), ['current', 'missing', 'missing', 'edited', 'edited']);
  writeFileSync(join(s.dir, 'RULES.md'), 'Rule two.\n');
  assert.equal((await status(s.rules(), s.rules().repositories[0])).state, 'outdated');
});

test('sync works on a branch, leaves the checkout alone and is safe to repeat', async () => {
  const s = setup({ app: agents(() => '# App\n') }), rules = s.rules(), [repo] = rules.repositories;
  writeFileSync(join(repo.path, 'README.md'), 'unsaved work');
  const done = await sync(rules, repo);
  assert.equal(done.state, 'waiting');
  assert.equal(readFileSync(join(repo.path, 'README.md'), 'utf8'), 'unsaved work');
  assert.equal(readFileSync(join(repo.path, 'AGENTS.md'), 'utf8'), '# App\n');
  assert.equal(git(repo.path, 'worktree', 'list').split('\n').length, 1);
  assert.equal(git(repo.path, 'diff', '--name-only', 'main', done.branch), 'AGENTS.md');
  assert.equal((await sync(rules, repo)).state, 'waiting');
  git(repo.path, 'checkout', '-q', '--', '.');
  git(repo.path, 'merge', '-q', done.branch);
  assert.equal((await status(rules, repo)).state, 'current');
});

test('a local edit is only overwritten with force', async () => {
  const s = setup({ app: agents(r => writeBlock('mine\n', r).replace('Rule one', 'Rule 1')) }), rules = s.rules(), [repo] = rules.repositories;
  assert.equal((await sync(rules, repo)).state, 'edited');
  const forced = await sync(rules, repo, { force: true });
  assert.match(git(repo.path, 'show', `${forced.branch}:AGENTS.md`), /Rule one\.[\s\S]*mine/);
});

test('a linked rules file is never written through', async () => {
  const s = setup({ app: repo => { writeFileSync(join(repo, '..', 'outside.md'), 'outside'); symlinkSync('../outside.md', join(repo, 'AGENTS.md')); } }), rules = s.rules(), [repo] = rules.repositories;
  const r = await sync(rules, repo);
  assert.equal(r.state, 'error');
  assert.match(r.detail, /is a link/);
  assert.equal(readFileSync(join(s.top, 'outside.md'), 'utf8'), 'outside');
  assert.equal(git(repo.path, 'branch', '--list', 'provelane/*'), '');
});
