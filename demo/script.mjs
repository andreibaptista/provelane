// What the scripted demo agent writes. The worktrees, commits and test runs around it are real.
const ok = summary => ({ approve: true, summary, findings: [] });
const no = (summary, where, problem) => ({ approve: false, summary, findings: [{ severity: 'blocker', where, problem }] });
const note = (summary, where, problem) => ({ approve: true, summary, findings: [{ severity: 'note', where, problem }] });
const test = (imports, from, body) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${imports} } from '../src/${from}.mjs';\n\n${body}\n`;

const promise = (says, quote, file, test) => ({ says, quote, file: `test/${file}.test.mjs`, test });
const FOLDER = promise('The file goes into the folder of the reading lists.', 'It returns the path of `<name>.txt` inside `dir`.', 'save', 'puts the file in the folder');
const PROGRESS = [promise('Progress is a percentage of the pages read.', 'It returns the percentage of pages read', 'progress', 'half a book is 50 percent'),
  promise('It is rounded to the nearest whole number.', 'rounded to the nearest whole number', 'progress', 'rounds to the nearest percent')];

export const demo = {
  '01-count-pages': {
    title: 'Count the pages of a reading list', brief: 'Add `pages(books)` in `src/pages.mjs`. Each book has `pages` and `copies`. An empty list has 0 pages.',
    test: ['test/pages.test.mjs', test('pages', 'pages', `test('adds pages times copies', () => assert.equal(pages([{ pages: 250, copies: 2 }, { pages: 99, copies: 1 }]), 599));\ntest('an empty list has no pages', () => assert.equal(pages([]), 0));`)],
    rounds: [{ promises: [promise('The total counts every copy of every book.', 'Each book has `pages` and `copies`.', 'pages', 'adds pages times copies'), promise('An empty list has 0 pages.', 'An empty list has 0 pages.', 'pages', 'an empty list has no pages')], context: 21, files: { 'src/pages.mjs': `export const pages = books => books.reduce((sum, { pages, copies }) => sum + pages * copies, 0);\n` } }],
  },
  '02-save-list': {
    title: 'Save a reading list to disk', brief: 'Add `listPath(dir, name)` in `src/save.mjs`. It returns the path of `<name>.txt` inside `dir`. The name comes from the reader.',
    test: ['test/save.test.mjs', test('listPath', 'save', `test('puts the file in the folder', () => assert.equal(listPath('/tmp/r', 'ana'), '/tmp/r/ana.txt'));`)],
    rounds: [
      { promises: [FOLDER], context: 71, files: { 'src/save.mjs': `import { join } from 'node:path';\n\nexport const listPath = (dir, name) => join(dir, name + '.txt');\n` },
        security: no('A reader can choose a file outside the folder.', 'src/save.mjs:3', 'A name such as "../../etc/cron" leaves the folder, because join() resolves the dots.') },
      { promises: [FOLDER, promise('A name from the reader cannot leave that folder.', 'The name comes from the reader.', 'save-name', 'refuses a name that leaves the folder')], context: 18, files: { 'src/save.mjs': `import { join } from 'node:path';\n\n// The name comes from the reader, so it may never carry a path.\nexport function listPath(dir, name) {\n  if (!/^[\\w-]+$/.test(name)) throw new RangeError('Invalid list name');\n  return join(dir, name + '.txt');\n}\n`,
        'test/save-name.test.mjs': test('listPath', 'save', `test('refuses a name that leaves the folder', () => assert.throws(() => listPath('/tmp/r', '../../etc/cron'), RangeError));`) },
        security: ok('Names are limited to letters, digits, dashes and underscores.') },
    ],
  },
  '03-progress': {
    title: 'Show reading progress', brief: 'Add `progress(read, total)` in `src/progress.mjs`. It returns the percentage of pages read, rounded to the nearest whole number.',
    test: ['test/progress.test.mjs', test('progress', 'progress', `test('half a book is 50 percent', () => assert.equal(progress(100, 200), 50));\ntest('rounds to the nearest percent', () => assert.equal(progress(2, 3), 67));`)],
    rounds: [
      { context: 24, files: { 'src/progress.mjs': `export const progress = (read, total) => Math.floor(read / total * 100);\n` } },
      { promises: PROGRESS, context: 33, files: { 'src/progress.mjs': `export const progress = (read, total) => Math.round(read / total * 100);\n` },
        code: no('A book without a page count shows NaN percent.', 'src/progress.mjs:1', 'progress(0, 0) returns NaN, and the reader would see it on the page.') },
      { promises: PROGRESS, context: 41, files: { 'src/progress.mjs': `export function progress(read, total) {\n  if (!(total > 0)) throw new RangeError('total must be above zero');\n  return Math.round(read / total * 100);\n}\n`,
        'test/no-pages.test.mjs': test('progress', 'progress', `test('refuses a book without a page count', () => assert.throws(() => progress(0, 0), RangeError));`) },
        code: ok('A book without a page count is refused, and a test checks it.'),
        clarity: note('Short and named after what it does.', 'src/progress.mjs:1', 'A comment could say that both values are page numbers.') },
    ],
  },
  '04-book-length': {
    title: 'Sort books by length', brief: 'Add `shelf(pages)` in `src/shelf.mjs`. Up to 150 pages goes on the "short" shelf, and longer books go on the "long" shelf.',
    test: ['test/shelf.test.mjs', test('shelf', 'shelf', `test('a short book', () => assert.equal(shelf(150), 'short'));\ntest('a long book', () => assert.equal(shelf(151), 'long'));`)],
    rounds: [{ promises: [promise('A book of up to 150 pages is short.', 'Up to 150 pages goes on the "short" shelf', 'shelf', 'a short book'), promise('A longer book is long.', 'longer books go on the "long" shelf', 'shelf', 'a long book')], context: 27, files: { 'src/shelf.mjs': `const SHORT_PAGES = 150;\n\nexport const shelf = pages => (pages <= SHORT_PAGES ? 'short' : 'long');\n` } }],
  },
  '05-renew-loan': {
    title: 'Decide if a loan can be renewed', brief: 'Add `canRenew(loan, now)` in `src/renew.mjs`. A loan can be renewed for 30 days.',
    ready: { approve: false, summary: 'The task does not say when the 30 days begin.', findings: [{ severity: 'blocker', where: 'A loan can be renewed for 30 days', problem: 'Do the 30 days start when the book is borrowed or at the last renewal? The same loan gets a different answer.' }] },
  },
};

const FINE = { ready: 'Clear, testable and one change.', behaviour: 'Every case in the task is covered.', code: 'Correct and small.', security: 'Nothing here can be abused.', clarity: 'Easy to follow.' };
export const verdict = (step, name) => ({ ...(step?.[name] || ok(FINE[name])), ...(name === 'behaviour' && { promises: step?.promises || [] }) });
