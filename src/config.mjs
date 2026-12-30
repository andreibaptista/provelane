import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { readContainer } from './container.mjs';

export const defaults = {
  base: 'main',             // branch every task starts from
  setup: '',                // runs once in each new worktree, for example "npm ci"
  test: 'npm test',         // the command that decides whether the code works
  agent: 'claude',          // "claude", or a command that speaks the same JSON lines
  models: { build: '', review: '' },
  deliver: 'branch',        // "branch" keeps the result local, "github" pushes it and opens a pull request
  parallel: 1,              // tasks in flight at once
  readiness: true,          // ask whether the task is clear before anything is built
  rules: '',                // folder with the shared agent rules, shown on the dashboard
  maxRounds: 3,             // builds allowed before a person is asked
  contextLimit: 65,         // percent of the context window that ends a builder session
  contextWindow: 200000,    // used until the agent reports its real window
  mutants: 8,               // lines broken on purpose, to see if the tests notice
  container: null,          // image to run agents, setup and tests in, or { image, engine, testNetwork, env, args }
  only: '',                 // runs some test files, with {files} where they go; common tools need no setting
  coverage: '',             // LCOV file the test command writes, used by "provelane prove"
  sensitive: [],            // extra path prefixes that "provelane prove" flags
  agentMinutes: 30,
  testMinutes: 10,
  protected: ['.provelane/', '.claude/', '.github/', 'CLAUDE.md', 'AGENTS.md'],
};

export function load(root, { optional = false, test = '' } = {}) {
  const dir = join(root, '.provelane'), file = join(dir, 'config.json');
  if (!existsSync(file) && !optional) throw new Error('No .provelane/config.json here. Run "provelane init" first.');
  const user = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (test) user.test = test;
  const cfg = { ...defaults, ...user, models: { ...defaults.models, ...user.models } };
  for (const key of ['parallel', 'maxRounds', 'contextLimit', 'contextWindow', 'agentMinutes', 'testMinutes']) {
    if (!(cfg[key] > 0)) throw new Error(`config.json: "${key}" must be a number above zero.`);
  }
  if (!['branch', 'github'].includes(cfg.deliver)) throw new Error('config.json: "deliver" must be "branch" or "github".');
  if (!cfg.test) throw new Error('config.json: "test" is required. Without it nothing can be proved.');
  const key = createHash('sha256').update(root).digest('hex').slice(0, 8);
  cfg.container = readContainer(cfg.container);
  return { ...cfg, testChosen: !!user.test, root, name: basename(root), dir, state: join(dir, 'state'),
    worktrees: process.env.PROVELANE_WORKTREES || join(homedir(), '.provelane', 'worktrees', `${basename(root)}-${key}`) };
}

// A task is a Markdown file. The file name is its id and the first heading is its title.
export function parseTask(id, text) {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(id)) throw new Error(`Task "${id}": use only letters, digits and dashes in the file name.`);
  const front = text.match(/^---\n([\s\S]*?)\n---\n/), body = front ? text.slice(front[0].length) : text;
  const off = key => new RegExp(`^${key}:\\s*(no|false)\\s*$`, 'm').test(front?.[1] || '');
  return { id, title: body.match(/^#\s+(.+)$/m)?.[1].trim() || id, body: body.trim(), testFirst: !off('test-first'), check: !off('ready-check') };
}

// Tasks about security questions live in the state folder, which git ignores.
export function tasks(cfg) {
  return [[cfg.dir, false], [cfg.state, true]].flatMap(([home, secret]) => {
    const dir = join(home, 'tasks');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter(f => f.endsWith('.md')).sort().map(f => ({ ...parseTask(f.slice(0, -3), readFileSync(join(dir, f), 'utf8')), private: secret }));
  });
}

export function init(root, config = {}) {
  const dir = join(root, '.provelane');
  if (existsSync(join(dir, 'config.json'))) throw new Error('.provelane/config.json already exists.');
  mkdirSync(join(dir, 'tasks'), { recursive: true });
  const { base, setup, test, deliver, maxRounds } = defaults;
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ base, setup, test, deliver, maxRounds, ...config }, null, 2) + '\n');
  writeFileSync(join(dir, '.gitignore'), 'state/\n');
  return dir;
}
