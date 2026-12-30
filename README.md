# Provelane

Proof for code, whether an agent or a person wrote it. Provelane does three things, and you can use each one alone:

- **[Prove a pull request](#prove-a-pull-request).** A GitHub Action runs the new tests with and without the change, and says whether they prove it. It needs no AI and no server. With a Claude key it also suggests the missing test and checks the linked issue.
- **[Learn a project](#learn-a-project).** An agent reads the documents and writes the first tests without seeing the code. Where the two disagree, you get a question.
- **[Give agents a queue](#give-agents-a-queue).** Agents build the tasks, a controller checks them, and a dashboard shows what is proven, by which test, and what was caught on the way.

![A task on the dashboard: it is proven, a diagram shows how security sent the first version back and the second one passed, and each promise has a test](docs/dashboard.png)

## Try it

You need Node 20.11 or newer and git. There is nothing to install, and the demo uses a scripted agent, so it costs nothing.

```sh
git clone https://github.com/andreibaptista/provelane
cd provelane
npm run demo
```

Open http://localhost:4620. Five tasks run on a sample repository. One is sent back for a path traversal, one fails its tests, and one never gets built, because the task leaves a question open. The Rules tab shows four sample repositories, three of them behind. The demo's code and verdicts are scripted. Its worktrees, commits and test runs are real.

`node bin/provelane.mjs demo learn` shows the second part, on a sample project with two broken promises.

## Prove a pull request

One command, inside your repository:

```sh
npx github:andreibaptista/provelane#v0.4.0 setup
```

It finds the language and the test command, and pushes a branch with one workflow file. With `GITHUB_TOKEN` set it opens the pull request too, otherwise it prints the link that does. Your checkout is not touched. `--print` only shows the file, and `--test "..."` corrects a wrong guess.

The file looks like this, if you would rather write it yourself:

```yaml
name: proof
on: pull_request
permissions: { contents: read, pull-requests: write }
jobs:
  proof:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0, persist-credentials: false }
      - uses: andreibaptista/provelane@v0.4.0
        with:
          setup: npm ci
          test: npm test
```

It works with any language whose tests run from one command. For each pull request it answers these questions with test runs, not opinions:

1. Do the tests pass with the change?
2. Do the new tests **fail on the old code**? If they pass there too, they prove nothing about this change.
3. If a changed line is broken on purpose, does any test notice?
4. Does the change touch sign-in, secrets, database migrations or CI? These are listed for a closer look.

The answer is one comment that stays up to date: proved, not proved, or could not be checked, for one exact commit. When something is not proved, it names the case that has no test, down to the line. Pull requests from forks get it in the job summary instead, because GitHub gives them a read-only token.

| Input | Meaning |
| --- | --- |
| `require: true` | Fails the job unless the change is proved |
| `coverage` | An LCOV file your test command writes. Changed lines that no test runs are listed |
| `sensitive` | More path prefixes to flag, one per line |
| `mutants` | Lines to break on purpose, 6 by default. Each one costs a test run |
| `test-files` | How to run only some test files, for example `make test FILES="{files}"`. See below |
| `anthropic-key`, `model` | Turns on the two extras below |

**Big projects.** When the suite takes more than five seconds, only the changed tests run again. If they notice a broken line, that is the answer. If they do not, the whole suite decides, so the result is the same. A well-tested pull request then costs two full runs instead of nine. Jest, Vitest, Mocha, `node --test`, pytest, RSpec and Go need no setting. For another tool, set `test-files`.

For a version that can never change under you, replace `v0.4.0` with the full commit id of that release.

Use the `pull_request` event as shown, never `pull_request_target`: the job runs code from the pull request, so it must not have access to your secrets. On your machine, `provelane prove --base main` gives the same answer.

### With a Claude key

Everything above works without AI. With a key there are two extras:

```yaml
permissions: { contents: read, pull-requests: write, issues: read }
# ...
        with:
          anthropic-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

- **The missing test, written for you.** Claude suggests a test for each gap, up to three. Provelane runs it first, and you only see it if it passes with your change and fails without it. One link opens it on GitHub as a new file on your branch, ready to commit.
- **What the issue asked for.** If the pull request says `Fixes #12`, each requirement of that issue is listed with the test that covers it, or "none found". The quotes and the test names are looked up, because a model can invent both. Whether the test really checks the requirement is the model's opinion. The verdict does not depend on it.

These extras cost money on your Anthropic account, for one or two questions per push. The change, the files around it and the issue are sent to the Claude API. The default model needs an account that allows 30 days of data retention; choose another with `model`.

The key is only used for branches of the same repository, never for pull requests from forks, and the steps that run your code do not receive it. Still, whoever can push to the repository can reach its secrets, so give this key a spending limit.

Locally: `provelane prove --suggest`, and `--issue issue.md` for a requirement list from a file, with `ANTHROPIC_API_KEY` set.

### How much was proved

```sh
provelane history                                      # this repository, last 90 days
provelane history me/app me/api --days 180 --out proof.html
```

![The history page with sample data: 57 percent of merged pull requests were proved, by month and by repository](docs/history.png)

It reads the comments that the Action left, so there is nothing to store and older pull requests count too. A pull request that changed after its last proof does not count as proved. Set `GITHUB_TOKEN` for private repositories.

A proof shows that the tests exercise the change. It does not show that the change is right.

## Learn a project

```sh
provelane learn --test "npm test"
```

For a project with documents but no tests. It uses Claude Code on your account, so it costs money.

![The Project tab: two questions for a person, four promises with tests and one unconfirmed rule](docs/project.png)

The danger with tests written for existing code is that they describe today's bugs as correct. These rules are there to prevent that:

- **The writer never sees the code.** One agent studies the project and describes only how to call it. Another writes the tests from the promises in the documents, in a folder that does not contain the code, and cannot run anything.
- **Every test names its source.** The quote has to exist in the document, word for word, and is checked by the controller. Rules that no document mentions, such as "a search never shows the same title twice", are tested too, but marked as unconfirmed.
- **A failing test is not bent to pass.** If the test calls the code wrongly, the writer corrects the call without being told what the code returned. If the code does something else than promised, that becomes a question.
- **The test has to run.** Each new file is broken once to see that your command really runs it.

Questions come ten at a time, the ones with the most impact first. Answer in the dashboard, with `provelane answer 1 bug`, or on the pull request:

| Answer | What happens |
| --- | --- |
| `bug` | A task to fix the code is queued, with the test that found the problem |
| `correct` | The code is right. If a document said otherwise, a task to correct it is queued |
| `unknown` | The question is set aside |

Answers are saved in `.provelane/decisions.json` with a name and a date, and count as a source from then on. A question comes back only if that part of the code changes.

Security questions stay on your machine. They are left out of the branch and the pull request, and so are the tasks that come from them.

To take answers from pull request comments, set `"deliver": "github"` and add this workflow. Only people who can write to the repository are heard.

```yaml
name: answers
on: { issue_comment: { types: [created] } }
permissions: { contents: write, pull-requests: write, issues: write }
concurrency: provelane-answers
jobs:
  answers:
    if: github.event.issue.pull_request && contains(github.event.comment.body, '/provelane ')
    runs-on: ubuntu-latest
    steps:
      - uses: andreibaptista/provelane/answers@v0.4.0
```

## Give agents a queue

With [Claude Code](https://claude.com/claude-code) installed and signed in:

```sh
npm link                  # once, inside the provelane folder
cd ~/your-repository
provelane init
```

Set `test` in `.provelane/config.json` to the command that runs your tests, then write a task in `.provelane/tasks/01-something.md`:

```md
# Refuse a page number below 1

`openPage` returns an empty page when `number` is 0 or negative.
It should throw a RangeError instead.
```

```sh
provelane run
```

**Early version.** Everything here is covered by tests, but the agents in them are stand-ins. The Claude Code connection has not been through a real project yet, and answering questions in pull request comments has only been tested against an imitation of GitHub. Please open an issue if something is off.

The suggested tests and the issue check have only met an imitation of the Claude API so far.

Real agents cost real money: a task needs a readiness check, and each round is a builder session plus up to four reviews. Start with one small task.

### In a container

Agents run as you, with your files in reach. To keep them in, name an image:

```sh
docker build -t my-agents container      # Claude Code, git and Node; add what your tests need
```

```json
{ "container": "my-agents" }
```

Agents, setup and tests then run inside it. They see the folder of their task and a home folder of their own. The repository's history is there to read, not to change. Reviewers cannot write at all. The tests get no key and no network. Claude Code cannot use your sign-in from inside, so set `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`.

Use an object for more: `{ "image": "my-agents", "engine": "podman", "testNetwork": true, "env": ["NPM_TOKEN"], "args": ["--memory", "4g"] }`.

## What happens to a task

1. **It gets its own copy.** The task works in its own branch and git worktree. Your checkout is never touched.
2. **It has to be clear.** A read-only agent checks that the task is clear, testable and a single change that fits the code. If a builder would have to guess, the task stops here with a question for you.
3. **Its test has to fail first.** The builder writes a test, and the controller runs it and requires it to *fail*. Only then does the builder write the code, and any edit it makes to that test in the first round is thrown away.
4. **Four reviewers have to agree.** The controller runs the test suite. If it passes, four reviewers read the change at the same time, each with one question: behaviour, code, security, clarity. They have read-only tools and cannot see each other's answers.
5. **You get the commit that was reviewed.** That exact commit becomes a branch, or a pull request with the evidence in its description. Provelane never merges.

Anything less than four approvals goes back to the builder with the findings. After three rounds, a person is asked.

## What the dashboard shows

Each task opens with the answer: proven, not proven yet, or needs an answer from you. Below it is the evidence.

- **The way there.** One lane for each version. A lane ends at the check that stopped it, and the line back to the next version says why.
- **What the task promises.** The behaviour reviewer lists each promise with a quote from the task and the test that checks it. The controller looks up the quote and the test, and a promise whose test does not exist is shown as not tested. It also says whether the test was written before the code.
- **What was caught.** Every problem that stopped a version, with the change that fixed it.

The reviews, the sessions and the full record of the run are one click further down.

## Shared rules across repositories

Teams keep instructions for agents in a file such as `AGENTS.md`. With many repositories, every improvement means editing many copies. Provelane keeps one original and shows which copies are behind.

![The Rules tab: one repository is up to date, one is out of date, one has no shared rules and one was edited locally](docs/rules.png)

```sh
mkdir company-rules && cd company-rules
provelane rules init      # creates RULES.md and rules.json
provelane rules           # shows the state of each repository
provelane rules sync      # puts the update on a branch in each one that needs it
```

- `RULES.md` holds the shared text. `rules.json` lists the repositories as local folders, and can name another `file`, `base` branch or `deliver` mode.
- The shared text goes between two markers in `AGENTS.md`. Everything outside them belongs to that repository and is never changed.
- `sync` works in a temporary worktree, so your checkout and unsaved work are not touched. It never merges.
- A copy that someone edited by hand is reported, and only replaced with `--force`.
- The state is read from your local clone, so fetch first if others have merged changes.

To see this on the dashboard, set `"rules": "../company-rules"` in `.provelane/config.json`.

## Rules the controller enforces

These are code, not instructions in a prompt:

- A blocker closes the gate, even if the same reviewer also said "approve".
- A verdict that cannot be read is not a pass.
- The verdict belongs to one commit. If the files change during the review, it is void.
- A change to a protected path (`.github/`, `.claude/`, `CLAUDE.md` and others) is always sent back.
- Above 65 percent of its context window, a builder session is not resumed. The next round starts a new one, with the task, the diff and the findings.

## Commands

| Command | What it does |
| --- | --- |
| `provelane run` | Works through the queue and serves the dashboard |
| `provelane run --once` | The same without the dashboard. Exits 1 if a task needs you |
| `provelane ui` | Only the dashboard |
| `provelane learn` | Reads the documents and writes the first tests |
| `provelane answer <n> <answer>` | Answers a question from `learn` |
| `provelane prove` | Checks that the tests prove the current branch. Uses no AI, unless you add `--suggest` or `--issue` |
| `provelane setup` | Opens a pull request that adds the proof to a repository |
| `provelane history` | Shows how much of what was merged had been proved |
| `provelane status` | One line per task |
| `provelane rules` | Shows which repositories have the current shared rules |
| `provelane rules sync` | Puts the update on a branch in each one that needs it |
| `provelane retry <task>` | Gives a stuck task new rounds, after you edit it |

Stop it at any time with Ctrl-C. `provelane run` continues where it stopped.

## Configuration

`.provelane/config.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `base` | `main` | Branch every task starts from |
| `setup` | | Runs once in each new worktree, for example `npm ci` |
| `test` | `npm test` | Decides whether the code works |
| `deliver` | `branch` | `github` pushes and opens a pull request with the `gh` CLI, then follows its CI |
| `parallel` | `1` | Tasks in flight at once |
| `readiness` | `true` | Check that a task is clear before building it |
| `rules` | | Folder with your shared rules, to show them on the dashboard |
| `mutants` | `8` | Lines broken on purpose by `learn` and `prove` |
| `coverage`, `sensitive`, `only` | | As in the Action, for `provelane prove`. `only` is `test-files` there |
| `container` | | Image to run agents, setup and tests in |
| `maxRounds` | `3` | Rounds before a person is asked |
| `contextLimit` | `65` | Percent of context that ends a builder session |
| `models` | | `{ "build": "...", "review": "..." }`, to use a different model for each |
| `agent` | `claude` | Or any command that reads a prompt on stdin and prints the same JSON lines. See `demo/agent.mjs` |
| `protected` | see `src/config.mjs` | Paths agents may not change |

A task that has no sensible test, such as a wording change, can start with `test-first: no` between two `---` lines. `ready-check: no` skips the readiness check in the same way.

## Limits

- **Without `container`, there is no sandbox.** Agents run as you, and the test command runs code an agent just wrote.
- With it, an agent still has the network and the key it works with. A container is a good wall, not a perfect one, so use a separate machine for repositories you do not trust. Podman has not been tried yet.
- The reviewers are language models. Four approvals are evidence, not a guarantee, so read the pull request.
- From round two on, a builder may change tests. The reviewers see that, but nothing blocks it by rule.
- Tasks do not know about each other. Two tasks that edit the same lines will conflict when you merge.
- Stopping in the middle of a build discards that build. Commits and verdicts are kept.
- `prove` breaks lines with simple text changes. A line that nobody noticed is a hint, not always a missing test.
- `learn` is only as good as the documents. It reads the files in the repository, not issues or wikis.
- macOS and Linux only.

## How it is built

There are no dependencies. The controller appends events to `.provelane/state/events.jsonl`, and [`src/fold.mjs`](src/fold.mjs) turns them into state. The controller uses that file to resume, and the browser uses the same file to draw the dashboard.

Run the tests with `npm test`.

## License

MIT.
