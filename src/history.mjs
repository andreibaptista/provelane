// How much of what was merged had been proved. The record is the comment that the Action leaves on each
// pull request, so nothing is stored anywhere else and older pull requests count too.
import { MARK } from './prove.mjs';

const TITLES = { '✅ Proved': 'proved', '❌ Not proved': 'unproved', '⚠️ Could not be checked': 'unknown', 'Nothing to prove': 'nothing' };

export function readRecord(body) {
  if (!body?.startsWith(MARK)) return null;
  const verdict = TITLES[body.match(/^### (.+)$/m)?.[1].trim()], sha = body.match(/Checked at `([0-9a-f]{12})`/)?.[1];
  if (!verdict || !sha) return null;
  let more = {}; try { more = JSON.parse(body.match(/\n<!-- provelane:record (\{[^\n]*\}) -->\s*$/)[1]); } catch { /* written by version 0.3 */ }
  const n = k => (Number.isInteger(more[k]) && more[k] >= 0 ? more[k] : null);
  return { verdict, sha, lines: n('lines'), broken: n('broken'), noticed: n('noticed'), asked: n('asked'), tested: n('tested') };
}

export async function collect(call, repo, since) {
  const pulls = [], records = new Map(), day = since.toISOString();
  for (let page = 1; ; page++) {
    const list = await call('GET', `pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
    if (!list) throw new Error(`${repo} was not found. A private repository needs GITHUB_TOKEN.`);
    pulls.push(...list.filter(p => p.merged_at && p.merged_at >= day));
    if (list.length < 100 || list.at(-1).updated_at < day) break;
  }
  if (pulls.length) for (let page = 1; ; page++) {
    const list = await call('GET', `issues/comments?since=${day}&sort=created&direction=asc&per_page=100&page=${page}`) || [];
    // Anyone can write a comment that looks like a proof. Only one from an app counts.
    for (const c of list) if (c.user?.type === 'Bot') { const r = readRecord(c.body); if (r) records.set(Number(c.issue_url.split('/').at(-1)), r); }
    if (list.length < 100) break;
  }
  return pulls.map(p => {
    const r = records.get(p.number), current = r && p.head.sha.startsWith(r.sha);
    // A proof of an earlier commit says nothing about what was merged.
    return { repo, number: p.number, title: p.title, merged: p.merged_at, ...(current ? r : { verdict: r ? 'outdated' : 'none', lines: null }) };
  }).sort((a, b) => a.merged.localeCompare(b.merged));
}

export function summary(rows) {
  const code = rows.filter(r => r.verdict !== 'nothing'), proved = code.filter(r => r.verdict === 'proved');
  const sum = (list, k) => list.reduce((n, r) => n + (r[k] || 0), 0);
  return { merged: code.length, proved: proved.length, percent: code.length ? Math.round(proved.length / code.length * 100) : null, nothing: rows.length - code.length,
    lines: sum(proved, 'lines'), broken: sum(code, 'broken'), noticed: sum(code, 'noticed'), asked: sum(code, 'asked'), tested: sum(code, 'tested'),
    ...Object.fromEntries(['unproved', 'unknown', 'outdated', 'none'].map(v => [v, code.filter(r => r.verdict === v).length])) };
}

const group = (rows, key) => { const m = new Map(); for (const r of rows) m.set(key(r), [...(m.get(key(r)) || []), r]); return [...m]; };
export const byMonth = rows => group(rows, r => r.merged.slice(0, 7)).map(([month, list]) => ({ month, ...summary(list) }));
export const byRepo = rows => group(rows, r => r.repo).map(([repo, list]) => ({ repo, rows: list, ...summary(list) }));

const share = s => (s.percent === null ? '-' : `${s.percent}%`);

const NONE = 'No pull request with code was merged in this time.';

export function table(rows) {
  if (!summary(rows).merged) return NONE;
  return byRepo(rows).flatMap(r => [`${r.repo}: ${r.proved} of ${r.merged} merged pull requests with code were proved (${share(r)})`,
    ...byMonth(r.rows).filter(m => m.merged).map(m => `  ${m.month}  ${share(m).padStart(4)}  ${'█'.repeat(Math.round(m.percent / 5)).padEnd(20, '░')}  ${m.proved} of ${m.merged}`)]).join('\n');
}

export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const WHY = { unproved: 'Not proved', unknown: 'Could not be checked', outdated: 'Changed after the last proof', none: 'No proof was run' };
const month = m => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export const STYLE = `
:root{color-scheme:light dark;--bg:#e9eeec;--ink:#10211d;--soft:#566762;--line:#cdd8d4;--rail:#cdd8d4;--pass:#0a7a55;--link:#1f5fd6}
@media(prefers-color-scheme:dark){:root{--bg:#0d1513;--ink:#e6efec;--soft:#94a8a2;--line:#263630;--rail:#263630;--pass:#3ecf9a;--link:#7fabff}}
*{box-sizing:border-box}body{margin:0 auto;max-width:62rem;padding:2rem 1.5rem 3rem;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
h1{font-size:1rem;margin:0}.big{font-size:clamp(3rem,10vw,5rem);font-weight:700;line-height:1;letter-spacing:-.04em;margin:.8rem 0 .4rem}.lead{font-size:1.15rem;margin:0;max-width:52ch}.soft,small{color:var(--soft)}
section{border-top:1px solid var(--line);margin-top:2rem;padding-top:1.2rem}h2{font-size:1.1rem;margin:0 0 .6rem}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.5rem 1rem .5rem 0;font-weight:400;white-space:nowrap}thead th{color:var(--soft);font-size:.87rem}tbody tr+tr>*{border-top:1px solid var(--line)}.n{text-align:right;font-variant-numeric:tabular-nums}
.bar{width:45%;min-width:9rem}.bar span{display:block;height:.75rem;background:var(--rail);border-radius:0 4px 4px 0}.bar i{display:block;height:100%;background:var(--pass);border-radius:0 4px 4px 0}
ul{list-style:none;margin:0;padding:0}li{padding:.5rem 0;overflow-wrap:anywhere}li+li{border-top:1px solid var(--line)}li small{display:block}a{color:var(--link)}
`;

// One file that opens anywhere, with nothing loaded from the network.
export function page(rows, { since, now = new Date(), server = 'https://github.com' }) {
  const all = summary(rows), open = rows.filter(r => WHY[r.verdict]).reverse(), day = d => d.toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const line = (name, s) => `<tr><th scope="row">${esc(name)}</th><td class="bar"><span aria-hidden="true"><i style="width:${s.percent || 0}%"></i></span></td><td class="n"><b>${share(s)}</b></td><td class="n">${s.proved}</td><td class="n">${s.unproved}</td><td class="n">${s.unknown + s.outdated + s.none}</td></tr>`;
  const lines = (title, first, list) => `<section><h2>${title}</h2><div class="scroll"><table><thead><tr><th scope="col">${first}</th><th scope="col" colspan="2">Share proved</th><th scope="col" class="n">Proved</th><th scope="col" class="n">Not proved</th><th scope="col" class="n">Not checked</th></tr></thead><tbody>${list.map(([n, s]) => line(n, s)).join('')}</tbody></table></div></section>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>What shipped with proof</title><style>${STYLE}</style><h1>What shipped with proof</h1>${all.merged ? `<p class="big">${share(all)}</p><p class="lead">${all.proved} of ${all.merged} merged pull requests with code had tests that proved the change.</p>` : `<p class="lead">${NONE}</p>`}
<p class="soft">${day(since)} to ${day(now)}.${all.broken ? ` ${all.broken} changed lines were broken on purpose, and the tests noticed ${all.noticed}.` : ''}${all.asked ? ` The linked issues asked for ${all.asked} things, and ${all.tested} have a test.` : ''}</p>
${all.merged ? lines('Over time', 'Month', byMonth(rows).filter(m => m.merged).map(m => [month(m.month), m])) : ''}${all.merged ? lines('By repository', 'Repository', byRepo(rows).filter(r => r.merged).map(r => [r.repo, r])) : ''}
${open.length ? `<section><h2>Merged without proof</h2><ul>${open.slice(0, 50).map(r => `<li><a href="${esc(`${server}/${r.repo}/pull/${r.number}`)}">${esc(r.title)}</a><small>${esc(r.repo)} #${r.number}. ${WHY[r.verdict]}.</small></li>`).join('')}</ul>${open.length > 50 ? `<p class="soft">And ${open.length - 50} older ones.</p>` : ''}</section>` : ''}
<section class="soft">Read from the comment Provelane leaves on each pull request. Pull requests without code are not counted. A proof shows that the tests exercise a change, not that the change is right.</section></html>
`;
}
