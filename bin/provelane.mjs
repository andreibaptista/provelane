#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { init, load } from '../src/config.mjs';
import { Controller } from '../src/controller.mjs';
import { fold } from '../src/fold.mjs';
import { answerLocally } from '../src/doubts.mjs';
import { answerOnGitHub, client, comment } from '../src/github.mjs';
import { learn, report } from '../src/learn.mjs';
import { controllerAlive, Log } from '../src/log.mjs';
import { markdown, prove } from '../src/prove.mjs';
import { initRules, loadRules, rulesDir, statusAll, sync } from '../src/rules.mjs';
import { serve } from '../src/server.mjs';

const HELP = `provelane: coding agents that have to prove their work

  provelane init            create .provelane/ in this repository
  provelane run             work through .provelane/tasks and open the dashboard
  provelane run --once      the same without the dashboard; exits when the queue is empty
  provelane ui              only the dashboard
  provelane status          one line per task
  provelane retry <task>    give a task that needs you another set of rounds
  provelane rules           which repositories have the current shared rules
  provelane rules init      start a rules folder here
  provelane rules sync      put the current rules on a branch in every repository that needs them
                            (add repository names to pick some, --force to overwrite local edits)
  provelane learn           read the documents, and write the first tests if there are none
                            --test <command> chooses how tests run, --more adds to existing tests
  provelane answer <n> <a>  answer a question from "learn" with bug, correct or unknown
  provelane prove           check, without AI, that the tests prove the current branch
                            --base <branch>, --test, --setup, --json; exits 1 if they do not
  provelane demo            see it work on a sample repository, with a scripted agent
  provelane demo learn      the same for "learn"

  --port <n>                dashboard port (4620)`;

const [cmd, ...rest] = process.argv.slice(2);
const flag = name => rest.includes(name);
const value = name => (flag(name) ? rest[rest.indexOf(name) + 1] || '' : '');
const port = rest.includes('--port') ? Number(rest[rest.indexOf('--port') + 1]) : 4620;
const root = () => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { throw new Error('This is not a git repository.'); } };

function table(state) {
  for (const t of state.tasks.values()) {
    const where = t.delivery?.url || (t.status === 'delivered' ? t.branch : t.reason || t.stage || '');
    console.log(`${t.status.padEnd(10)} ${t.id.padEnd(28)} round ${t.rounds.length}  ${where}`);
  }
}

function showLearned(r) {
  console.log(`\n${report(r)}`);
  if (r.needsCommand) console.log(`There are no tests yet. To have them written, choose the command that runs them. The agent suggests:\n\n  provelane learn --test "${r.testCommand.replace(/[^\x20-\x7e]/g, '')}"\n\nRead it before you use it. The study is saved and will not be paid for twice.`);
  else if (!r.branch) console.log('This project already has tests. Use --more to add tests for these promises.');
  else console.log(`${r.url || `Branch: ${r.branch}`}\nCost: $${r.cost.toFixed(2)}. Read the tests before you merge them.`);
}

async function proveCommand() {
  const env = name => process.env[`PROOF_${name}`] || '', dir = root();
  const base = value('--base') || env('BASE') || 'main';
  // Settings come from the base, so a change cannot loosen the check it has to pass.
  let cfg = {}; try { cfg = JSON.parse(execFileSync('git', ['show', `${base}:.provelane/config.json`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* no settings there */ }
  const mutants = env('MUTANTS') === '' ? cfg.mutants ?? 6 : Number(env('MUTANTS'));
  const r = await prove({ root: dir, base, head: env('HEAD'), test: value('--test') || env('TEST') || cfg.test || 'npm test', setup: value('--setup') || env('SETUP') || cfg.setup, coverage: env('COVERAGE') || cfg.coverage,
    sensitivePaths: [...(cfg.sensitive || []), ...env('SENSITIVE').split('\n').map(s => s.trim()).filter(Boolean)], mutants, minutes: cfg.testMinutes }, s => console.error(s));
  const text = markdown(r);
  console.log(flag('--json') ? JSON.stringify(r, null, 2) : text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${r.verdict}\n`);
  if (env('PR') && env('TOKEN')) {
    // Pull requests from forks get a read-only token. The result is still in the job summary.
    try { await comment(client({ repo: process.env.GITHUB_REPOSITORY, token: env('TOKEN'), api: process.env.GITHUB_API_URL }), env('PR'), text); } catch (e) { console.error(`No comment written: ${e.message}`); }
  }
  const failed = ['unproved', 'unknown'].includes(r.verdict);
  process.exitCode = failed && env('REQUIRE') !== 'false' ? 1 : 0;
}

async function run(cfg) {
  const controller = new Controller(cfg);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { controller.stop(); setTimeout(() => process.exit(130), 500); });
  if (!flag('--once')) console.log(`Dashboard: ${(await serve(cfg, port)).url}   (Ctrl-C stops)`);
  const state = await controller.run();
  table(state);
  if (flag('--once')) process.exit([...state.tasks.values()].some(t => t.status === 'attention') ? 1 : 0);
}

const commands = {
  init() { console.log(`Created ${init(root())}\nNext: set "test" in config.json, then add a task such as tasks/01-first-task.md.`); },
  run: () => run(load(root())),
  async ui() { console.log(`Dashboard: ${(await serve(load(root()), port)).url}   (Ctrl-C stops)`); },
  status() { table(fold(new Log(load(root()).state).read())); },
  retry() {
    const cfg = load(root()), log = new Log(cfg.state), id = rest[0], t = fold(log.read()).tasks.get(id);
    if (controllerAlive(cfg.state)) throw new Error('Stop the running controller first.');
    if (t?.status !== 'attention') throw new Error(`"${id || ''}" is not waiting for you.`);
    log.append('task.retry', { task: id });
    console.log(`${id} is back in the queue. Start it with "provelane run".`);
  },
  async rules() {
    const [sub, ...names] = rest.filter(a => !a.startsWith('--'));
    if (sub === 'init') { initRules(process.cwd()); console.log('Created rules.json and RULES.md. List your repositories in rules.json.'); return; }
    if (sub && sub !== 'sync') throw new Error(`Unknown: provelane rules ${sub}`);
    const rules = loadRules(existsSync('rules.json') ? process.cwd() : rulesDir(load(root())) || process.cwd());
    const unknown = names.filter(n => !rules.repositories.some(r => basename(r.path) === n));
    if (unknown.length) throw new Error(`Not in rules.json: ${unknown.join(', ')}`);
    const rows = [];
    if (sub) for (const r of rules.repositories.filter(r => !names.length || names.includes(basename(r.path)))) rows.push(await sync(rules, r, { force: flag('--force') }));
    else rows.push(...await statusAll(rules));
    console.log(`Rules ${rules.version}`);
    for (const r of rows) console.log(`${r.state.padEnd(10)} ${r.name.padEnd(28)} ${r.url || r.branch || r.detail || r.version || ''}`);
    if (rows.some(r => r.state === 'error')) process.exitCode = 1;
  },
  async learn() {
    const r = await learn(load(root(), { optional: true, test: value('--test') }), { say: s => console.log(s), more: flag('--more') });
    showLearned(r);
  },
  answer() {
    const cfg = load(root(), { optional: true }), file = join(cfg.state, 'learn.json');
    if (!existsSync(file)) throw new Error('There are no questions. Run "provelane learn" first.');
    const d = JSON.parse(readFileSync(file, 'utf8')).doubts[Number(rest[0]) - 1];
    if (!d) throw new Error('Use the number of a question, for example: provelane answer 1 bug');
    let by = 'unknown'; try { by = execFileSync('git', ['config', 'user.name'], { cwd: cfg.root, encoding: 'utf8' }).trim(); } catch { /* no name set */ }
    const { task } = answerLocally(cfg, d.id, rest[1], by);
    console.log(`Saved.${task ? ` New task: ${task}` : ''}`);
  },
  async 'github-answer'() {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    console.log(await answerOnGitHub(client({ repo: process.env.GITHUB_REPOSITORY, token: process.env.PROOF_TOKEN, api: process.env.GITHUB_API_URL }), event));
  },
  prove: proveCommand,
  async demo() {
    if (rest[0] === 'learn') {
      const { makeLearnDemo } = await import('../demo/make.mjs'), cfg = load(makeLearnDemo());
      console.log(`Sample repository: ${cfg.root}`);
      showLearned(await learn(cfg, { say: s => console.log(s) }));
      if (!flag('--once')) console.log(`Dashboard: ${(await serve(cfg, port)).url}   (Ctrl-C stops)`);
      return;
    } const { makeDemo } = await import('../demo/make.mjs'); const dir = makeDemo(); console.log(`Sample repository: ${dir}`); await run(load(dir)); },
};

if (!commands[cmd]) { console.log(HELP); process.exit(cmd && cmd !== 'help' && cmd !== '--help' ? 2 : 0); }
try { await commands[cmd](); } catch (e) { console.error(e.message); process.exit(1); }
