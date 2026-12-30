import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { keyIsSafe, linkedIssues, lookUp, tryOut } from '../src/advise.mjs';
import { askClaude } from '../src/claude.mjs';
import { addLink, markdown, prove } from '../src/prove.mjs';
import { git, temp } from './helpers.mjs';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { max } from '../src/max.mjs';\n";
const FIX = 'export const max = (a, b) => (a > b ? a : b);\n';
const RIGHT = { file: 'test/bigger.test.mjs', content: HEAD + "test('the bigger one wins on the right', () => assert.equal(max(1, 2), 2));\n", shows: 'Nothing checked a bigger second number.' };

function change(files) {
  const dir = temp(), write = all => { for (const [f, t] of Object.entries(all)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } };
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  write({ 'package.json': '{ "type": "module" }\n', 'src/max.mjs': 'export const max = (a, b) => a;\n', 'test/max.test.mjs': HEAD + "test('first', () => assert.equal(max(2, 1), 2));\n" });
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'old');
  git(dir, 'checkout', '-qb', 'change');
  write(files);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'new');
  return dir;
}
const options = dir => ({ root: dir, base: 'main', test: 'node --test', mutants: 3 });

test('a suggested test is kept only if it passes with the change and fails without it', async () => {
  const dir = change({ 'src/max.mjs': FIX }), r = await prove(options(dir));
  assert.equal(r.gaps[0].kind, 'none');
  assert.match(markdown(r), /A test for `src\/max.mjs` \(line 1\)/);
  const useless = { ...RIGHT, file: 'test/a.test.mjs', content: "import test from 'node:test';\ntest('x', () => {});\n" }, wrong = { ...RIGHT, file: 'test/b.test.mjs', content: RIGHT.content.replace('2, 2))', '2, 9))').replace('max(1, 2), 2', 'max(1, 2), 9') };
  assert.deepEqual(await tryOut(options(dir), r, [useless, wrong].map(c => ({ gap: 1, ...c }))), []);
  assert.deepEqual((await tryOut(options(dir), r, [useless, RIGHT].map(c => ({ gap: 1, ...c })))).map(k => k.file), [RIGHT.file]);
  // The project's command would never run this one, however good it is.
  assert.deepEqual(await tryOut({ ...options(dir), test: 'node --test test/m*.test.mjs' }, r, [{ gap: 1, ...RIGHT }]), []);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('for a line that nobody checks, the test has to notice that very line', async () => {
  const dir = change({ 'src/max.mjs': FIX + 'export const big = n => n >= 10;\n', 'test/max.test.mjs': HEAD.replace('{ max }', '{ big, max }') + "test('all', () => { assert.equal(max(1, 2), 2); assert.equal(big(50), true); });\n" });
  const r = await prove({ ...options(dir), mutants: 9 });
  // "n < 10" would be noticed, so the gap is written by hand: the number itself.
  r.gaps = [{ kind: 'line', file: 'src/max.mjs', line: 2, before: 'export const big = n => n >= 10;', after: 'export const big = n => n >= 11;' }];
  const edge = { gap: 1, file: 'test/edge.test.mjs', content: HEAD.replace('{ max }', '{ big }') + "test('ten is big', () => assert.equal(big(10), true));\n", shows: 'Ten itself.' };
  assert.equal((await tryOut(options(dir), r, [{ ...edge, content: edge.content.replaceAll('10', '99') }, edge])).length, 1);
});

test('a suggestion cannot leave the test folders or replace a file', async () => {
  const dir = change({ 'src/max.mjs': FIX }), r = await prove(options(dir));
  for (const file of ['../x.test.mjs', 'src/max.mjs', '.github/test/x.mjs', 'test/max.test.mjs', 'test/$(id).test.mjs']) assert.deepEqual(await tryOut(options(dir), r, [{ ...RIGHT, gap: 1, file }]), [], file);
});

test('issues are found the way GitHub finds them, only in the same repository', () => {
  assert.deepEqual(linkedIssues('Fixes #12, closes: Me/App#3\nresolves https://github.com/me/app/issues/7 and #99', 'me/app'), [12, 3, 7]);
  assert.deepEqual(linkedIssues('fixes other/app#4, see #5', 'me/app'), []);
});

test('the key is never used for a pull request from outside', () => {
  const pull = head => ({ pull_request: { head: { repo: head && { full_name: head } }, base: { repo: { full_name: 'me/app' } } } });
  assert.ok(keyIsSafe('pull_request', pull('me/app')));
  assert.ok(!keyIsSafe('pull_request', pull('stranger/app')));
  assert.ok(!keyIsSafe('pull_request', pull(null)));
  for (const e of ['pull_request_target', 'issue_comment', 'workflow_run']) assert.ok(!keyIsSafe(e, pull('me/app')));
});

test('an invented quote or test does not count', async () => {
  const dir = change({ 'src/max.mjs': FIX, 'test/max.test.mjs': RIGHT.content }), r = { head: git(dir, 'rev-parse', 'HEAD'), tests: ['test/max.test.mjs'] };
  const issues = [{ number: 4, title: 'Max is wrong', body: 'It **should** return the bigger number.\nIt should refuse text.' }];
  const row = { issue: 4, says: 's', quote: 'should return the bigger number', file: 'test/max.test.mjs', test: 'the bigger one wins on the right' };
  const rows = await lookUp(dir, r, issues, [row, { ...row, quote: 'it should be fast' }, { ...row, quote: 'refuse text', test: 'refuses text' }]);
  assert.deepEqual(rows.map(q => q.test), ['the bigger one wins on the right', undefined]);
});

test('text from an AI cannot break out of the comment', () => {
  const r = { verdict: 'unproved', reason: 'x', head: 'a'.repeat(40), steps: {}, mutants: [], removedTests: [], sensitive: [], gaps: [{ kind: 'none', where: [{ file: 'a.js', lines: '1' }] }],
    suggestions: [{ gap: 1, file: 'test/a.test.js', content: '````\n</details>\n# hi', shows: '<!-- provelane:record {} --> @team [x](http://y)' }], requirements: [{ issue: 1, says: 'a | b\n# c', quote: 'q' }] };
  const out = markdown(r);
  assert.match(out, /^`{5}js$/m);
  assert.ok(!/@team|[^\\]\]\(http|http:\/\/y/.test(out));
  assert.equal(out.match(/^<!-- provelane:record/gm).length, 1);
  assert.match(out, /\| a \\\| b # c \| \*\*none found\*\* \|/);
});

test('the link opens a filled-in new file on the right branch', () => {
  const url = new URL(addLink({ repo: 'me/app', branch: 'fix/a#b' }, 'test/x.js', 'a(1) & b'));
  assert.equal(url.pathname, '/me/app/new/fix/a%23b');
  assert.equal(url.searchParams.get('value'), 'a(1) & b');
  assert.equal(addLink({ repo: 'me/app', branch: 'b' }, 'test/x.js', 'x'.repeat(9000)), null);
});

// A stand-in for the Claude API and for GitHub.
async function fake(reply) {
  const seen = [], server = createServer((req, res) => {
    let body = ''; req.on('data', d => { body += d; }).on('end', () => { const call = { method: req.method, url: req.url, headers: req.headers, body: body && JSON.parse(body) }; seen.push(call); reply(call, res); });
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const stream = (res, value, stop = 'end_turn') => {
  const text = JSON.stringify(value), half = text.length >> 1, send = o => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  send({ type: 'message_start', message: { usage: { input_tokens: 5 } } });
  send({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
  send({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  for (const t of [text.slice(0, half), text.slice(half)]) send({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: t } });
  send({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 9 } });
  res.end();
};

test('the API is retried when busy, and a cut answer is an error', async () => {
  let n = 0;
  const api = await fake((c, res) => (++n === 1 ? res.writeHead(529).end('{}') : stream(res, { a: 'é' }, n === 2 ? 'end_turn' : 'max_tokens')));
  try {
    const ask = { key: 'k', api: api.url, pause: 1 };
    assert.deepEqual((await askClaude(ask, 's', 'p', {})).value, { a: 'é' });
    await assert.rejects(askClaude(ask, 's', 'p', {}), /max_tokens/);
  } finally { api.close(); }
});

test('the whole Action: proof, question, trial and one comment', async () => {
  const dir = change({ 'src/max.mjs': FIX + 'if (process.env.PROOF_KEY || process.env.PROOF_TOKEN) throw new Error("a secret is visible");\n' }), top = temp(), file = join(top, 'result.json');
  const api = await fake((c, res) => {
    if (c.url === '/v1/messages') return stream(res, c.body.output_config.format.schema.properties.tests ? { tests: [{ gap: 1, ...RIGHT }] } : { requirements: [{ says: 'The bigger number wins', issue: 4, quote: 'the bigger number', file: '', test: '' }] });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(c.url.includes('/issues/4') ? { title: 'Max', body: 'Return the bigger number.' } : c.method === 'GET' ? [] : {}));
  });
  const repoName = { full_name: 'me/app' }, pull = head => ({ pull_request: { number: 1, body: 'Fixes #4', head: { ref: 'change', repo: head }, base: { repo: repoName } } });
  const { NODE_TEST_CONTEXT, ...clean } = process.env;
  const part = (name, more) => new Promise(ok => execFile(process.execPath, [join(import.meta.dirname, '../bin/provelane.mjs'), 'prove', '--part', name], { cwd: dir,
    env: { ...clean, PROOF_FILE: file, PROOF_BASE: 'main', PROOF_TEST: 'node --test', GITHUB_EVENT_PATH: join(top, 'event.json'), GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'me/app', GITHUB_API_URL: api.url, ANTHROPIC_BASE_URL: api.url, ...more } }, (e, out, err) => ok({ code: e?.code || 0, out, err })));
  try {
    writeFileSync(join(top, 'event.json'), JSON.stringify(pull({ full_name: 'stranger/app' })));
    await part('prove');
    await part('ask', { PROOF_KEY: 'k', PROOF_TOKEN: 't' });
    assert.equal(api.seen.length, 0);

    writeFileSync(join(top, 'event.json'), JSON.stringify(pull(repoName)));
    await part('ask', { PROOF_KEY: 'k', PROOF_TOKEN: 't' });
    assert.equal(api.seen.filter(c => c.headers['x-api-key'] === 'k').length, 2);
    await part('try');
    const { code } = await part('report', { PROOF_TOKEN: 't', PROOF_PR: '1' });
    assert.equal(code, 1);
    const posted = api.seen.filter(c => c.method === 'POST' && c.url.includes('/comments'));
    assert.equal(posted.length, 1);
    assert.match(posted[0].body.body, /A test that closes this gap[\s\S]*Add it to this branch\]\(https:\/\/github.com\/me\/app\/new\/change[\s\S]*What #4 asks for:\*\* 0 of 1 has a test/);
  } finally { api.close(); }
});

test('every input the Action describes is used, and the key stays in one step', () => {
  const text = readFileSync(join(import.meta.dirname, '../action.yml'), 'utf8'), names = [...text.slice(0, text.indexOf('outputs:')).matchAll(/^ {2}([\w-]+): \{/gm)].map(m => m[1]);
  for (const n of names) assert.ok(text.includes(`inputs.${n}`), n);
  const steps = text.slice(text.indexOf('steps:')).split(/^ {4}- /m);
  assert.deepEqual(steps.filter(s => /PROOF_KEY|PROOF_TOKEN/.test(s)).map(s => s.match(/--part (\w+)/)[1]), ['ask', 'report']);
});
