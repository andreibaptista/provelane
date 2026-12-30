import { runAgent } from './container.mjs';
import { tail } from './proc.mjs';

export const VERDICT = {
  type: 'object', required: ['approve', 'summary', 'findings'], additionalProperties: false,
  properties: {
    approve: { type: 'boolean' },
    summary: { type: 'string' },
    findings: { type: 'array', items: { type: 'object', required: ['severity', 'where', 'problem'], additionalProperties: false,
      properties: { severity: { enum: ['blocker', 'note'] }, where: { type: 'string' }, problem: { type: 'string' } } } },
  },
};

// The behaviour reviewer also lists what the task promises and the test that checks each promise.
const text = { type: 'string' };
export const BEHAVIOUR = { ...VERDICT, required: [...VERDICT.required, 'promises'], properties: { ...VERDICT.properties,
  promises: { type: 'array', items: { type: 'object', required: ['says', 'quote', 'file', 'test'], additionalProperties: false, properties: { says: text, quote: text, file: text, test: text } } } } };

const readOnly = role => role.startsWith('review-') || role === 'study';

export function claudeArgs(cfg, { role, session, schema }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config'];
  const model = readOnly(role) ? cfg.models.review : cfg.models.build;
  if (model) args.push('--model', model);
  if (session) args.push('--resume', session);
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  if (readOnly(role)) {
    // Reviewers can look but not touch. They also skip the settings of the branch they judge.
    args.push('--permission-mode', 'dontAsk', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob',
      '--setting-sources', 'user');
  } else {
    // The first tests are written in a folder without the code, by an agent that cannot run anything.
    args.push('--permission-mode', 'acceptEdits', ...(role === 'cover' ? ['--tools', 'Read,Write,Edit,Grep,Glob', '--setting-sources', 'user'] : ['--allowedTools', `Bash(${cfg.test})`]));
  }
  return args;
}

// Runs one agent turn and reports context use while it works.
export async function ask(cfg, { role, task, round, prompt, session, cwd, onContext, schema = role === 'review-behaviour' ? BEHAVIOUR : role.startsWith('review-') ? VERDICT : null }) {
  const env = { PROVELANE_ROLE: role, PROVELANE_TASK: task, PROVELANE_ROUND: String(round), PROVELANE_SESSION: session || '' };
  let id = session, window = cfg.contextWindow, used = 0, result = null;
  const onLine = line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.session_id) id = m.session_id;
    if (m.type === 'assistant' && m.message?.usage && !m.parent_tool_use_id) {
      const u = m.message.usage;
      const now = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
      if (now) { used = now; onContext?.({ used, window }); }
    }
    if (m.type === 'result') {
      result = m;
      // Helper models can appear here too. The builder's own model is the one that wrote the most.
      const main = Object.values(m.modelUsage || {}).sort((a, b) => (b.outputTokens || 0) - (a.outputTokens || 0))[0];
      if (main?.contextWindow) window = main.contextWindow;
      if (used) onContext?.({ used, window });
    }
  };
  const opts = { cwd, input: prompt, env, minutes: cfg.agentMinutes, onLine };
  const r = await runAgent(cfg, { readOnly: readOnly(role) }, cfg.agent === 'claude' && 'claude', claudeArgs(cfg, { role, session, schema }), opts);
  const ok = r.code === 0 && !!result && !result.is_error;
  return { ok, session: id, used, window, cost: result?.total_cost_usd || 0, text: result?.result || '', structured: result?.structured_output,
    error: ok ? null : r.timedOut ? `No answer after ${cfg.agentMinutes} minutes.` : tail(String(result?.result || r.err || 'The agent stopped without a result.'), 400) };
}

// A verdict counts only if it has the right shape. Anything else is "no vote", never a pass.
export function readVerdict(answer) {
  let v = answer.structured;
  if (!v) { try { v = JSON.parse(answer.text.slice(answer.text.indexOf('{'), answer.text.lastIndexOf('}') + 1)); } catch { return null; } }
  if (typeof v?.approve !== 'boolean' || !Array.isArray(v.findings)) return null;
  const findings = v.findings.map(f => ({ severity: f.severity === 'note' ? 'note' : 'blocker', where: String(f.where || ''), problem: String(f.problem || '') }));
  const promises = Array.isArray(v.promises) ? v.promises.filter(p => p?.says).slice(0, 20).map(p => ({ says: String(p.says), quote: String(p.quote || ''), file: String(p.file || ''), test: String(p.test || '') })) : [];
  return { approve: v.approve && !findings.some(f => f.severity === 'blocker'), summary: String(v.summary || ''), findings, promises };
}
