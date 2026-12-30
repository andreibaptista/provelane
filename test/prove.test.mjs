import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { isTest, sensitive } from '../src/files.mjs';
import { mutateLine } from '../src/mutate.mjs';
import { run } from '../src/proc.mjs';
import { markdown, neverRun, prove } from '../src/prove.mjs';
import { git, temp } from './helpers.mjs';

const OLD = { 'package.json': '{ "type": "module" }\n', 'src/max.mjs': 'export const max = (a, b) => a;\n',
  'test/max.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { max } from '../src/max.mjs';\ntest('first', () => assert.equal(max(2, 1), 2));\n" };
const FIX = 'export const max = (a, b) => (a > b ? a : b);\n', TESTED = OLD['test/max.test.mjs'] + "test('second', () => assert.equal(max(1, 2), 2));\n";

function change(files, before = {}) {
  const dir = temp(), write = all => { for (const [f, t] of Object.entries(all)) { if (t === null) { rmSync(join(dir, f)); continue; } mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } };
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  write({ ...OLD, ...before });
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'old');
  git(dir, 'checkout', '-qb', 'change');
  write(files);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'new');
  return dir;
}
const check = (dir, more) => prove({ root: dir, base: 'main', test: 'node --test', mutants: 3, ...more });

test('a tested fix is proved, and nothing is left behind', async () => {
  const dir = change({ 'src/max.mjs': FIX, 'test/max.test.mjs': TESTED }), r = await check(dir);
  assert.equal(r.verdict, 'proved');
  assert.ok(r.mutants.length && r.mutants.every(m => m.noticed));
  assert.equal(git(dir, 'worktree', 'list').split('\n').length, 1);
  assert.match(markdown(r), /New tests, old code \| fail \| as expected/);
});

test('a missing base is reported, not a crash', async () => {
  const r = await check(change({ 'src/max.mjs': FIX }), { base: 'f'.repeat(40) });
  assert.equal(r.verdict, 'unknown');
  assert.match(markdown(r), /fetch-depth: 0/);
});

test('on a slow suite only the changed tests run again, with the same answer', async () => {
  const files = { 'src/max.mjs': FIX, 'test/max.test.mjs': TESTED }, slow = await check(change(files)), fast = await check(change(files), { shortAfter: 0 });
  assert.deepEqual([fast.verdict, fast.mutants, fast.runs.full], [slow.verdict, slow.mutants, 2]);
  assert.ok(slow.runs.full > 2 && fast.runs.short > 2);
  // The changed test does not look at the line, an old one does. The whole suite still gets the last word.
  const other = await check(change({ 'src/max.mjs': FIX, 'test/new.test.mjs': TESTED.replace("test('first', () => assert.equal(max(2, 1), 2));\n", '') }), { shortAfter: 0 });
  assert.equal(other.verdict, 'proved');
});

test('code without a test is not proved', async () => {
  assert.match((await check(change({ 'src/max.mjs': FIX }))).reason, /no new or changed test/);
});

test('a test that passes without the change is not a proof', async () => {
  const r = await check(change({ 'src/max.mjs': FIX, 'test/other.test.mjs': "import test from 'node:test';\ntest('nothing', () => {});\n" }));
  assert.match(r.reason, /also pass without the change/);
});

test('a test command that was switched off is not a proof', async () => {
  const off = JSON.stringify({ type: 'module', scripts: { test: 'exit 0' } }), on = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
  const r = await check(change({ 'src/max.mjs': FIX, 'test/max.test.mjs': TESTED, 'package.json': off }, { 'package.json': on }), { test: 'npm test' });
  assert.equal(r.verdict, 'unproved');
});

test('tests that were already red say nothing', async () => {
  const red = "import test from 'node:test';\ntest('red', () => { throw new Error('old'); });\n";
  const r = await check(change({ 'src/max.mjs': FIX, 'test/max.test.mjs': TESTED, 'test/red.test.mjs': null }, { 'test/red.test.mjs': red }));
  assert.equal(r.verdict, 'unknown');
  assert.deepEqual(r.removedTests, ['test/red.test.mjs']);
});

test('the code under test sees neither the token nor the report files', async () => {
  Object.assign(process.env, { PROOF_TOKEN: 'secret', GITHUB_OUTPUT: '/tmp/out' });
  try {
    const { out } = await run('env', []);
    assert.ok(!/PROOF_|GITHUB_OUTPUT/.test(out));
  } finally { delete process.env.PROOF_TOKEN; delete process.env.GITHUB_OUTPUT; }
});

test('a change to documents has nothing to prove', async () => {
  assert.equal((await check(change({ 'README.md': 'hello' }))).verdict, 'nothing');
});

test('the command line exits 1 and reads its settings from the base', () => {
  const settings = c => ({ '.provelane/config.json': JSON.stringify(c) });
  const dir = change({ 'src/max.mjs': FIX, ...settings({ test: 'exit 0' }) }, settings({ test: 'node --test' }));
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  assert.throws(() => execFileSync(process.execPath, [join(import.meta.dirname, '../bin/provelane.mjs'), 'prove', '--base', 'main', '--json'], { cwd: dir, env, stdio: 'pipe' }), e => e.status === 1 && JSON.parse(e.stdout).verdict === 'unproved');
});

test('text from the change cannot break out of the report', () => {
  const r = { verdict: 'proved', reason: 'x', head: 'a'.repeat(40), steps: { after: { ok: false, output: '~~~~\n# hi' } }, mutants: [{ file: 'a`\n# b', line: 1, after: '`x`', noticed: false }], removedTests: [], sensitive: [] };
  assert.ok(!markdown(r).split('\n').some((l, i, all) => l.startsWith('# b')));
  assert.equal(markdown(r).match(/^~~~~/gm).length, 2);
});

test('lines are broken in ways that stay valid', () => {
  assert.equal(mutateLine('if (a <= b) {'), 'if (a > b) {');
  assert.equal(mutateLine('const f = x => x >= 3;'), 'const f = x => x < 3;');
  assert.equal(mutateLine("say('1 + 1');"), null);
  assert.equal(mutateLine("import x from 'y1';"), null);
  assert.equal(mutateLine('  total = 5  // was 4'), '  total = 6  // was 4');
  assert.equal(mutateLine('if a and b:', '.py'), 'if a or b:');
});

test('files are told apart by their path', () => {
  assert.ok(['test/a.mjs', 'src/a.spec.ts', 'pkg/a_test.go', 'tests/test_a.py', 'src/ATest.java'].every(isTest));
  assert.ok(!['src/latest.js', 'src/contest/a.py', 'src/attest.go'].some(isTest));
  assert.equal(sensitive('src/authors.js'), null);
  assert.equal(sensitive('src/BillingService.java'), 'billing');
  assert.deepEqual([...neverRun('SF:/w/src/a.js\nDA:1,3\nDA:2,0\nend_of_record', '/w').get('src/a.js')], [2]);
});
