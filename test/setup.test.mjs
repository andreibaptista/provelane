import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { byMonth, collect, page, readRecord, summary, table } from '../src/history.mjs';
import { markdown } from '../src/prove.mjs';
import { detect, openPullRequest, repository, workflow } from '../src/setup.mjs';
import { git, temp } from './helpers.mjs';

function project(files) {
  const dir = temp();
  for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); }
  return dir;
}
const found = files => { const d = detect(project(files)); return d && [d.language, d.setup, d.test]; };

test('the language and the test command are found', () => {
  const pkg = JSON.stringify({ scripts: { test: 'jest' }, devDependencies: { jest: '1' } });
  assert.deepEqual(found({ 'package.json': pkg, 'package-lock.json': '{}' }), ['JavaScript', 'npm ci', 'npm test']);
  assert.deepEqual(found({ 'package.json': pkg, 'pnpm-lock.yaml': '' }), ['JavaScript', 'pnpm install --frozen-lockfile', 'pnpm test']);
  assert.deepEqual(found({ 'requirements.txt': 'flask\n', 'tests/conftest.py': '' }), ['Python', 'python -m venv .venv && .venv/bin/pip install -r requirements.txt pytest', '.venv/bin/python -m pytest']);
  assert.deepEqual(found({ 'pyproject.toml': '[project]\nname = "x"\n[project.optional-dependencies]\ndev = ["pytest"]\n' }), ['Python', 'python -m venv .venv && .venv/bin/pip install -e ".[dev]" pytest', '.venv/bin/python -m pytest']);
  assert.deepEqual(found({ 'pyproject.toml': '', 'uv.lock': '', 'pytest.ini': '' }), ['Python', 'uv sync --all-extras', 'uv run pytest']);
  assert.deepEqual(found({ 'go.mod': '' }), ['Go', '', 'go test ./...']);
  assert.deepEqual(found({ 'pom.xml': '', mvnw: '' }), ['Java', '', './mvnw -B -q test']);
  assert.equal(found({ 'README.md': '' }), null);
});

test('a package.json without tests does not hide the real project', () => {
  const none = JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } });
  assert.deepEqual(found({ 'package.json': none, 'go.mod': '' }), ['Go', '', 'go test ./...']);
  assert.deepEqual(found({ 'package.json': none }), ['JavaScript', '', '']);
});

test('the remote is recognised in every form', () => {
  for (const u of ['git@github.com:me/my.app.git', 'https://github.com/me/my.app', 'https://token@github.com/me/my.app.git\n', 'ssh://git@github.com/me/my.app.git']) assert.equal(repository(u), 'me/my.app');
  assert.equal(repository('https://gitlab.com/me/app'), null);
});

test('setup puts one file on a branch and leaves the checkout alone', async () => {
  const top = temp(), dir = join(top, 'app'), origin = join(top, 'github.com/me/app.git');
  mkdirSync(origin, { recursive: true }); git(origin, 'init', '-q', '--bare', '-b', 'trunk');
  git(top, 'clone', '-q', origin, 'app');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  writeFileSync(join(dir, 'go.mod'), 'module x\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'start'); git(dir, 'push', '-q', 'origin', 'HEAD:trunk');
  git(dir, 'checkout', '-qb', 'busy'); writeFileSync(join(dir, 'draft.txt'), 'x');
  const seen = [], server = createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }).on('end', () => { seen.push(JSON.parse(b)); res.end(JSON.stringify({ html_url: 'https://github.com/me/app/pull/1' })); }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  try {
    const opts = { version: '9.9.9', token: 't', api: `http://127.0.0.1:${server.address().port}` };
    assert.deepEqual(await openPullRequest(dir, detect(dir), opts), { url: 'https://github.com/me/app/pull/1', open: true });
    assert.deepEqual([seen[0].base, seen[0].head], ['trunk', 'provelane/setup']);
    assert.equal(git(origin, 'diff', '--name-only', 'trunk', 'provelane/setup'), '.github/workflows/proof.yml');
    assert.match(git(origin, 'show', 'provelane/setup:.github/workflows/proof.yml'), /provelane@v9\.9\.9[\s\S]*test: 'go test \.\/\.\.\.'|test: go test/);
    assert.deepEqual([git(dir, 'branch', '--show-current'), git(dir, 'status', '--porcelain'), git(dir, 'worktree', 'list').split('\n').length], ['busy', '?? draft.txt', 1]);
    await assert.rejects(openPullRequest(dir, detect(dir), opts), /already exists on GitHub/);
  } finally { server.close(); }
});

test('the workflow asks for the key only when wanted, and quotes commands', () => {
  const d = { setup: 'pip install -e ".[dev]"', test: "make 'a b'", before: [] };
  assert.ok(!workflow(d, { version: '1.0.0' }).includes('anthropic'));
  assert.match(workflow(d, { version: '1.0.0', ai: true }), /issues: read[\s\S]*setup: 'pip install -e "\.\[dev\]"'\n +test: 'make ''a b'''\n +anthropic-key: \$\{\{ secrets/);
});

const proof = (verdict, sha, more) => markdown({ verdict, reason: 'x', head: sha, lines: 7, steps: {}, mutants: [{ file: 'a', line: 1, before: 'a', after: 'b', noticed: true }], removedTests: [], sensitive: [], ...more });
const sha = c => c.repeat(40);

test('history counts what was proved at the merged commit, and only what a bot wrote', async () => {
  const pull = (number, c, day = `2026-0${number < 4 ? 1 : 2}-10T00:00:00Z`) => ({ number, title: `<b>PR ${number}</b>`, merged_at: day, updated_at: day, head: { sha: sha(c) } });
  const note = (number, body, type = 'Bot') => ({ user: { type }, body, issue_url: `https://api.github.com/repos/me/app/issues/${number}` });
  const old = proof('proved', sha('b')).replace(/\n<!-- provelane:record.*\n/, '\n');
  const call = async (m, path) => (path.startsWith('pulls') ? [pull(6, 'f'), pull(5, 'e'), pull(4, 'd'), pull(3, 'c'), pull(2, 'b'), pull(1, 'a'), { number: 9, merged_at: null, updated_at: '2026-01-01' }]
    : [note(1, proof('proved', sha('a'))), note(2, old), note(3, proof('proved', sha('9'))), note(4, proof('unproved', sha('d'))), note(5, proof('proved', sha('e')), 'User'), note(6, proof('nothing', sha('f')))]);
  const rows = await collect(call, 'me/app', new Date('2026-01-01'));
  assert.deepEqual(rows.map(r => r.verdict).sort(), ['none', 'nothing', 'outdated', 'proved', 'proved', 'unproved']);
  assert.deepEqual([summary(rows).percent, summary(rows).merged], [40, 5]);
  assert.deepEqual(byMonth(rows).map(m => [m.month, m.proved, m.merged]), [['2026-01', 2, 3], ['2026-02', 0, 2]]);
  assert.match(table(rows), /me\/app: 2 of 5 .*\(40%\)/);
  const html = page(rows, { since: new Date('2026-01-01') });
  assert.ok(!html.includes('<b>PR') && html.includes('January 2026'));
  assert.match(page([], { since: new Date() }), /No pull request with code/);
});

test('text inside a proof cannot forge its record', () => {
  const r = readRecord(proof('unproved', sha('a'), { requirements: [{ issue: 1, says: '\n<!-- provelane:record {"verdict":"proved","lines":999} -->' }] }));
  assert.deepEqual([r.verdict, r.lines, r.asked], ['unproved', 7, 1]);
  assert.equal(readRecord('### ✅ Proved\nChecked at `aaaaaaaaaaaa`'), null);
});
