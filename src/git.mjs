import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { must, run } from './proc.mjs';

// Two "git worktree add" calls at once can fight over the same lock file, so they queue.
let queue = Promise.resolve();
const inTurn = fn => (queue = queue.then(fn, fn));

export const git = (cwd, ...args) => must('git', args, { cwd });

export const addWorktree = (root, path, branch, base, resuming) => inTurn(async () => {
  const known = (await run('git', ['rev-parse', '--verify', '-q', `refs/heads/${branch}`], { cwd: root })).code === 0;
  if (existsSync(path)) return;
  // An old branch would bring old commits into a task the log knows nothing about.
  if (known && !resuming) throw new Error(`Branch ${branch} already exists. Delete it or rename the task.`);
  mkdirSync(dirname(path), { recursive: true });
  await git(root, 'worktree', 'prune');
  await git(root, 'worktree', 'add', ...(known ? [path, branch] : ['-b', branch, path, base]));
});

export const head = cwd => git(cwd, 'rev-parse', 'HEAD');
export const discard = async cwd => { await git(cwd, 'reset', '--hard', '-q'); await git(cwd, 'clean', '-fdq'); };

export async function commitAll(cwd, message) {
  await git(cwd, 'add', '-A');
  if (!(await git(cwd, 'status', '--porcelain'))) return null;
  await git(cwd, 'commit', '-q', '--no-verify', '-m', message);
  return head(cwd);
}

export const changed = async (cwd, from, to = 'HEAD') => (await git(cwd, 'diff', '--name-only', '--no-renames', '-z', ...(to === '--cached' ? ['--cached', from] : [from, to]))).split('\0').filter(Boolean);

export async function size(cwd, from) {
  const rows = (await git(cwd, 'diff', '--numstat', from, 'HEAD')).split('\n').filter(Boolean).map(l => l.split('\t'));
  const sum = i => rows.reduce((n, r) => n + (Number(r[i]) || 0), 0);
  return { files: rows.length, added: sum(0), removed: sum(1) };
}
