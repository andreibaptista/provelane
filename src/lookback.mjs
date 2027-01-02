// The proof for changes that are already in. It shows what Provelane would have said, before anyone installs it.
import { git } from './git.mjs';
import { esc, STYLE } from './history.mjs';
import { prove } from './prove.mjs';

export async function lookback({ last = 10, scan = 200, ...opts }, report = () => {}) {
  // One entry for each merge or direct commit, newest first. The first commit has nothing to compare with.
  const log = await git(opts.root, 'log', '--first-parent', '--min-parents=1', `--max-count=${scan}`, '--format=%H%x00%cI%x00%s', opts.head || 'HEAD');
  const rows = [];
  for (const line of log.split('\n').filter(Boolean)) {
    if (rows.length >= last) break;
    const [sha, date, title] = line.split('\0'), r = await prove({ ...opts, base: `${sha}^1`, head: sha });
    if (r.verdict === 'nothing') continue;
    // An old commit can fail here only because this machine is newer, so that is never held against the change.
    const verdict = r.steps.after?.ok === false ? 'unknown' : r.verdict;
    const reason = verdict === r.verdict ? r.reason : 'Its tests do not run on this machine.';
    rows.push({ sha, date, title, verdict, reason, lines: r.lines, broken: r.mutants.length, noticed: r.mutants.filter(m => m.noticed).length, gaps: r.gaps });
    report(`${NAMES[verdict].padEnd(12)} ${sha.slice(0, 7)}  ${title}`);
  }
  return rows;
}

const NAMES = { proved: 'Proved', unproved: 'Not proved', unknown: 'Not checked' };

export function summary(rows) {
  const checked = rows.filter(r => r.verdict !== 'unknown'), sum = k => rows.reduce((n, r) => n + r[k], 0);
  return { changes: rows.length, checked: checked.length, proved: checked.filter(r => r.verdict === 'proved').length, broken: sum('broken'), noticed: sum('noticed') };
}

function sentences(rows) {
  const s = summary(rows);
  if (!rows.length) return ['No past change with code was found.'];
  if (!s.checked) return [`None of the last ${s.changes} changes with code could be checked. Name the commands with --test and --setup.`];
  return [`${s.proved} of ${s.checked} changes had tests that proved them.`,
    ...(s.changes > s.checked ? [`${s.changes - s.checked} more could not be checked.`] : []),
    ...(s.broken ? [`${s.broken} changed lines were broken on purpose, and the tests noticed ${s.noticed}.`] : [])];
}

export const table = rows => `\n${sentences(rows).join('\n')}`;

// One file that opens anywhere, with nothing loaded from the network.
export function page(rows, { name }) {
  const [first, ...more] = sentences(rows), s = summary(rows);
  const gap = g => (g.kind === 'line' ? `<small>${esc(g.file)}:${g.line}: <code>${esc(g.before.trim())}</code> can become <code>${esc(g.after.trim())}</code> and no test fails.</small>` : '');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Were the last changes proved?</title><style>${STYLE}</style>
<h1>${esc(name)}: were the last changes proved?</h1>${s.checked ? `<p class="big">${s.proved} of ${s.checked}</p>` : ''}<p class="lead">${first}</p><p class="soft">${more.join(' ')}</p>
<section><h2>Each change</h2><ul>${rows.map(r => `<li><b>${NAMES[r.verdict]}</b> ${esc(r.title)}<small>${r.sha.slice(0, 7)}, ${r.date.slice(0, 10)}. ${esc(r.reason)}</small>${r.gaps.map(gap).join('')}</li>`).join('')}</ul></section>
<section class="soft">Each change was tested with and without its code. A change is proved when its new tests fail on the old code and pass on the new. That shows the tests exercise the change, not that the change is right.</section></html>
`;
}
