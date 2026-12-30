import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { init, load } from '../src/config.mjs';

process.env.PROVELANE_DEMO_SPEED = '0';
export const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'provelane-test-')));
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A repository with one task and an agent whose behaviour is the given JavaScript.
// The code sees: role, round, session, save(file, text), read(file), answer(verdict).
export function repo(agentCode, config = {}) {
  const top = temp(), dir = join(top, 'app'), agent = join(top, 'agent.mjs');
  process.env.PROVELANE_WORKTREES = join(top, 'worktrees');
  writeFileSync(agent, `import { writeFileSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs'; import { dirname } from 'node:path';
const { PROVELANE_ROLE: role, PROVELANE_ROUND: round, PROVELANE_SESSION: session } = process.env, top = ${JSON.stringify(top)};
const prompt = readFileSync(0, 'utf8'); appendFileSync(top + '/calls.log', JSON.stringify({ role, round, session, prompt }) + '\\n');
const save = (f, t) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); };
const result = o => console.log(JSON.stringify({ type: 'result', session_id: session || role + '-' + round, is_error: false, result: '', ...o }));
let verdict = { approve: true, summary: 'fine', findings: [] }, used = 1000;
${agentCode}
if (role.startsWith('review-')) result({ structured_output: verdict });
else { console.log(JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: used } } })); result({}); }
`);
  mkdirSync(dir);
  init(dir, { test: 'node check.mjs', agent: `"${process.execPath}" "${agent}"`, ...config });
  writeFileSync(join(dir, 'check.mjs'), "import { existsSync, readFileSync } from 'node:fs';\nif (existsSync('want.txt') && (!existsSync('have.txt') || readFileSync('have.txt', 'utf8') !== readFileSync('want.txt', 'utf8'))) { console.log('have.txt is wrong'); process.exit(1); }\n");
  writeFileSync(join(dir, '.provelane/tasks/one.md'), '# Do one thing\n\nDetails.\n');
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'start');
  return { top, dir, cfg: load(dir) };
}

export const GOOD = "if (role === 'test') save('want.txt', 'yes'); if (role === 'build') save('have.txt', 'yes');";

export function fakeGh(top, script) {
  const bin = join(top, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> "${top}/gh.log"\n${script}\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
}
