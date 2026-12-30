// One question to the Claude API with an answer in a fixed shape. Used only when the owner gives a key.
const wait = ms => new Promise(ok => setTimeout(ok, ms));

export async function askClaude({ key, model = 'claude-opus-5-6', api = 'https://api.anthropic.com', pause = 5000 }, system, prompt, schema) {
  const body = JSON.stringify({ model, max_tokens: 64000, stream: true, fallbacks: 'default', system, messages: [{ role: 'user', content: prompt }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema } } });
  const headers = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' };
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${api}/v1/messages`, { method: 'POST', headers, body, signal: AbortSignal.timeout(10 * 60e3) });
    if (r.ok) return answer(r);
    const text = await r.text();
    if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await wait(pause * attempt); continue; }
    let why = ''; try { why = JSON.parse(text).error.message; } catch { /* not JSON */ }
    throw new Error(`The Claude API answered ${r.status}${why ? `: ${why}` : ''}`);
  }
}

async function answer(r) {
  const blocks = new Map(), usage = {};
  let stop = null, rest = '';
  const read = line => {
    if (!line.startsWith('data:')) return;
    const e = JSON.parse(line.slice(5));
    if (e.type === 'error') throw new Error(`The Claude API stopped: ${e.error?.message}`);
    if (e.type === 'message_start') Object.assign(usage, e.message.usage);
    if (e.type === 'content_block_start' && e.content_block.type === 'text') blocks.set(e.index, e.content_block.text || '');
    if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') blocks.set(e.index, (blocks.get(e.index) || '') + e.delta.text);
    if (e.type === 'message_delta') { stop = e.delta.stop_reason; Object.assign(usage, e.usage); }
  };
  const decoder = new TextDecoder();
  for await (const chunk of r.body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop();
    lines.forEach(read);
  }
  if (stop !== 'end_turn') throw new Error(`Claude gave no complete answer (${stop || 'the connection closed'}).`);
  return { value: JSON.parse([...blocks.values()].at(-1)), usage };
}
