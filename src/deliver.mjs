import { CHECKS } from './fold.mjs';
import { must, run } from './proc.mjs';

export function prBody(task, t, round) {
  const notes = CHECKS.flatMap(n => round.checks[n].findings.map(f => `- ${n}, \`${f.where}\`: ${f.problem}`));
  return `${task.body}

## Evidence

Commit \`${round.gate.sha.slice(0, 12)}\` passed the gate in round ${round.n}, with ${round.gate.approvals} of ${CHECKS.length} approvals.

| Check | Verdict |
| --- | --- |
| Failing test first | ${t.rounds[0].red?.ok ? 'yes' : 'not used'} |
| Test suite | passes |
${CHECKS.map(n => `| ${n[0].toUpperCase() + n.slice(1)} | ${round.checks[n].summary.replace(/[|\n]/g, ' ')} |`).join('\n')}
${notes.length ? `\n### Notes from the reviewers\n\n${notes.join('\n')}\n` : ''}
The reviewers are AI agents. A person still has to read this before merging.
`;
}

export async function deliver(cfg, task, t, round, cwd) {
  if (cfg.deliver === 'branch' || task.private) return { mode: 'branch' };
  await must('git', ['push', '-q', 'origin', `${round.gate.sha}:refs/heads/${t.branch}`], { cwd });
  // A crash between "create" and writing the event must not open a second pull request.
  const open = JSON.parse(await must('gh', ['pr', 'list', '--head', t.branch, '--state', 'open', '--json', 'url'], { cwd }) || '[]');
  const url = open[0]?.url || (await must('gh', ['pr', 'create', '--base', cfg.base, '--head', t.branch, '--title', task.title, '--body-file', '-'], { cwd, input: prBody(task, t, round) })).split('\n').at(-1);
  return { mode: 'github', url };
}

export async function watchCi(url, cwd, report, stopped, { every = Number(process.env.PROVELANE_CI_SECONDS || 20), tries = 90 } = {}) {
  for (let i = 0; i < tries && !stopped(); i++) {
    const r = await run('gh', ['pr', 'checks', url, '--json', 'bucket'], { cwd });
    let rows = []; try { rows = JSON.parse(r.out); } catch { /* gh prints no JSON when there are no checks */ }
    const has = b => rows.some(x => x.bucket === b);
    const state = has('fail') || has('cancel') ? 'fail' : has('pending') ? 'pending' : rows.length ? 'pass' : i < 2 ? 'pending' : 'none';
    report(state);
    if (state !== 'pending') return state;
    await new Promise(ok => setTimeout(ok, every * 1000));
  }
  return 'pending';
}
