import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { claudeArgs, readVerdict } from '../src/agent.mjs';
import { defaults, parseTask } from '../src/config.mjs';
import { Log } from '../src/log.mjs';
import { serve } from '../src/server.mjs';
import { temp } from './helpers.mjs';

const get = (port, path, headers = {}, method = 'GET') => new Promise(ok => {
  const r = request({ host: '127.0.0.1', port, path, headers, method }, res => { let body = ''; res.on('data', d => { body += d; if (path === '/events' && body.includes('"b"')) r.destroy(); }).on('close', () => ok({ status: res.statusCode, body })); });
  r.on('error', () => {}).end();
});

test('the dashboard is local, read-only and streams new events', async () => {
  const log = new Log(temp()), { server } = await serve({ state: log.file.replace('/events.jsonl', ''), name: 'app' }, 0), { port } = server.address();
  try {
    assert.equal((await get(port, '/')).status, 200);
    assert.equal((await get(port, '/', { host: 'evil.example' })).status, 403);
    assert.equal((await get(port, '/', {}, 'POST')).status, 405);
    assert.equal((await get(port, '/../package.json')).status, 404);
    log.append('task.queued', { task: 'a', title: 'a' });
    const stream = get(port, '/events');
    setTimeout(() => log.append('task.queued', { task: 'b', title: 'b' }), 300);
    const { body } = await stream;
    assert.match(body, /id: 0[\s\S]*"a"[\s\S]*id: 1[\s\S]*"b"/);
  } finally { server.closeAllConnections(); server.close(); }
});

test('reviewers get read-only tools and builders do not get a free shell', () => {
  const review = claudeArgs(defaults, { role: 'review-code' }), build = claudeArgs(defaults, { role: 'build', session: 'abc' });
  assert.equal(review[review.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.equal(build[build.indexOf('--allowedTools') + 1], 'Bash(npm test)');
  assert.equal(build[build.indexOf('--resume') + 1], 'abc');
});

test('verdicts can also arrive as text', () => {
  assert.equal(readVerdict({ text: 'Here:\n{"approve":true,"summary":"ok","findings":[]}' }).approve, true);
  assert.equal(readVerdict({ text: 'Looks good to me!' }), null);
});

test('tasks are Markdown files', () => {
  const t = parseTask('01-x', '---\ntest-first: no\n---\n# Fix the typo\n\nIn the footer.');
  assert.deepEqual([t.title, t.testFirst], ['Fix the typo', false]);
  assert.throws(() => parseTask('../x', '# x'), /letters/);
});
