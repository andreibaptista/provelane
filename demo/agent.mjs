#!/usr/bin/env node
// Stands in for a coding agent. It speaks the same JSON lines as "claude -p --output-format stream-json".
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { library } from './library.mjs';
import { demo, verdict } from './script.mjs';

const { PROVELANE_ROLE: role, PROVELANE_TASK: task, PROVELANE_ROUND: round, PROVELANE_SESSION: session, PROVELANE_DEMO_SPEED: speed = '1' } = process.env;
const pause = s => new Promise(ok => setTimeout(ok, s * 1000 * Number(speed)));
const say = o => console.log(JSON.stringify({ session_id: id, ...o }));
const save = files => { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); } };
const id = session || randomUUID(), script = demo[task], step = script?.rounds?.[round - 1];

if (task.startsWith('learn')) {
  await pause(role === 'review-judge' ? 1.2 : 3);
  const { files = {}, answer } = library.agent(role, Number(task.slice(6)), Number(round));
  save(files);
  say({ type: 'result', is_error: false, result: 'done', structured_output: answer, total_cost_usd: 0 });
  process.exit(0);
}

const from = role === 'test' ? 4 : session ? 12 : 6, to = role === 'test' ? 11 : step?.context;
let structured_output;
if (role.startsWith('review-')) {
  const name = role.slice(7);
  await pause(1.5 + ['clarity', 'security', 'behaviour', 'code'].indexOf(name) * 0.9);
  structured_output = verdict(name === 'ready' ? script : step, name);
} else {
  for (let i = 1; i <= 6; i++) {
    await pause(0.5);
    say({ type: 'assistant', message: { usage: { input_tokens: Math.round((from + (to - from) * i / 6) * 2000) } } });
  }
  save(role === 'test' ? Object.fromEntries([script.test]) : step.files);
}
say({ type: 'result', is_error: false, result: 'done', structured_output, total_cost_usd: 0, modelUsage: { scripted: { contextWindow: 200000, outputTokens: 1 } } });
