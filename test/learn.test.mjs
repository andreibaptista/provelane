import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { makeLearnDemo } from '../demo/make.mjs';
import { claudeArgs } from '../src/agent.mjs';
import { load, tasks } from '../src/config.mjs';
import { answerLocally, doubtId, followUp, parseAnswers, settled } from '../src/doubts.mjs';
import { answerOnGitHub, client, comment } from '../src/github.mjs';
import { checkQuotes, citesSource, learn, report } from '../src/learn.mjs';
import { serve } from '../src/server.mjs';
import { git } from './helpers.mjs';

const dir = makeLearnDemo({ mutants: 2 }), cfg = load(dir), learned = learn(cfg);

test('promises become tests, and broken promises become questions', async () => {
  const r = await learned, by = s => r.items.filter(i => i.state === s).map(i => i.n);
  assert.deepEqual([by('proven'), by('observed'), by('doubt'), by('untested')], [[2, 3, 4, 5], [7], [1, 6], []]);
  assert.deepEqual(r.doubts.map(d => [d.item, d.impact]), [[1, 'high'], [6, 'medium']]);
  assert.equal(r.invented, 1);
  const files = git(dir, 'show', '--name-only', '--format=', r.branch).split('\n');
  assert.ok(!files.includes('test/last-day.test.mjs'), 'a failing test is not committed');
  assert.ok(files.includes('.provelane/doubts.json') && files.every(f => !f.startsWith('src/')));
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('answers are saved in the repository and become tasks', async () => {
  const r = await learned, doc = r.doubts.find(d => d.quote);
  answerLocally(cfg, r.doubts.find(d => !d.quote).id, 'bug', 'Ana');
  answerLocally(cfg, doc.id, 'correct', 'Ana');
  const saved = JSON.parse(readFileSync(join(dir, '.provelane/decisions.json'), 'utf8'));
  assert.deepEqual(saved.map(d => [d.answer, d.by]), [['bug', 'Ana'], ['correct', 'Ana']]);
  const [document, fix] = tasks(cfg);
  assert.match(fix.body, /unchanged:[\s\S]*Unconfirmed rule/);
  assert.deepEqual([document.testFirst, document.check, fix.testFirst], [false, false, true]);
  assert.match(report(JSON.parse(readFileSync(join(cfg.state, 'learn.json'), 'utf8'))), /^(?![\s\S]*need a person)/);
});

test('a security question never leaves this machine', async () => {
  const file = join(cfg.state, 'learn.json'), original = readFileSync(file, 'utf8'), r = JSON.parse(original);
  const secret = { ...r.doubts[0], id: 'secret00', says: 'Only admins may delete a reader.', private: true, answer: undefined };
  writeFileSync(file, JSON.stringify({ ...r, doubts: [secret] }));
  assert.ok(!report({ ...r, doubts: [secret] }, { shared: true }).includes('Only admins'));
  const before = readdirSync(join(dir, '.provelane/tasks'));
  answerLocally(cfg, 'secret00', 'bug', 'Ana');
  assert.deepEqual(readdirSync(join(dir, '.provelane/tasks')), before);
  assert.ok(!readFileSync(join(dir, '.provelane/decisions.json'), 'utf8').includes('Only admins'));
  assert.equal(tasks(cfg).find(t => t.id === 'fix-secret00').private, true);
  writeFileSync(file, original);
});

test('an answer holds until that part of the code changes', () => {
  const d = { id: doubtId({ quote: 'Free for 15 days.' }, 'a.js'), file: 'a.js', snippet: 'if (d < 21)' }, saved = [{ ...d, answer: 'bug' }];
  assert.equal(settled(d, saved, () => 'x\n  if (d  < 21) y').answer, 'bug');
  assert.equal(settled(d, saved, () => 'if (d <= 21) y'), undefined);
});

test('invented quotes and missing sources are caught', () => {
  const docs = new Map([['README.md', 'A **loan** lasts\n21 days.']]), good = { doc: 'README.md', quote: 'A loan lasts 21 days.' };
  assert.equal(checkQuotes([good, { ...good, quote: 'A loan lasts 20 days.' }, { ...good, doc: 'x.md' }], docs).real.length, 1);
  assert.ok(citesSource(good, '# Source: README.md: "A loan lasts\n# 21 days."'));
  assert.ok(!citesSource(good, '// Source: README.md: "21 days"'));
});

test('without a chosen command nothing suggested by the agent is run', async () => {
  const other = makeLearnDemo(), config = join(other, '.provelane/config.json'), c = JSON.parse(readFileSync(config, 'utf8'));
  delete c.test;
  writeFileSync(config, JSON.stringify(c));
  const r = await learn(load(other));
  assert.equal(r.needsCommand, true);
  assert.equal(r.branch, null);
});

test('the test writer cannot run commands', () => {
  const args = claudeArgs(cfg, { role: 'cover' });
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Write,Edit,Grep,Glob');
  assert.ok(!args.some(a => a.startsWith('Bash')));
});

test('the dashboard takes answers only from its own page', async () => {
  const r = await learned, { server, url } = await serve(cfg, 0), send = headers => fetch(`${url}/answer`, { method: 'POST', headers, body: JSON.stringify({ id: r.doubts[0].id, answer: 'unknown' }) });
  try {
    assert.equal((await send({ 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403);
    assert.equal((await send({ 'content-type': 'text/plain', origin: url })).status, 403);
    assert.equal((await send({ 'content-type': 'application/json', origin: url })).status, 204);
  } finally { server.closeAllConnections(); server.close(); }
});

// A small GitHub with one pull request, its files and its comments.
async function fakeGitHub(permission) {
  const files = new Map(), comments = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const path = decodeURIComponent(req.url.split('?')[0]).replace('/repos/a/b/', ''), json = (o, s = 200) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (path === 'pulls/7') return json({ head: { ref: 'provelane/first-tests', repo: { full_name: 'a/b' } } });
    if (path.startsWith('collaborators/')) return json({ permission });
    if (path.startsWith('contents/')) {
      const f = path.slice(9);
      if (req.method === 'PUT') { files.set(f, Buffer.from(JSON.parse(body).content, 'base64').toString()); return json({}); }
      return files.has(f) ? json({ sha: 'x', content: Buffer.from(files.get(f)).toString('base64') }) : json({}, 404);
    }
    if (req.method === 'GET') return json(comments);
    const c = req.method === 'PATCH' ? comments.find(x => path.endsWith(`/${x.id}`)) : comments[comments.push({ id: comments.length + 1, user: { type: 'Bot' } }) - 1];
    c.body = JSON.parse(body).body;
    json(c);
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return { files, comments, server, call: client({ repo: 'a/b', token: 't', api: `http://127.0.0.1:${server.address().port}` }) };
}
const event = body => ({ action: 'created', issue: { number: 7, pull_request: {} }, comment: { body, user: { login: 'ana' } }, repository: { full_name: 'a/b' } });

test('on GitHub only people with write access can answer', async () => {
  const r = await learned, doubts = JSON.stringify(r.doubts);
  const reader = await fakeGitHub('read'), writer = await fakeGitHub('write');
  try {
    reader.files.set('.provelane/doubts.json', doubts);
    writer.files.set('.provelane/doubts.json', doubts);
    assert.match(await answerOnGitHub(reader.call, event('/provelane 1 bug')), /may not answer/);
    assert.equal(reader.files.size, 1);
    await answerOnGitHub(writer.call, event('I looked at both.\n/provelane 1 bug\n/provelane 2 unknown\n/provelane 9 bug'));
    assert.deepEqual(JSON.parse(writer.files.get('.provelane/decisions.json')).map(d => [d.answer, d.by]), [['bug', 'ana'], ['unknown', 'ana']]);
    assert.ok(writer.files.has(`.provelane/tasks/${followUp(r.doubts[0], 'bug').name}`));
    assert.match(writer.comments[0].body, /9: there is no such question/);
  } finally { reader.server.close(); writer.server.close(); }
});

test('the proof keeps one comment up to date', async () => {
  const g = await fakeGitHub('write');
  try {
    await comment(g.call, 7, '<!-- provelane:proof -->\none');
    await comment(g.call, 7, '<!-- provelane:proof -->\ntwo');
    assert.deepEqual(g.comments.map(c => c.body.split('\n')[1]), ['two']);
  } finally { g.server.close(); }
});

test('answers are read line by line', () => {
  assert.deepEqual(parseAnswers('> /provelane 1 bug\n/provelane 2 Correct\nsay /provelane 3 bug'), [{ n: 2, answer: 'correct' }]);
  assert.ok(existsSync(join(dir, 'README.md')));
});

test('a question number can be written as people write it', () => {
  assert.deepEqual(parseAnswers('/provelane #1 bug\n/provelane 2: correct\n/provelane 3. unknown').map(a => a.n), [1, 2, 3]);
  assert.deepEqual(parseAnswers('/provelane #1 maybe\n/provelane #x bug'), []);
});
