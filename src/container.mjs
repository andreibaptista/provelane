// Runs agents and the commands they influence inside a container. It sees the task's own folder, a home
// folder that is not yours, and the repository's history without the right to change it.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from './git.mjs';
import { run } from './proc.mjs';

const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'];

export function readContainer(value) {
  if (!value) return null;
  const c = { engine: 'docker', testNetwork: false, env: [], args: [], ...(typeof value === 'string' ? { image: value } : value) };
  if (!c.image || typeof c.image !== 'string') throw new Error('config.json: "container" needs an "image".');
  if (!['docker', 'podman'].includes(c.engine)) throw new Error('config.json: "container.engine" must be "docker" or "podman".');
  return c;
}

export async function checkContainer(cfg) {
  const c = cfg.container;
  if (!c) return;
  const seen = await run(c.engine, ['image', 'inspect', c.image], { cwd: cfg.root, minutes: 1 });
  if (seen.code !== 0) throw new Error(/No such image|not known|not found: /i.test(seen.err) ? `The image "${c.image}" is not on this machine. Build or pull it first.` : `${c.engine} is not ready: ${seen.err.trim().split('\n').at(-1)}`);
  if (cfg.agent === 'claude' && !KEYS.some(k => process.env[k] && k !== 'ANTHROPIC_BASE_URL')) throw new Error('In a container, Claude Code cannot use the sign-in of this machine. Set ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN from "claude setup-token".');
}

const mount = (src, readOnly) => ['--mount', `type=bind,src=${src},dst=${src}${readOnly ? ',readonly' : ''}`];

async function args(cfg, { cwd, home, network, readOnly, names }) {
  const c = cfg.container, out = ['run', '--rm', '-i', '--init', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '2048', '--user', `${process.getuid()}:${process.getgid()}`,
    ...(network ? [] : ['--network', 'none']), ...mount(cwd, readOnly), '--mount', `type=bind,src=${home},dst=/home/agent`, '-e', 'HOME=/home/agent', '-w', cwd];
  if (existsSync(join(cwd, '.git'))) {
    // The link to the repository stays out of reach. Rewritten, it could make git outside run a program of the agent's choice.
    out.push(...mount(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'), true), ...mount(join(cwd, '.git'), true), '-e', 'GIT_OPTIONAL_LOCKS=0');
  }
  // Only the names go on the command line. The values stay out of the process list.
  for (const n of [...names, ...c.env]) if (process.env[n] !== undefined || names.includes(n)) out.push('-e', n);
  return [...out, ...c.args, c.image];
}

// The agent. A reviewer gets a fresh home and cannot write, so a builder has no way to leave it instructions.
export async function runAgent(cfg, { readOnly }, program, list, opts) {
  if (!cfg.container) return program ? run(program, list, opts) : run(cfg.agent, [], { ...opts, shell: true });
  const home = readOnly ? mkdtempSync(join(tmpdir(), 'provelane-home-')) : `${opts.cwd}.agent`;
  mkdirSync(home, { recursive: true });
  const names = [...Object.keys(opts.env), ...KEYS.filter(k => process.env[k])];
  try { return await run(cfg.container.engine, [...await args(cfg, { cwd: opts.cwd, home, network: true, readOnly, names }), ...(program ? [program, ...list] : ['sh', '-c', cfg.agent])], opts); } finally { if (readOnly) rmSync(home, { recursive: true, force: true }); }
}

// Setup and tests. The tests run code an agent just wrote, so they get no key and, unless asked for, no network.
export async function command(cfg, cmd, cwd, { setup = false } = {}) {
  const opts = { cwd, minutes: cfg.testMinutes };
  if (!cfg.container) return run(cmd, [], { ...opts, shell: true });
  const home = `${cwd}.tools`;
  mkdirSync(home, { recursive: true });
  return run(cfg.container.engine, [...await args(cfg, { cwd, home, network: setup || cfg.container.testNetwork, readOnly: false, names: [] }), 'sh', '-c', cmd], opts);
}
