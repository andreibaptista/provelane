// Proves a change without any AI: the tests are run, and the result is a fact about one commit.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isCode, isManifest, isTest, sensitive } from './files.mjs';
import { git } from './git.mjs';
import { plan, tryAll } from './mutate.mjs';
import { run, tail } from './proc.mjs';
import { narrow } from './subset.mjs';

export async function changedLines(cwd, base, head) {
  const out = new Map();
  let file = null;
  for (const l of (await git(cwd, '-c', 'core.quotepath=off', 'diff', '--unified=0', '--no-renames', '--no-ext-diff', '--no-color', base, head)).split('\n')) {
    if (l.startsWith('+++ ')) { file = l.startsWith('+++ b/') ? l.slice(6).replace(/\t$/, '') : null; continue; }
    const m = file && l.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (m) out.set(file, [...(out.get(file) || []), ...Array.from({ length: Number(m[2] ?? 1) }, (_, i) => Number(m[1]) + i)]);
  }
  return out;
}

// Lines a coverage report in LCOV format lists as never run.
export function neverRun(text, cwd) {
  const out = new Map();
  let file = null;
  for (const l of text.split('\n')) {
    if (l.startsWith('SF:')) { file = l.slice(3).trim().replace(cwd + '/', '').replace(/^\.\//, ''); out.set(file, new Set()); }
    const m = l.match(/^DA:(\d+),0\b/);
    if (m && file) out.get(file).add(Number(m[1]));
  }
  return out;
}

const ranges = lines => lines.reduce((r, n) => { const last = r.at(-1); if (last && last[1] === n - 1) last[1] = n; else r.push([n, n]); return r; }, []).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');

// Two folders outside the repository: the change, and the code it starts from.
export async function withTrees(opts, base, head, work) {
  const { root, test, setup = '', minutes = 10 } = opts, runs = { full: 0, short: 0 };
  const top = mkdtempSync(join(tmpdir(), 'provelane-proof-')), after = join(top, 'after'), before = join(top, 'before');
  const suite = async (cwd, command) => {
    runs[command ? 'short' : 'full']++;
    const r = await run(command || test, [], { cwd, shell: true, minutes, env: { CI: 'true' } });
    return { ok: r.code === 0, output: r.code === 0 ? '' : tail(r.out + r.err, 1500) };
  };
  const prepare = async cwd => { if (!setup) return null; const r = await run(setup, [], { cwd, shell: true, minutes }); return r.code === 0 ? null : tail(r.err || r.out, 1500); };
  try {
    await git(root, 'worktree', 'add', '-q', '--detach', after, head);
    await git(root, 'worktree', 'add', '-q', '--detach', before, base);
    return await work({ after, before, suite, prepare, runs });
  } finally {
    for (const w of [after, before]) await run('git', ['worktree', 'remove', '--force', w], { cwd: root });
    rmSync(top, { recursive: true, force: true });
  }
}

export async function prove(opts, report = () => {}) {
  const { root, test, only = '', coverage = '', sensitivePaths = [], mutants = 6, minutes = 10, shortAfter = 5 } = opts;
  const head = await git(root, 'rev-parse', '--verify', `${opts.head || 'HEAD'}^{commit}`);
  const common = await run('git', ['merge-base', opts.base, head], { cwd: root });
  if (common.code !== 0) {
    // A rewritten branch, a first push or a shallow clone has no earlier commit to compare with.
    return { head, base: null, files: 0, code: 0, lines: 0, tests: [], removedTests: [], sensitive: [], steps: {}, mutants: [], gaps: [], neverRun: null, verdict: 'unknown',
      reason: `The commit to compare with (${opts.base}) is not in this clone. If the history was not rewritten, check out with "fetch-depth: 0".` };
  }
  const base = common.out.trim();
  const status = (await git(root, 'diff', '--name-status', '--no-renames', '-z', base, head)).split('\0');
  const files = [];
  for (let i = 0; i + 1 < status.length; i += 2) files.push({ kind: status[i], file: status[i + 1] });
  const code = files.filter(f => isCode(f.file)), tests = files.filter(f => isTest(f.file)), kept = tests.filter(f => f.kind !== 'D');
  const areas = new Map();
  for (const { file } of files) { const a = sensitive(file, sensitivePaths); if (a) areas.set(a, [...(areas.get(a) || []), file]); }
  const lines = await changedLines(root, base, head), where = code.filter(f => f.kind !== 'D').map(({ file }) => ({ file, lines: ranges(lines.get(file) || []) })).filter(x => x.lines);
  const result = { head, base, files: files.length, code: code.length, lines: code.reduce((n, f) => n + (lines.get(f.file)?.length || 0), 0), tests: kept.map(f => f.file), removedTests: tests.filter(f => f.kind === 'D').map(f => f.file),
    sensitive: [...areas].map(([area, list]) => ({ area, files: list })), steps: {}, mutants: [], gaps: [], neverRun: null, verdict: null, reason: '' };
  const end = (verdict, reason) => Object.assign(result, { verdict, reason });
  if (!code.length) return end('nothing', 'This change has no code to prove.');

  return withTrees(opts, base, head, async ({ after, before, suite, prepare, runs }) => {
    result.runs = runs;
    report('Running the tests with the change');
    const broken = await prepare(after);
    if (broken) { result.steps.after = { ok: false, output: broken }; return end('unproved', 'The setup command fails with this change.'); }
    const began = Date.now();
    result.steps.after = await suite(after);
    const slow = Date.now() - began >= shortAfter * 1000;
    if (!result.steps.after.ok) return end('unproved', 'The tests fail with this change.');
    if (coverage && existsSync(join(after, coverage))) result.neverRun = neverRun(readFileSync(join(after, coverage), 'utf8'), after);
    if (result.neverRun) {
      result.neverRun = code.map(({ file }) => ({ file, lines: ranges((lines.get(file) || []).filter(n => result.neverRun.get(file)?.has(n))) })).filter(x => x.lines);
    }
    if (!kept.length) { result.gaps = [{ kind: 'none', where }]; return end('unproved', 'The change has code but no new or changed test.'); }

    report('Running the old code with its own tests');
    const oldBroken = await prepare(before);
    result.steps.before = oldBroken ? { ok: false, output: oldBroken } : await suite(before);
    if (!result.steps.before.ok) return end('unknown', 'The tests already failed before this change, so a failure now would say nothing.');

    // On a slow suite the changed tests run alone first. Their failure is an answer. When they pass, the whole suite decides.
    let short = slow || only ? narrow(test, after, only)?.(result.tests) : null;
    if (short && !(await suite(after, short)).ok) short = null;
    const judge = async cwd => { const quick = short && await suite(cwd, short); return quick && !quick.ok ? quick : suite(cwd); };

    // The new tests meet the old code. Dependencies come along, or a missing test library would look like a proof.
    report('Running the new tests against the old code');
    const along = files.filter(f => f.kind !== 'D' && (isTest(f.file) || isManifest(f.file))).map(f => f.file);
    await git(before, 'checkout', head, '--', ...along);
    if (along.some(isManifest)) {
      const moved = await prepare(before);
      if (moved) return end('unknown', 'The new dependencies cannot be installed next to the old code.');
    }
    const old = await judge(before);
    result.steps.newTestsOldCode = old;
    if (old.ok) { result.gaps = [{ kind: 'weak', where }]; return end('unproved', 'The new tests also pass without the change, so they do not test it.'); }

    report('Breaking the change on purpose');
    const targets = code.filter(f => f.kind !== 'D').map(({ file }) => ({ file, lines: lines.get(file) || [] }));
    result.mutants = await tryAll(after, plan(after, targets, mutants), async () => (await judge(after)).ok, { minutes });
    result.gaps = result.mutants.filter(m => !m.noticed).map(m => ({ kind: 'line', ...m }));
    if (result.mutants.length && result.gaps.length === result.mutants.length) return end('unproved', 'Broken on purpose, the change still passes every test.');
    return end('proved', 'The new tests fail without this change and pass with it.');
  });
}

const TITLE = { proved: '✅ Proved', unproved: '❌ Not proved', unknown: '⚠️ Could not be checked', nothing: 'Nothing to prove' };
// File names and code come from the change under review, so they may not break out of their code span.
const tick = s => '`' + String(s).replace(/[`\r\n]/g, ' ') + '`';
export const MARK = '<!-- provelane:proof -->';

const plain = s => String(s).replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|~]/g, '\\$&').replace(/@|:(?=\/\/)/g, '$&\u200b').slice(0, 300);
const fence = s => '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map(m => m[0].length + 1)));
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Opens GitHub's own page for a new file on the branch of the pull request, already filled in.
export function addLink({ server = 'https://github.com', repo, branch } = {}, file, content) {
  if (!repo || !branch) return null;
  const url = `${server}/${repo}/new/${branch.split('/').map(encodeURIComponent).join('/')}?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(content)}`.replace(/\(/g, '%28').replace(/\)/g, '%29');
  return url.length < 7500 ? url : null;
}

function missing(r) {
  const out = [];
  for (const g of r.gaps || []) {
    if (g.kind === 'line') { out.push(`- ${tick(`${g.file}:${g.line}`)}: ${tick(g.before)} can become ${tick(g.after)} and no test fails. Add a case where the two give different results.`); continue; }
    const places = g.where.slice(0, 5).map(w => `${tick(w.file)} (${w.lines.includes(',') || w.lines.includes('-') ? 'lines' : 'line'} ${w.lines})`).join(', ');
    out.push(g.kind === 'none' ? `- A test for ${places || 'the removed code'}. It has to fail on the code before this change.`
      : `- A case where the old and the new code give different results. The change is in ${places || 'removed code'}.`);
  }
  return out;
}

export function markdown(r, target) {
  const out = [MARK, `### ${TITLE[r.verdict]}`, '', `${r.reason} Checked at ${tick(r.head.slice(0, 12))}.`];
  const s = r.steps, row = (q, step, want) => step && out.push(`| ${q} | ${step.ok ? 'pass' : 'fail'} | ${step.ok === want ? 'as expected' : '**unexpected**'} |`);
  if (s.after) {
    out.push('', '| Run | Tests | |', '| --- | --- | --- |');
    row('With the change', s.after, true);
    row('Before the change', s.before, true);
    row('New tests, old code', s.newTestsOldCode, false);
  }
  const bad = [s.after, s.before].find(x => x && !x.ok);
  if (bad?.output) out.push('', '<details><summary>Output</summary>', '', '~~~~text', bad.output.replace(/~{4,}/g, '~~~'), '~~~~', '', '</details>');
  if (r.mutants.length) out.push('', `**Broken on purpose:** ${count(r.mutants.length, 'changed line')}, one at a time. The tests noticed ${r.mutants.filter(m => m.noticed).length}.`);
  const gaps = missing(r);
  if (gaps.length) out.push('', '**What is missing**', ...gaps);
  for (const t of r.suggestions || []) {
    const f = fence(t.content), link = addLink(target, t.file, t.content);
    out.push('', `**A test that closes ${gaps.length > 1 ? `gap ${t.gap}` : 'this gap'}:** ${plain(t.shows)}`, '', `An AI wrote it. It was then run: it passes with the change and fails without it.${link ? ` [Add it to this branch](${link})` : ''}`,
      '', `<details><summary>${t.file}</summary>`, '', f + (t.file.split('.').at(-1)), t.content.trimEnd(), f, '', '</details>');
  }
  if (r.requirements?.length) {
    const tested = r.requirements.filter(q => q.test).length, issues = [...new Set(r.requirements.map(q => `#${q.issue}`))].join(', ');
    out.push('', `**What ${issues} asks for:** ${tested} of ${r.requirements.length} ${r.requirements.length === 1 ? 'has' : 'have'} a test.`, '', '| Requirement | Test |', '| --- | --- |',
      ...r.requirements.map(q => `| ${plain(q.says)} | ${q.test ? `${tick(q.test).replace(/\|/g, '\\|')} in ${tick(q.file)}` : '**none found**'} |`),
      '', '_An AI matched these. The quotes and the test names were looked up, and the match itself is worth a glance._');
  }
  if (r.neverRun?.length) out.push('', '**Changed lines that no test runs**', ...r.neverRun.map(x => `- ${tick(x.file)}: ${x.lines}`));
  if (r.removedTests.length) out.push('', '**Tests removed by this change**', ...r.removedTests.map(f => `- ${tick(f)}`));
  if (r.sensitive.length) out.push('', '**Worth a closer look**', ...r.sensitive.map(x => `- ${x.area}: ${x.files.slice(0, 5).map(tick).join(', ')}${x.files.length > 5 ? ` and ${x.files.length - 5} more` : ''}`));
  if (r.runs?.short) out.push('', `_${count(r.runs.full, 'full test run')} and ${count(r.runs.short, 'short one')}, with only the changed tests._`);
  if (r.verdict === 'proved') out.push('', '_This shows that the tests exercise the change. It does not show that the change is right._');
  // Only numbers and fixed words, so that nothing from the change can end up in the record.
  const record = { v: 1, verdict: r.verdict, sha: r.head, lines: r.lines || 0, broken: r.mutants.length, noticed: r.mutants.filter(m => m.noticed).length, ...(r.requirements && { asked: r.requirements.length, tested: r.requirements.filter(q => q.test).length }) };
  out.push('', `<!-- provelane:record ${JSON.stringify(record)} -->`);
  return out.join('\n') + '\n';
}
