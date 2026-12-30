// Finds a command that runs only some test files. It never has to be right: the caller checks that the
// short run passes where the whole suite passes, and goes back to the whole suite when it does not.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const RUNNABLE = /\.(m?[jt]sx?|c[jt]s|py|go|rb)$/;
// Names go into a shell command and, for some runners, into a pattern. Anything unusual means no short run.
const PLAIN = /^[\w@][\w@./-]*$/;
const RUNNERS = [
  [/^(npx )?jest\b/], [/^(npx )?vitest( run)?\b/, s => (/ run$/.test(s) ? s : `${s} run`)], [/^(npx )?mocha\b/], [/^node --test\b/],
  [/^((uv|poetry|pipenv|hatch) run )?((\.venv\/bin\/)?python3? -m )?pytest\b/], [/^(bundle exec )?rspec\b/], [/^go test\b/],
];

function script(command, cwd) {
  if (!/^(npm|yarn|pnpm)( run)? (test|t)$|^npm t$/.test(command)) return command;
  try {
    const { scripts = {} } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
    return scripts.pretest || scripts.posttest ? null : scripts.test;
  } catch { return null; }
}

// Returns a function from test files to a command, or null when this test command cannot be narrowed.
export function narrow(command, cwd, template = '') {
  const list = files => { const all = files.filter(f => RUNNABLE.test(f)); return all.length && all.every(f => PLAIN.test(f)) ? all : null; };
  if (template) return files => { const l = list(files); return l && template.replace('{files}', () => l.join(' ')); };
  const text = script(command.trim(), cwd)?.trim();
  if (!text || /[;&|<>$`\n()\\'"]/.test(text)) return null;
  const env = text.match(/^(\w+=\S* )*/)[0], rest = text.slice(env.length);
  for (const [start, fix] of RUNNERS) {
    const m = rest.match(start);
    if (!m) continue;
    const args = [], words = rest.slice(m[0].length).trim().split(/\s+/).filter(Boolean);
    for (const [i, w] of words.entries()) {
      if (w.startsWith('-')) { args.push(w); continue; }
      // "--config jest.js" needs its value, "-q tests" does not. Only what is surely a list of tests is dropped.
      const tests = w.includes('*') || w === './...' || /^(\.\/)?(tests?|specs?|__tests__)\/?$/.test(w);
      if (!tests && words[i - 1]?.startsWith('-')) args.push(w);
      else if (!tests) return null;
    }
    const head = [env.trim(), fix ? fix(m[0]) : m[0], ...args].filter(Boolean).join(' '), go = m[0] === 'go test';
    return files => {
      const l = list(files);
      return l && `PATH="$PWD/node_modules/.bin:$PATH" ${head} ${(go ? [...new Set(l.map(f => `./${dirname(f)}`))] : l).join(' ')}`;
    };
  }
  return null;
}
