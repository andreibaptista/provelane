// Reads what a project promises, has tests written by an agent that never sees the code, and turns every
// disagreement into a question for a person. A test is never bent to fit what the code does today.
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ask } from './agent.mjs';
import { DECISIONS, DOUBTS, doubtId, order, readDecisions, settled } from './doubts.mjs';
import { isCode, isDoc, isManifest, isTest, sensitive } from './files.mjs';
import { addWorktree, discard, git, head } from './git.mjs';
import { takeLock } from './log.mjs';
import { plan, tryAll } from './mutate.mjs';
import { checkContainer, command } from './container.mjs';
import { must, run, tail } from './proc.mjs';
import * as prompts from './prompts.mjs';

const text = { type: 'string' }, object = props => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
const list = props => ({ type: 'array', items: object(props) });
export const STUDY = object({ summary: text, testCommand: text, promises: list({ says: text, doc: text, quote: text, code: text }), rules: list({ says: text, code: text }), interface: text });
export const COVER = object({ tests: list({ item: { type: 'integer' }, file: text }) });
export const JUDGE = object({ cause: { enum: ['test', 'code'] }, does: text, code: text, impact: { enum: ['high', 'medium', 'low'] }, security: { type: 'boolean' }, hint: text });

export const BRANCH = 'provelane/first-tests';
const UNCONFIRMED = 'Unconfirmed rule';
const flat = s => String(s).replace(/[\s*_`>#|"“”]+/g, ' ').trim().toLowerCase();
const answer = a => { if (a.structured) return a.structured; try { return JSON.parse(a.text.slice(a.text.indexOf('{'), a.text.lastIndexOf('}') + 1)); } catch { return null; } };

// An agent can misremember a document. A promise counts only if its quote really is in the file it names.
export function checkQuotes(items, docs) {
  const real = [], invented = [];
  for (const p of items) (docs.has(p.doc) && flat(p.quote).length > 8 && flat(docs.get(p.doc)).includes(flat(p.quote)) ? real : invented).push(p);
  return { real, invented };
}

// Each test has to carry its reason, so that a later reader can tell a promise from a habit of the code.
export const citesSource = (item, source) => (item.quote ? source.includes(item.doc) && flat(source.replace(/^\s*(\/\/|#|\*|--)/gm, ' ')).includes(flat(item.quote)) : source.includes(UNCONFIRMED));

function snippet(cwd, code) {
  const m = String(code).match(/^(.+?):(\d+)(?:-(\d+))?$/), file = m ? m[1] : String(code);
  if (file.includes('..') || file.startsWith('/') || !existsSync(join(cwd, file)) || !lstatSync(join(cwd, file)).isFile()) return { file: null, text: '' };
  const lines = readFileSync(join(cwd, file), 'utf8').split('\n');
  return { file, text: m ? lines.slice(m[2] - 1, Math.min(m[3] || m[2], Number(m[2]) + 30)).join('\n') : '' };
}

export async function learn(cfg, { say = () => {}, more = false } = {}) {
  await checkContainer(cfg);
  const release = takeLock(cfg.state), cwd = join(cfg.worktrees, 'first-tests'), blind = mkdtempSync(join(tmpdir(), 'provelane-blind-'));
  let cost = 0;
  const agent = async (role, prompt, schema, { session, where = cwd, task = 'learn', round = 1 } = {}) => {
    const a = await ask(cfg, { role, task, round, prompt, schema, session, cwd: where });
    cost += a.cost;
    if (!a.ok) throw new Error(`The agent failed: ${a.error}`);
    return { ...a, value: answer(a) };
  };
  try {
    if ((await run('git', ['rev-parse', '--verify', '-q', `refs/heads/${BRANCH}`], { cwd: cfg.root })).code === 0 && !existsSync(cwd)) throw new Error(`The branch ${BRANCH} already exists. Merge or delete it first.`);
    await addWorktree(cfg.root, cwd, BRANCH, cfg.base, true);
    await discard(cwd);
    const base = await head(cwd), files = (await git(cwd, 'ls-files', '-z')).split('\0').filter(f => f && lstatSync(join(cwd, f), { throwIfNoEntry: false })?.isFile());
    const docs = new Map(files.filter(f => (isDoc(f) && !f.startsWith('.provelane/')) || f === DECISIONS).slice(0, 200).map(f => [f, readFileSync(join(cwd, f), 'utf8')]));
    if (![...docs.keys()].some(isDoc)) throw new Error('There are no documents to read. Write a README that says what the project does, then try again.');

    // The study costs money, so it is kept until the project changes.
    const memo = join(cfg.state, 'study.json');
    let study = existsSync(memo) ? JSON.parse(readFileSync(memo, 'utf8')) : null;
    if (study?.base !== base) {
      say(`Reading ${docs.size} ${docs.size === 1 ? 'document' : 'documents'} and the code they describe`);
      const v = (await agent('study', prompts.study([...docs.keys()]), STUDY)).value;
      if (!Array.isArray(v?.promises) || !Array.isArray(v.rules)) throw new Error('The agent gave no usable answer about the project.');
      const { real, invented } = checkQuotes(v.promises, docs);
      study = { base, docs: [...docs.keys()], summary: String(v.summary || ''), testCommand: String(v.testCommand || ''), interface: String(v.interface || ''), invented: invented.length,
        items: [...real, ...v.rules.map(r => ({ says: String(r.says), code: String(r.code), doc: null, quote: null }))].map((p, i) => ({ ...p, n: i + 1 })) };
      writeFileSync(memo, JSON.stringify(study));
    }
    const result = { base, at: new Date().toISOString(), docs: study.docs, summary: study.summary, testCommand: study.testCommand, invented: study.invented, hadTests: files.some(isTest),
      items: study.items.map(p => ({ ...p, state: 'untested' })), doubts: [], mutants: [], branch: null };
    const save = () => { result.cost = cost; writeFileSync(join(cfg.state, 'learn.json'), JSON.stringify(result)); return result; };
    if (result.hadTests && !more) return save();
    if (!study.items.length) throw new Error('The documents make no promise that a test could check.');
    // The suggestion came from an agent that read untrusted text, so a person has to choose the command.
    if (!cfg.testChosen) { result.needsCommand = true; return save(); }
    if (cfg.setup) { const r = await command(cfg, cfg.setup, cwd, { setup: true }); if (r.code !== 0) throw new Error(`The setup command failed: ${tail(r.err || r.out, 600)}`); }
    const suite = async () => { const r = await command(cfg, cfg.test, cwd); return { ok: r.code === 0, output: tail(r.out + r.err) }; };
    if (result.hadTests && !(await suite()).ok) throw new Error(`The existing tests fail with "${cfg.test}". Fix that first.`);

    // The writer's folder has the documents, the manifests and the existing tests. The code is not in it.
    for (const f of files.filter(f => isDoc(f) || isManifest(f) || isTest(f))) cpSync(join(cwd, f), join(blind, f), { recursive: true });
    let open = result.items, session = null, notes = '';
    const existing = new Set(files), kept = new Map();
    for (let round = 1; round <= 3 && open.length; round++) {
      say(round === 1 ? `Writing tests for ${open.length} promises and rules, without showing the code` : `Correcting ${open.length} ${open.length === 1 ? 'test' : 'tests'} that called the code wrongly`);
      const a = await agent('cover', round === 1 ? prompts.cover(study, open) : prompts.recover(notes), COVER, { session, where: blind, round });
      session = a.session;
      const claimed = new Map((a.value?.tests || []).map(t => [t.item, String(t.file)])), again = [];
      for (const item of open) {
        const file = claimed.get(item.n), bad = hint => { item.why = hint; again.push([item, hint]); };
        const from = file && !file.startsWith('/') && !file.split('/').includes('..') ? join(blind, file) : null;
        if (!from || !lstatSync(from, { throwIfNoEntry: false })?.isFile()) { bad('There is no test file for it.'); continue; }
        if (!isTest(file) || existing.has(file) || [...kept.values()].includes(file)) { bad('It needs a new test file of its own, in a place and with a name that marks it as a test.'); continue; }
        const source = readFileSync(from, 'utf8'), to = join(cwd, file);
        if (!citesSource(item, source)) { bad('The comment with its source is missing or not exact.'); continue; }
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, source);
        const r = await suite();
        if (r.ok) {
          // A test in a place the command never looks at would pass too. Broken on purpose, it has to fail.
          writeFileSync(to, source + '\n)(}{ provelane probe\n');
          const seen = !(await suite()).ok;
          writeFileSync(to, source);
          if (!seen) { rmSync(to); bad(`The command "${cfg.test}" does not run this file. Use another place or name.`); continue; }
          Object.assign(item, { state: item.quote ? 'proven' : 'observed', test: file, why: undefined });
          kept.set(item.n, file);
          continue;
        }
        rmSync(to);
        const v = (await agent('review-judge', prompts.judge(item, file, source, r.output), JUDGE, { task: `learn-${item.n}`, round })).value;
        if (!['test', 'code'].includes(v?.cause)) { item.why = 'Nobody could say why its test fails.'; continue; }
        if (v.cause === 'test') { bad(String(v.hint)); continue; }
        const part = snippet(cwd, v.code), area = part.file && sensitive(part.file, cfg.sensitive);
        Object.assign(item, { state: 'doubt', why: undefined });
        result.doubts.push({ id: doubtId(item, part.file), item: item.n, says: item.says, doc: item.doc, quote: item.quote, does: String(v.does), code: String(v.code).replace(/:(\d+)-\1$/, ':$1'), file: part.file, snippet: part.text,
          impact: area && v.impact !== 'high' ? 'high' : v.impact, private: !!v.security || ['sign-in and permissions', 'secrets and encryption'].includes(area), testFile: file, test: source });
      }
      open = again.map(([item]) => item);
      notes = again.map(([item, hint]) => `${item.n}. ${hint}`).join('\n');
    }

    const known = [...readDecisions(cwd), ...readDecisions(cfg.root), ...readDecisions(cfg.state)];
    result.doubts = order(result.doubts.map(d => { const s = settled(d, known, f => (existsSync(join(cwd, f)) ? readFileSync(join(cwd, f), 'utf8') : '')); return s ? { ...d, answer: s.answer, by: s.by, on: s.on } : d; }));
    if (kept.size) {
      say('Breaking the code on purpose, to see if the tests notice');
      const named = [...new Set(result.items.filter(i => i.test).map(i => i.code.replace(/:.*$/, '')))].filter(f => existing.has(f) && isCode(f));
      const targets = named.map(file => ({ file, lines: readFileSync(join(cwd, file), 'utf8').split('\n').map((_, i) => i + 1) }));
      if (!(await suite()).ok) throw new Error('The new tests pass one by one but fail together.');
      result.mutants = await tryAll(cwd, plan(cwd, targets, cfg.mutants), async () => (await suite()).ok, { minutes: cfg.testMinutes });
    }
    // Security questions stay on this machine. A public pull request would tell everyone where to look.
    const open2 = result.doubts.filter(d => !d.private);
    mkdirSync(join(cwd, '.provelane'), { recursive: true });
    writeFileSync(join(cwd, '.provelane/project.md'), projectFile(result));
    if (open2.length) writeFileSync(join(cwd, DOUBTS), JSON.stringify(open2, null, 2) + '\n');
    // Only these files. Whatever the setup or the test runs left behind stays out.
    await git(cwd, 'add', '-f', '--', ...kept.values(), '.provelane/project.md', ...(open2.length ? [DOUBTS] : []));
    await git(cwd, 'commit', '-q', '--no-verify', '-m', 'Add first tests, taken from the documents');
    result.branch = BRANCH;
    if (cfg.deliver === 'github') {
      await must('git', ['push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`], { cwd });
      result.url = (await must('gh', ['pr', 'create', '--base', cfg.base, '--head', BRANCH, '--title', 'First tests, and questions about what the project should do', '--body-file', '-'], { cwd, input: report(result, { shared: true }) })).split('\n').at(-1);
    }
    await git(cfg.root, 'worktree', 'remove', '--force', cwd);
    return save();
  } finally { rmSync(blind, { recursive: true, force: true }); release(); }
}

const quoted = p => (p.quote ? `"${p.quote.replace(/\s+/g, ' ').trim()}" (${p.doc})` : 'No document says so.');

// Later builders and reviewers read this file, so it holds only what a person can check line by line.
const projectFile = r => {
  const of = s => r.items.filter(i => i.state === s), lines = l => l.map(p => `- ${p.says} ${quoted(p)}`).join('\n');
  return [`# What this project does\n\n${r.summary}`, of('proven').length && `## Promised and tested\n\n${lines(of('proven'))}`,
    of('observed').length && `## True today, but not confirmed by anyone\n\n${of('observed').map(p => `- ${p.says}`).join('\n')}`].filter(Boolean).join('\n\n') + '\n';
};

const ANSWERS = 'Answer in a comment, one line per question. Only people who can write to this repository are heard.\n\n```\n/provelane 1 bug       the code is wrong\n/provelane 1 correct   the code is right, and the document is out of date\n/provelane 1 unknown   leave it open\n```';

export function report(r, { shared = false } = {}) {
  const of = s => r.items.filter(i => i.state === s), out = [r.summary, ''], quiet = r.mutants.filter(m => !m.noticed);
  const mine = r.doubts.filter(d => !shared || !d.private), doubts = mine.filter(d => !d.answer);
  const section = (title, rows) => rows.length && out.push(`### ${title}`, '', ...rows, '');
  if (doubts.length) {
    out.push(`## ${doubts.length} ${doubts.length === 1 ? 'question needs' : 'questions need'} a person`, '');
    for (const d of doubts.slice(0, 10)) out.push(`**${mine.indexOf(d) + 1}. ${d.says}**${d.private ? ' (kept on this machine)' : ''}`, `- Source: ${quoted(d)}`, `- The code: ${d.does} See \`${d.code}\`.`, `- Impact: ${d.impact}`, '');
    if (doubts.length > 10) out.push(`${doubts.length - 10} more questions follow after these.`, '');
    if (shared) out.push(ANSWERS, '');
  }
  out.push('## What the project promises', '');
  section('Tested, with a source', of('proven').map(p => `- ${p.says} ${quoted(p)} \`${p.test}\``));
  section('True today, but unconfirmed', of('observed').map(p => `- ${p.says} \`${p.test}\``));
  section('Not tested', of('untested').map(p => `- ${p.says}${p.why ? ` ${p.why}` : ''}`));
  if (r.mutants.length) section('Do the tests notice a mistake?', [`${r.mutants.length} lines were broken on purpose, one at a time. The tests noticed ${r.mutants.length - quiet.length}.`, ...quiet.map(m => `- \`${m.file}:${m.line}\` can change without a failing test.`)]);
  if (r.invented) out.push(`${r.invented} ${r.invented === 1 ? 'claim was' : 'claims were'} dropped, because the quote is not in the document it named.`, '');
  return out.join('\n');
}
