#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { advise, keyIsSafe, linkedIssues, tryOut } from '../src/advise.mjs';
import { init, load } from '../src/config.mjs';
import { Controller } from '../src/controller.mjs';
import { fold } from '../src/fold.mjs';
import { answerLocally } from '../src/doubts.mjs';
import { answerOnGitHub, client, comment } from '../src/github.mjs';
import { collect, page, table as historyTable } from '../src/history.mjs';
import { learn, report } from '../src/learn.mjs';
import { controllerAlive, Log } from '../src/log.mjs';
import { lookback, page as lookbackPage, table as lookbackTable } from '../src/lookback.mjs';
import { markdown, prove } from '../src/prove.mjs';
import { initRules, loadRules, rulesDir, statusAll, sync } from '../src/rules.mjs';
import { serve } from '../src/server.mjs';
import { detect, FILE, openPullRequest, repository, workflow } from '../src/setup.mjs';

const HELP = `provelane: coding agents that have to prove their work

  provelane setup           find the language and test command, and open a pull request that adds the proof
                            --print only shows the file, --write only creates it here,
                            --test and --setup correct a wrong guess, --ai adds the optional Claude key
  provelane history [repo]  how much of what was merged had been proved, by month
                            name several as owner/repo, --days <n> (90), --out <file.html> for a page
  provelane lookback        run the proof on changes that were already merged here; uses no AI
                            --last <n> (10), --test, --setup, --out <file.html> for a page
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
                            --suggest asks Claude for the missing test and runs it first
                            --issue <file> lists what an issue asks for and which test covers it
                            (these two need ANTHROPIC_API_KEY and cost money)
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

const env = name => process.env[`PROOF_${name}`] || '';

function proofOptions() {
  const dir = root(), base = value('--base') || env('BASE') || 'main';
  // Settings come from the base, so a change cannot loosen the check it has to pass.
  let cfg = {}; try { cfg = JSON.parse(execFileSync('git', ['show', `${base}:.provelane/config.json`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* no settings there */ }
  return { root: dir, base, head: env('HEAD'), test: value('--test') || env('TEST') || cfg.test || 'npm test', setup: value('--setup') || env('SETUP') || cfg.setup, only: env('ONLY') || cfg.only, coverage: env('COVERAGE') || cfg.coverage,
    sensitivePaths: [...(cfg.sensitive || []), ...env('SENSITIVE').split('\n').map(s => s.trim()).filter(Boolean)], mutants: env('MUTANTS') === '' ? cfg.mutants ?? 6 : Number(env('MUTANTS')), minutes: cfg.testMinutes };
}

const event = () => { try { return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')); } catch { return {}; } };
const github = () => client({ repo: process.env.GITHUB_REPOSITORY, token: env('TOKEN'), api: process.env.GITHUB_API_URL });
const say = s => console.error(s);

async function askAbout(r, opts, key, issues) {
  const help = await advise({ key, model: value('--model') || env('MODEL') || undefined, api: process.env.ANTHROPIC_BASE_URL || undefined }, opts.root, r, { test: opts.test, issues });
  help.errors.forEach(say);
  r.requirements = help.requirements;
  return help.candidates;
}

// In the Action, each part is a process of its own. The one with the key never runs code from the pull request.
const parts = {
  async prove(file) { const r = await prove(proofOptions(), say); writeFileSync(file, JSON.stringify(r)); },
  async ask(file, r) {
    const e = event(), repo = process.env.GITHUB_REPOSITORY;
    if (!keyIsSafe(process.env.GITHUB_EVENT_NAME, e)) return say('No AI help: this pull request comes from outside the repository, or the workflow does not use the "pull_request" event.');
    const issues = [];
    for (const n of linkedIssues(e.pull_request?.body, repo)) {
      const i = await github()('GET', `issues/${n}`).catch(() => null);
      if (!i) say(`Issue ${n} could not be read. The job needs the permission "issues: read".`);
      else if (!i.pull_request) issues.push({ number: n, title: i.title, body: i.body });
    }
    if (r.verdict === 'nothing' || (!r.gaps.length && !issues.length)) return;
    r.candidates = await askAbout(r, proofOptions(), env('KEY'), issues);
    writeFileSync(file, JSON.stringify(r));
  },
  async try(file, r) {
    if (!r.candidates?.length) return;
    r.suggestions = await tryOut(proofOptions(), r, r.candidates, say);
    writeFileSync(file, JSON.stringify(r));
  },
  report: (file, r) => publish(r),
};

async function publish(r) {
  const pull = event().pull_request, text = markdown(r, pull && { server: process.env.GITHUB_SERVER_URL, repo: pull.head.repo?.full_name, branch: pull.head.ref });
  console.log(flag('--json') ? JSON.stringify(r, null, 2) : text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${r.verdict}\n`);
  if (env('PR') && env('TOKEN')) {
    // Pull requests from forks get a read-only token. The result is still in the job summary.
    try { await comment(github(), env('PR'), text); } catch (e) { say(`No comment written: ${e.message}`); }
  }
  const failed = ['unproved', 'unknown'].includes(r.verdict);
  process.exitCode = failed && env('REQUIRE') !== 'false' ? 1 : 0;
}

async function proveCommand() {
  const part = value('--part');
  if (part) { const file = env('FILE'); return parts[part](file, part === 'prove' ? null : JSON.parse(readFileSync(file, 'utf8'))); }
  const opts = proofOptions(), r = await prove(opts, say), key = process.env.ANTHROPIC_API_KEY, wanted = value('--issue');
  if (flag('--suggest') || wanted) {
    if (!key) throw new Error('Set ANTHROPIC_API_KEY first. --suggest and --issue ask Claude, which costs money on your account.');
    const issues = wanted ? [{ number: 1, title: '', body: readFileSync(wanted, 'utf8') }] : [];
    if (!flag('--suggest')) r.asked = r.gaps, r.gaps = [];
    const candidates = await askAbout(r, opts, key, issues);
    if (r.asked) { r.gaps = r.asked; delete r.asked; } else r.suggestions = await tryOut(opts, r, candidates, say);
  }
  await publish(r);
}

async function run(cfg) {
  const controller = new Controller(cfg);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { controller.stop(); setTimeout(() => process.exit(130), 500); });
  if (!flag('--once')) console.log(`Dashboard: ${(await serve(cfg, port)).url}   (Ctrl-C stops)`);
  const state = await controller.run();
  table(state);
  if (flag('--once')) process.exit([...state.tasks.values()].some(t => t.status === 'attention') ? 1 : 0);
}

const token = () => process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

async function setupCommand() {
  const dir = root(), found = detect(dir), ai = flag('--ai');
  const d = { language: 'unknown', setup: '', before: [], others: [], ...found, ...(value('--test') && { test: value('--test') }), ...(value('--setup') && { setup: value('--setup') }) };
  if (!d.test) throw new Error(`${found ? `This looks like ${found.language}, but it has no test command.` : 'No known project file was found here.'} Name the command that runs the tests: provelane setup --test "..."`);
  say(`Language: ${d.language}\nTests:    ${d.test}${d.setup ? `\nSetup:    ${d.setup}` : ''}${d.others?.length ? `\nAlso found: ${d.others.join(', ')}. One workflow covers one of them; use --test to pick another.` : ''}\n`);
  const text = workflow(d, { version, ai });
  if (flag('--print')) return console.log(text);
  if (flag('--write')) {
    if (existsSync(join(dir, FILE))) throw new Error(`${FILE} already exists.`);
    mkdirSync(dirname(join(dir, FILE)), { recursive: true });
    writeFileSync(join(dir, FILE), text);
    return console.log(`Created ${FILE}. Commit it to turn the proof on.`);
  }
  const r = await openPullRequest(dir, d, { version, ai, token: token(), say });
  console.log(r.open ? `Pull request: ${r.url}` : `The branch is ready. Open the pull request here:\n${r.url}`);
}

async function historyCommand() {
  const valued = ['--days', '--out'], repos = rest.filter((a, i) => !a.startsWith('--') && !valued.includes(rest[i - 1]));
  if (!repos.length) { const own = repository(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root(), encoding: 'utf8' })); if (own) repos.push(own); }
  if (!repos.length || repos.some(r => !/^[\w.-]+\/[\w.-]+$/.test(r))) throw new Error('Name repositories as owner/repo.');
  const days = Number(value('--days') || 90), since = new Date(Date.now() - days * 864e5), rows = [];
  if (!(days > 0)) throw new Error('--days must be a number above zero.');
  for (const repo of repos) rows.push(...await collect(client({ repo, token: token(), api: process.env.GITHUB_API_URL }), repo, since));
  rows.sort((a, b) => a.merged.localeCompare(b.merged));
  console.log(flag('--json') ? JSON.stringify(rows, null, 2) : historyTable(rows));
  if (value('--out')) { writeFileSync(value('--out'), page(rows, { since })); say(`Page: ${value('--out')}`); }
}

async function lookbackCommand() {
  const dir = root(), found = detect(dir) || {}, opts = proofOptions(), last = Number(value('--last') || 10);
  if (!Number.isInteger(last) || last < 1) throw new Error('--last must be a whole number above zero.');
  // A command given by hand or in the settings wins over the one that was detected.
  const test = value('--test') || env('TEST') || (opts.test === 'npm test' && found.test) || opts.test, setup = opts.setup || found.setup || '';
  say(`Tests: ${test}${setup ? `\nSetup: ${setup}` : ''}\nThis runs the code of this repository's past commits on this machine.\n`);
  const rows = await lookback({ ...opts, test, setup, mutants: env('MUTANTS') === '' ? 3 : opts.mutants, last }, say);
  console.log(flag('--json') ? JSON.stringify(rows, null, 2) : lookbackTable(rows));
  if (value('--out')) { writeFileSync(value('--out'), lookbackPage(rows, { name: basename(dir) })); say(`Page: ${value('--out')}`); }
}

const commands = {
  setup: setupCommand,
  lookback: lookbackCommand,
  history: historyCommand,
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
