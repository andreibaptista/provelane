// Questions for a person, and their answers. An answer is kept in the repository, so nobody is asked twice.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DECISIONS = '.provelane/decisions.json', DOUBTS = '.provelane/doubts.json';
export const ANSWERS = ['bug', 'correct', 'unknown'];
const flat = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

export const doubtId = (item, file) => createHash('sha256').update(`${flat(item.quote || item.says)}|${file}`).digest('hex').slice(0, 8);
const RANK = { high: 0, medium: 1, low: 2 };
export const order = doubts => [...doubts].sort((a, b) => (RANK[a.impact] ?? 1) - (RANK[b.impact] ?? 1) || a.item - b.item);

// The state folder is not in git, so its file has no .provelane folder around it.
const place = dir => (dir.endsWith('/state') ? join(dir, 'decisions.json') : join(dir, DECISIONS));
export const readDecisions = dir => (existsSync(place(dir)) ? JSON.parse(readFileSync(place(dir), 'utf8')) : []);

// An answer holds as long as the code it was about is still there. If that part changes, the question returns.
export const settled = (doubt, decisions, read) => decisions.findLast(d => d.id === doubt.id && (!d.file || !d.snippet || flat(read(d.file)).includes(flat(d.snippet))));

export const decision = (d, answer, by) => ({ id: d.id, answer, by, on: new Date().toISOString().slice(0, 10), says: d.says, doc: d.doc, quote: d.quote,
  ruling: answer === 'bug' ? d.says : answer === 'correct' ? d.does : 'Not decided yet.', file: d.file, snippet: d.snippet });

const line = s => String(s).replace(/\s+/g, ' ').trim();
const fence = s => { const ticks = '`'.repeat(Math.max(3, ...[...String(s).matchAll(/`+/g)].map(m => m[0].length + 1))); return `${ticks}\n${String(s).trim()}\n${ticks}`; };

// "Bug" asks for a fix that has to pass the test which found it. "Correct" asks for a better document.
export function followUp(d, answer) {
  if (answer === 'bug') return { name: `fix-${d.id}.md`, text: `# Make the code keep its promise: ${line(d.says).slice(0, 80)}\n\nWanted: ${line(d.says)}\n${d.quote ? `Source: ${d.doc}, "${line(d.quote)}"\n` : ''}Today: ${line(d.does)}\nWhere: ${line(d.code)}\n\nThis test found the problem. Add it as \`${line(d.testFile)}\`, unchanged:\n\n${fence(d.test)}\n` };
  if (answer === 'correct' && d.doc) return { name: `doc-${d.id}.md`, text: `---\ntest-first: no\nready-check: no\n---\n# Correct ${d.doc}: ${line(d.says).slice(0, 80)}\n\nThe document says: "${line(d.quote)}"\nThe code is right: ${line(d.does)}\n\nChange the document so that it says what the code does. Do not change the code.\n` };
  return null;
}

export const add = (decisions, next) => [...decisions.filter(d => d.id !== next.id), next];

// Answers given on this machine: in the dashboard or with "provelane answer".
export function answerLocally(cfg, id, answer, by) {
  if (!ANSWERS.includes(answer)) throw new Error('Answer with bug, correct or unknown.');
  const file = join(cfg.state, 'learn.json'), r = JSON.parse(readFileSync(file, 'utf8')), d = r.doubts.find(x => x.id === id);
  if (!d) throw new Error('That question does not exist.');
  const home = d.private ? cfg.state : cfg.root, tasks = join(d.private ? cfg.state : cfg.dir, 'tasks'), task = followUp(d, answer);
  mkdirSync(join(home, d.private ? '' : '.provelane'), { recursive: true });
  writeFileSync(place(home), JSON.stringify(add(readDecisions(home), decision(d, answer, by)), null, 2) + '\n');
  if (task) { mkdirSync(tasks, { recursive: true }); writeFileSync(join(tasks, task.name), task.text); }
  Object.assign(d, { answer, by, on: new Date().toISOString().slice(0, 10) });
  writeFileSync(file, JSON.stringify(r));
  return { doubt: d, task: task && join(tasks, task.name) };
}

export const parseAnswers = body => [...String(body).matchAll(/^\s*\/provelane\s+#?(\d{1,3})[:.]?\s+(bug|correct|unknown)\b/gim)].map(m => ({ n: Number(m[1]), answer: m[2].toLowerCase() }));
