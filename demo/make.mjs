import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init } from '../src/config.mjs';
import { version, writeBlock } from '../src/rules.mjs';
import { library } from './library.mjs';
import { demo } from './script.mjs';

const agent = [process.execPath, fileURLToPath(new URL('agent.mjs', import.meta.url))].map(p => `"${p}"`).join(' ');

function sample(name) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'provelane-demo-'))), dir = join(top, name);
  process.env.PROVELANE_WORKTREES = join(top, 'worktrees');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), `{ "name": "${name}", "type": "module" }\n`);
  return { top, dir };
}

function commit(cwd, message) {
  const git = (...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Provelane demo');
  git('config', 'user.email', 'demo@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-qm', message);
}

// A project with documents, code and no tests. Two promises are broken in the code.
export function makeLearnDemo(config = {}) {
  const { dir } = sample('city-library');
  for (const [file, text] of Object.entries(library.files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); }
  init(dir, { test: 'node --test', agent, demo: true, ...config });
  commit(dir, 'City library');
  return dir;
}

export function makeDemo(config = {}) {
  const { top, dir } = sample('reading-list');
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'test/smoke.test.mjs'), "import test from 'node:test';\n\ntest('the suite runs', () => {});\n");
  init(dir, { test: 'node --test', agent, parallel: 2, demo: true, rules: '../house-rules', ...config });
  for (const [id, t] of Object.entries(demo)) writeFileSync(join(dir, `.provelane/tasks/${id}.md`), `# ${t.title}\n\n${t.brief}\n`);
  makeRules(top);
  commit(dir, 'Reading list');
  return dir;
}

// Four neighbours of the reading list, each in a different state.
function makeRules(top) {
  const rules = text => ({ text, version: version(text) });
  const old = rules('## Shared rules\n\n- Run the tests before you say that you are done.');
  const now = rules(`${old.text}\n- Store every date in UTC. Turn it into local time only on the screen.`);
  const own = name => `# ${name}\n\nNotes that only matter in this repository.\n`;
  const files = {
    catalogue: writeBlock(own('Catalogue'), now), archive: writeBlock(own('Archive'), old),
    'mobile-app': own('Mobile app'), 'back-office': writeBlock(own('Back office'), old).replace('Run the tests', 'Run the quick tests'),
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(top, name));
    writeFileSync(join(top, name, 'AGENTS.md'), text);
    commit(join(top, name), name);
  }
  mkdirSync(join(top, 'house-rules'));
  writeFileSync(join(top, 'house-rules/RULES.md'), now.text + '\n');
  writeFileSync(join(top, 'house-rules/rules.json'), JSON.stringify({ repositories: Object.keys(files).map(n => `../${n}`) }, null, 2) + '\n');
}
