// Breaks one line at a time to see whether a test notices. It knows no language in depth: every change
// keeps the line valid in the common ones, and a line it cannot change safely is skipped.
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const SWAPS = [
  [/===/, '!=='], [/!==/, '==='], [/(?<![=!<>])==(?!=)/, '!='], [/!=(?!=)/, '=='],
  [/<=(?![=>])/, '>'], [/(?<!=)>=(?!=)/, '<'], [/ < /, ' >= '], [/ > /, ' <= '],
  [/&&/, '||'], [/\|\|(?!=)/, '&&'], [/ and /, ' or ', '.py.rb'], [/ or /, ' and ', '.py.rb'],
  [/\btrue\b/, 'false'], [/\bfalse\b/, 'true'], [/\bTrue\b/, 'False', '.py'], [/\bFalse\b/, 'True', '.py'],
  [/ \+ /, ' - '], [/ - /, ' + '], [/ \* /, ' / '], [/(?<![\w.$])\d+(?![\w.])/, n => String(Number(n) + 1)],
];
const SKIP = /^\s*(\/\/|\/?\*|#|--|import\b|from\b|export \* |package\b|using\b|use\b|require\b|@|<\w)/;

// Text inside quotes is mostly wording, and a changed message proves nothing.
const inQuotes = (line, at) => ['"', "'", '`'].some(q => line.slice(0, at).split(q).length % 2 === 0);

export function mutateLine(line, ext = '') {
  if (SKIP.test(line)) return null;
  const code = line.search(/\s\/\/|\s#\s/), limit = code < 0 ? line.length : code;
  for (const [from, to, only] of SWAPS) {
    if (only && !only.split('.').includes(ext.slice(1))) continue;
    for (const m of line.matchAll(new RegExp(from, 'g'))) {
      if (m.index >= limit || inQuotes(line, m.index)) continue;
      const out = line.slice(0, m.index) + (typeof to === 'function' ? to(m[0]) : to) + line.slice(m.index + m[0].length);
      if (out !== line) return out;
    }
  }
  return null;
}

// targets: [{ file, lines: [1, 2] }]. The picks are spread over the whole change, not taken from its top.
export function plan(cwd, targets, max) {
  const all = targets.flatMap(({ file, lines }) => {
    const text = readFileSync(join(cwd, file), 'utf8').split('\n');
    return lines.map(n => ({ file, line: n, before: text[n - 1], after: mutateLine(text[n - 1] ?? '', extname(file)) })).filter(m => m.after !== null);
  });
  if (all.length <= max) return all;
  return Array.from({ length: max }, (_, i) => all[Math.floor(i * all.length / max)]);
}

// Runs the tests once per broken line. "passes" answers whether the suite is green.
export async function tryAll(cwd, mutants, passes, { minutes = 5, stopped = () => false } = {}) {
  const end = Date.now() + minutes * 60e3, done = [];
  for (const m of mutants) {
    if (Date.now() > end || stopped()) break;
    const path = join(cwd, m.file), original = readFileSync(path, 'utf8'), lines = original.split('\n');
    lines[m.line - 1] = m.after;
    writeFileSync(path, lines.join('\n'));
    try { done.push({ file: m.file, line: m.line, before: m.before.trim(), after: m.after.trim(), noticed: !await passes() }); } finally { writeFileSync(path, original); }
  }
  return done;
}
