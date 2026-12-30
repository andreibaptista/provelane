import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerLocally } from './doubts.mjs';
import { git } from './git.mjs';
import { controllerAlive } from './log.mjs';
import { loadRules, rulesDir, statusAll } from './rules.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));
const FILES = { '/': ['ui/index.html', 'text/html'], '/app.js': ['ui/app.js', 'text/javascript'], '/style.css': ['ui/style.css', 'text/css'], '/icon.svg': ['ui/icon.svg', 'image/svg+xml'], '/fold.mjs': ['src/fold.mjs', 'text/javascript'] };

// It shows files and accepts one kind of change: the answer to a question.
export function serve(cfg, port = 4620) {
  const file = join(cfg.state, 'events.jsonl'), clients = new Set();
  let offset = 0, rest = '', lines = [], reading = false;

  const pull = () => {
    let size; try { size = statSync(file).size; } catch { return; }
    if (reading || size <= offset) return;
    reading = true;
    const chunks = [];
    createReadStream(file, { start: offset, end: size - 1 }).on('data', c => chunks.push(c)).on('error', () => { reading = false; }).on('end', () => {
      const buf = Buffer.concat(chunks), cut = buf.lastIndexOf(10) + 1; // whole lines only
      offset += cut;
      for (const l of buf.subarray(0, cut).toString('utf8').split('\n')) if (l) lines.push(l);
      reading = false;
      clients.forEach(send);
    });
  };
  const send = c => { for (; c.next < lines.length; c.next++) c.res.write(`id: ${c.next}\ndata: ${lines[c.next]}\n\n`); };
  const pulse = () => `event: pulse\ndata: ${JSON.stringify({ alive: controllerAlive(cfg.state), at: new Date().toISOString(), repo: cfg.name, demo: !!cfg.demo, rules: !!cfg.rules, learned: existsSync(join(cfg.state, 'learn.json')) })}\n\n`;

  // Looking at every repository takes a moment, so one answer serves everybody for a few seconds.
  let answer = null, askedAt = 0;
  const rulesStatus = () => {
    if (Date.now() - askedAt > 4000) {
      askedAt = Date.now();
      answer = (async () => { const r = loadRules(rulesDir(cfg)); return { file: r.file, version: r.version, repositories: await statusAll(r) }; })().catch(e => ({ error: e.message, repositories: [] }));
    }
    return answer;
  };

  const server = createServer(async (req, res) => {
    // A web page elsewhere could point its own domain at 127.0.0.1. Its Host header gives it away.
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(host)) return res.writeHead(403).end();
    if (req.method === 'POST' && req.url === '/answer') {
      // Only this page may send it: another site has another Origin, and a plain form cannot send JSON.
      if (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type'] !== 'application/json') return res.writeHead(403).end();
      let body = '';
      for await (const chunk of req) if ((body += chunk).length > 1000) return res.writeHead(413).end();
      try {
        const { id, answer } = JSON.parse(body);
        answerLocally(cfg, id, answer, await git(cfg.root, 'config', 'user.name').catch(() => 'unknown'));
        return res.writeHead(204).end();
      } catch (e) { return res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(e.message); }
    }
    if (req.method !== 'GET') return res.writeHead(405).end();
    const path = req.url.split('?')[0];
    if (path === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const c = { res, next: req.headers['last-event-id'] ? Number(req.headers['last-event-id']) + 1 || 0 : 0 };
      res.write(pulse());
      send(c);
      clients.add(c);
      return req.on('close', () => clients.delete(c));
    }
    if (path === '/learn.json') {
      let body; try { body = readFileSync(join(cfg.state, 'learn.json')); } catch { return res.writeHead(404).end(); }
      return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body);
    }
    if (path === '/rules.json' && cfg.rules) {
      const body = JSON.stringify(await rulesStatus());
      return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body);
    }
    if (!FILES[path]) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': FILES[path][1] + '; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" });
    createReadStream(join(here, FILES[path][0])).pipe(res);
  });
  const timers = [setInterval(pull, 200), setInterval(() => clients.forEach(c => c.res.write(pulse())), 2000)];
  server.on('close', () => timers.forEach(clearInterval));
  return new Promise((ok, no) => server.once('error', no).listen(port, '127.0.0.1', () => ok({ server, url: `http://localhost:${server.address().port}` })));
}
