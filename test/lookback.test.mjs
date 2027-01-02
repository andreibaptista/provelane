import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { lookback, page, summary, table } from '../src/lookback.mjs';
import { git, temp } from './helpers.mjs';

const TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { max } from '../src/max.mjs';\n";

test('past changes are judged one by one, and a broken environment is not blamed on them', async () => {
  const dir = temp(), commit = (title, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } git(dir, 'add', '-A'); git(dir, 'commit', '-qm', title); };
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  commit('start', { 'package.json': '{ "type": "module", "scripts": { "test": "node --test" } }\n', 'src/max.mjs': 'export const max = (a, b) => a;\n', 'test/max.test.mjs': `${TEST}test('first', () => assert.equal(max(2, 1), 2));\n` });
  commit('tests do not run', { 'src/max.mjs': 'export const max = (a, b) => ;\n' });
  commit('fix <max>', { 'src/max.mjs': 'export const max = (a, b) => a;\n' });
  git(dir, 'checkout', '-qb', 'work');
  commit('on a branch', { 'src/max.mjs': 'export const max = (a, b) => (a > b ? a : b);\n', 'test/max.test.mjs': `${TEST}test('both', () => { assert.equal(max(2, 1), 2); assert.equal(max(1, 2), 2); });\n` });
  git(dir, 'checkout', '-q', 'main'); git(dir, 'merge', '-q', '--no-ff', '-m', 'merge work', 'work');
  commit('only words', { 'README.md': 'Hello\n' });

  const rows = await lookback({ root: dir, test: 'node --test', mutants: 2 });
  assert.deepEqual(rows.map(r => [r.title, r.verdict]), [['merge work', 'proved'], ['fix <max>', 'unproved'], ['tests do not run', 'unknown']]);
  assert.deepEqual([summary(rows).proved, summary(rows).checked], [1, 2]);
  assert.match(table(rows), /1 of 2 changes/);
  assert.match(page(rows, { name: 'app' }), /fix &#60;max&#62;/);
  assert.match(table([]), /No past change/);
  assert.match(table(rows.slice(2)), /--test and --setup/);

  const out = join(temp(), 'page.html'), cli = execFileSync(process.execPath, [new URL('../bin/provelane.mjs', import.meta.url).pathname, 'lookback', '--last', '1', '--out', out], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(cli, /1 of 1 changes/);
  assert.match(readFileSync(out, 'utf8'), /merge work/);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});
