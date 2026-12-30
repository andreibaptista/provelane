import { createServer } from 'node:http';
createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }).on('end', () => {
  console.log(req.url, req.headers['x-api-key'], b.length);
  const v = { tests: [{ gap: 1, file: 'test/half.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { half } from '../lib/half.mjs';\ntest('half of ten is five', () => assert.equal(half(10), 5));\n", shows: 'Nothing checked the result.' }] };
  const send = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: JSON.stringify(v) } });
  send({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }); res.end(); }); }).listen(8123);
