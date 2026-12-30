// Looks at a repository and writes the workflow file that proves its pull requests.
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { client } from './github.mjs';
import { git } from './git.mjs';
import { run } from './proc.mjs';

export const FILE = '.github/workflows/proof.yml', BRANCH = 'provelane/setup';

// Returns { language, setup, test, before } or null. "before" holds the steps that install the language.
export function detect(dir) {
  const has = f => existsSync(join(dir, f)), read = f => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } };
  const files = readdirSync(dir), found = [];
  const step = (uses, w) => `- uses: ${uses}${w ? `\n  with: { ${w} }` : ''}`;
  if (has('package.json')) {
    let pkg = {}; try { pkg = JSON.parse(read('package.json')); } catch { /* reported as no test command */ }
    const written = pkg.scripts?.test, real = written && !/no test specified/.test(written);
    const tool = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
    const version = has('.nvmrc') ? "node-version-file: .nvmrc" : has('.node-version') ? 'node-version-file: .node-version' : 'node-version: lts/*';
    const setup = { pnpm: 'pnpm install --frozen-lockfile', yarn: has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile', bun: 'bun install --frozen-lockfile',
      npm: has('package-lock.json') || has('npm-shrinkwrap.json') ? 'npm ci' : Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length ? 'npm install' : '' }[tool];
    const before = [step('actions/setup-node@v4', version)];
    if (tool === 'pnpm') before.unshift(step('pnpm/action-setup@v4', pkg.packageManager ? '' : 'version: latest'));
    if (tool === 'yarn' && pkg.packageManager) before.push('- run: corepack enable');
    if (tool === 'bun') before.push(step('oven-sh/setup-bun@v2'));
    found.push({ language: 'JavaScript', setup, test: real ? (tool === 'bun' ? 'bun run test' : `${tool} test`) : '', before });
  }
  if (['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'].some(has)) {
    const project = read('pyproject.toml'), needs = files.filter(f => /^(dev-|test-)?requirements[\w-]*\.txt$/.test(f)), all = [project, ...needs.map(read), read('setup.py'), read('setup.cfg'), read('tox.ini'), read('Pipfile')].join('\n');
    const pytest = /pytest/.test(all) || has('pytest.ini') || has('conftest.py') || has('tests/conftest.py'), command = pytest ? 'pytest' : 'python -m unittest';
    const python = step('actions/setup-python@v5', has('.python-version') ? 'python-version-file: .python-version' : 'python-version: 3.x');
    if (has('uv.lock')) found.push({ language: 'Python', setup: 'uv sync --all-extras', test: `uv run ${command}`, before: [step('astral-sh/setup-uv@v5')] });
    else if (has('poetry.lock')) found.push({ language: 'Python', setup: 'poetry install', test: `poetry run ${command}`, before: [python, '- run: pipx install poetry'] });
    else {
      const extra = project.match(/^\[project\.optional-dependencies\]\s*\n(?:.*\n)*?\s*(dev|tests?)\s*=/m)?.[1];
      const parts = [...needs.map(f => `-r ${f}`), ...(!needs.length && (/^\[(project|build-system)\]/m.test(project) || has('setup.py')) ? [`-e ".${extra ? `[${extra}]` : ''}"`] : []), ...(pytest ? ['pytest'] : [])];
      // Each version gets an environment of its own, so that the old code never runs with the new packages.
      const own = 'python -m venv .venv';
      found.push({ language: 'Python', setup: parts.length ? `${own} && .venv/bin/pip install ${parts.join(' ')}` : '', test: parts.length ? `.venv/bin/python -m ${pytest ? 'pytest' : 'unittest'}` : command, before: [python] });
    }
  }
  if (has('go.mod')) found.push({ language: 'Go', setup: '', test: 'go test ./...', before: [step('actions/setup-go@v5', 'go-version-file: go.mod')] });
  if (has('Cargo.toml')) found.push({ language: 'Rust', setup: '', test: 'cargo test', before: [] });
  if (has('Gemfile')) found.push({ language: 'Ruby', setup: 'bundle install', test: has('spec') || /rspec/.test(read('Gemfile')) ? 'bundle exec rspec' : 'bundle exec rake test', before: [step('ruby/setup-ruby@v1', has('.ruby-version') || has('.tool-versions') ? '' : "ruby-version: '3.4'")] });
  const java = step('actions/setup-java@v4', "distribution: temurin, java-version: '21'");
  if (has('pom.xml')) found.push({ language: 'Java', setup: '', test: `${has('mvnw') ? './mvnw' : 'mvn'} -B -q test`, before: [java] });
  else if (has('build.gradle') || has('build.gradle.kts')) found.push({ language: 'Java or Kotlin', setup: '', test: `${has('gradlew') ? './gradlew' : 'gradle'} test`, before: [java] });
  if (has('composer.json')) { let c = {}; try { c = JSON.parse(read('composer.json')); } catch { /* the default below */ } found.push({ language: 'PHP', setup: 'composer install --no-interaction', test: c.scripts?.test ? 'composer test' : 'vendor/bin/phpunit', before: [] }); }
  if (files.some(f => /\.(sln|slnx|csproj|fsproj)$/.test(f))) found.push({ language: '.NET', setup: '', test: 'dotnet test', before: [step('actions/setup-dotnet@v4')] });
  // A manifest can be there for tooling only. The first one with a test command is the project.
  const best = found.find(f => f.test) || found[0];
  return best ? { ...best, others: found.filter(f => f !== best && f.test).map(f => f.language) } : null;
}

const quote = s => (/^[\w./][\w ./-]*$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);

export function workflow({ setup, test, before }, { version, ai = false }) {
  const indent = (text, n) => text.replace(/^/gm, ' '.repeat(n));
  return `# Checks that the tests in a pull request prove its change: https://github.com/andreibaptista/provelane
name: proof
on: pull_request
permissions: { contents: read, pull-requests: write${ai ? ', issues: read' : ''} }
jobs:
  proof:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0, persist-credentials: false }
${before.length ? indent(before.join('\n'), 6) + '\n' : ''}      - uses: andreibaptista/provelane@v${version}
        with:
${setup ? `          setup: ${quote(setup)}\n` : ''}          test: ${quote(test)}
${ai ? '          anthropic-key: ${{ secrets.ANTHROPIC_API_KEY }}\n' : ''}`;
}

export function repository(url) {
  const m = String(url).trim().match(/github\.com(?::\d+)?[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  return m ? m[1] : null;
}

const TITLE = 'Check that tests prove each pull request';
const body = (d, ai) => `This adds one workflow. On each pull request it runs the new tests with and without the change, breaks a few changed lines on purpose, and writes one comment that says whether the tests prove the change.

- Language found: ${d.language}
- Tests run with: \`${d.test}\`${d.setup ? `\n- Dependencies are installed with: \`${d.setup}\`` : ''}

It does not block merging. Add \`require: true\` to the workflow for that.${ai ? '\n\nFor suggested tests and the check against the linked issue, add the repository secret `ANTHROPIC_API_KEY`. Without it, everything else still works.' : ''}
`;

// Works in a folder of its own, so the user's checkout is not touched. Returns what to tell them.
export async function openPullRequest(root, d, { version, ai, token, api, say = () => {} }) {
  const remote = (await run('git', ['remote', 'get-url', 'origin'], { cwd: root })).out, repo = repository(remote);
  if (!repo) throw new Error('This repository has no GitHub remote called "origin". Use --write to only create the file.');
  if ((await run('git', ['fetch', '-q', 'origin'], { cwd: root })).code !== 0) throw new Error('Could not fetch from origin. Use --write to only create the file.');
  if ((await run('git', ['ls-remote', '--exit-code', 'origin', `refs/heads/${BRANCH}`], { cwd: root })).code === 0) throw new Error(`The branch ${BRANCH} already exists on GitHub: https://github.com/${repo}/pulls`);
  const base = (await git(root, 'ls-remote', '--symref', 'origin', 'HEAD')).match(/^ref: refs\/heads\/(\S+)/)?.[1] || 'main';
  const top = mkdtempSync(join(tmpdir(), 'provelane-setup-')), cwd = join(top, 'work');
  try {
    await git(root, 'worktree', 'add', '-q', '--detach', cwd, `origin/${base}`);
    if (existsSync(join(cwd, FILE))) throw new Error(`${FILE} already exists on ${base}.`);
    mkdirSync(dirname(join(cwd, FILE)), { recursive: true });
    writeFileSync(join(cwd, FILE), workflow(d, { version, ai }));
    await git(cwd, 'add', FILE);
    await git(cwd, 'commit', '-q', '-m', TITLE);
    say(`Pushing the branch ${BRANCH} to ${repo}`);
    await git(cwd, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  } finally {
    await run('git', ['worktree', 'remove', '--force', cwd], { cwd: root });
    rmSync(top, { recursive: true, force: true });
  }
  const compare = `https://github.com/${repo}/compare/${base}...${BRANCH}?expand=1`;
  if (!token) return { url: compare, open: false };
  try { return { url: (await client({ repo, token, api })('POST', 'pulls', { title: TITLE, head: BRANCH, base, body: body(d, ai) })).html_url, open: true }; } catch (e) { say(e.message); return { url: compare, open: false }; }
}
