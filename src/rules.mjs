// One copy of the rules for agents, kept in step across many repositories.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { git } from './git.mjs';
import { must, run } from './proc.mjs';

const START = /^<!-- provelane:rules ([0-9a-f]{12})\b.*-->$/, END = '<!-- provelane:rules end -->';
const tidy = text => text.replace(/\r\n/g, '\n').trim();
export const version = text => createHash('sha256').update(tidy(text)).digest('hex').slice(0, 12);

export function loadRules(dir) {
  const file = join(dir, 'rules.json');
  if (!existsSync(file)) throw new Error(`No rules.json in ${dir}. Run "provelane rules init" there first.`);
  const cfg = { file: 'AGENTS.md', base: 'main', deliver: 'branch', repositories: [], ...JSON.parse(readFileSync(file, 'utf8')) };
  if (!/^[\w-]+\.md$/.test(cfg.file)) throw new Error('rules.json: "file" must be a Markdown file in the top folder of each repository.');
  if (!['branch', 'github'].includes(cfg.deliver)) throw new Error('rules.json: "deliver" must be "branch" or "github".');
  const text = tidy(readFileSync(join(dir, 'RULES.md'), 'utf8'));
  if (!text) throw new Error('RULES.md is empty.');
  if (text.includes('<!-- provelane:rules')) throw new Error('RULES.md may not contain a provelane:rules marker.');
  const repositories = cfg.repositories.map(r => (typeof r === 'string' ? { path: r } : r))
    .map(r => ({ base: cfg.base, ...r, path: resolve(dir, r.path.replace(/^~(?=\/|$)/, homedir())) }));
  return { ...cfg, dir, text, version: version(text), repositories };
}

export function initRules(dir) {
  if (existsSync(join(dir, 'rules.json'))) throw new Error('rules.json already exists.');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ file: 'AGENTS.md', base: 'main', deliver: 'branch', repositories: ['../first-repository'] }, null, 2) + '\n');
  if (!existsSync(join(dir, 'RULES.md'))) writeFileSync(join(dir, 'RULES.md'), '## Shared rules\n\n- Run the tests before you say that you are done.\n');
}

// The shared part sits between two markers. Everything around it belongs to the repository.
export function readBlock(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n'), from = lines.findIndex(l => START.test(l)), to = lines.indexOf(END, from + 1);
  if (from < 0) return null;
  if (to < 0) return { broken: true };
  const body = lines.slice(from + 1, to).join('\n');
  return { from, to, lines, version: lines[from].match(START)[1], edited: version(body) !== lines[from].match(START)[1] };
}

export function writeBlock(text, rules) {
  const block = [`<!-- provelane:rules ${rules.version} Shared rules. Edit them in the rules folder, not here. -->`, rules.text, END];
  const old = readBlock(text);
  if (old) return [...old.lines.slice(0, old.from), ...block, ...old.lines.slice(old.to + 1)].join('\n');
  return block.join('\n') + '\n' + (text.trim() ? '\n' + text : '');
}

const branchOf = rules => `provelane/rules-${rules.version}`;
const has = async (cwd, ref) => (await run('git', ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { cwd })).code === 0;

export async function status(rules, repo) {
  const out = { name: basename(repo.path), path: repo.path, wanted: rules.version };
  try {
    if (!existsSync(repo.path)) return { ...out, state: 'error', detail: 'The folder does not exist.' };
    // What the team shares counts, so the remote's copy of the branch wins over the local one.
    const ref = await has(repo.path, `refs/remotes/origin/${repo.base}`) ? `origin/${repo.base}` : repo.base;
    if (!await has(repo.path, ref)) return { ...out, state: 'error', detail: `There is no branch "${repo.base}".` };
    const shown = await run('git', ['show', `${ref}:${rules.file}`], { cwd: repo.path });
    const block = shown.code === 0 ? readBlock(shown.out) : null;
    const now = { ...out, ref, version: block?.version || null };
    if (block?.broken) return { ...now, state: 'edited', detail: 'The end marker is gone.' };
    if (block?.edited) return { ...now, state: 'edited', detail: 'Someone changed the shared part in this repository.' };
    if (block?.version === rules.version) return { ...now, state: 'current' };
    if (await has(repo.path, `refs/heads/${branchOf(rules)}`)) return { ...now, state: 'waiting', branch: branchOf(rules) };
    return { ...now, state: block ? 'outdated' : 'missing' };
  } catch (e) { return { ...out, state: 'error', detail: e.message }; }
}

export const statusAll = rules => Promise.all(rules.repositories.map(r => status(rules, r)));

// Writes the update on a branch of its own. The repository's checkout is not touched, and nothing is merged.
export async function sync(rules, repo, { force = false } = {}) {
  const s = await status(rules, repo);
  if (!['outdated', 'missing'].includes(s.state) && !(force && s.state === 'edited' && s.version)) return s;
  const branch = branchOf(rules), top = mkdtempSync(join(tmpdir(), 'provelane-rules-')), path = join(top, 'tree');
  try {
    if (await has(repo.path, `refs/heads/${branch}`)) return { ...s, state: 'waiting', branch };
    await git(repo.path, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, s.ref);
    const file = join(path, rules.file), there = lstatSync(file, { throwIfNoEntry: false });
    let done = false;
    try {
      if (there && !there.isFile()) throw new Error(`${rules.file} is a link, so it was left alone.`);
      const text = there ? readFileSync(file, 'utf8') : '';
      if (readBlock(text)?.broken) throw new Error('The end marker is gone. Put it back by hand first.');
      writeFileSync(file, writeBlock(text, rules));
      await git(path, 'add', '--', rules.file);
      await git(path, 'commit', '-q', '--no-verify', '-m', `Update shared agent rules to ${rules.version}`);
      let url;
      if (rules.deliver === 'github') {
        await must('git', ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], { cwd: path });
        url = (await must('gh', ['pr', 'create', '--base', repo.base, '--head', branch, '--title', 'Update shared agent rules', '--body-file', '-'],
          { cwd: path, input: `Brings the shared part of \`${rules.file}\` to version \`${rules.version}\`. The rest of the file is unchanged.\n` })).split('\n').at(-1);
      }
      done = true;
      return { ...s, state: 'waiting', branch, url };
    } finally {
      await run('git', ['worktree', 'remove', '--force', path], { cwd: repo.path });
      // Without this, a failed attempt would look like an update that waits for a merge.
      if (!done) await run('git', ['branch', '-D', branch], { cwd: repo.path });
    }
  } catch (e) { return { ...s, state: 'error', detail: e.message }; } finally { rmSync(top, { recursive: true, force: true }); }
}

export const rulesDir = cfg => (cfg.rules ? resolve(cfg.root, cfg.rules.replace(/^~(?=\/|$)/, homedir())) : null);
