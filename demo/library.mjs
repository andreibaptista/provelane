// The sample project of "provelane demo learn", and what the scripted agent says about it.
const readme = `# City library

Decides what a reader may borrow, and finds books by title.

- A loan lasts 21 days, and the last day still counts.
- A loan can be renewed twice.
- A reader can have 5 books at a time.
- A reserved book is kept for 3 days.

See [search](docs/search.md).
`;
const searchDoc = `# Search

Capital letters make no difference.
A search with fewer than 3 letters is refused with a RangeError.
`;
const loans = `const LOAN_DAYS = 21;
const RENEWALS = 2;
const BOOKS = 5;
const RESERVED_DAYS = 3;

export const isLate = day => day >= LOAN_DAYS;
export const canRenew = timesRenewed => timesRenewed < RENEWALS;
export const canBorrow = booksNow => booksNow < BOOKS;
export const isReserved = day => day <= RESERVED_DAYS;
`;
const search = `const SHORTEST = 3;

export function search(books, text) {
  if (text.length < SHORTEST) throw new RangeError('Type at least 3 letters');
  return books.filter(b => b.title.toLowerCase().includes(text.toLowerCase())).map(b => b.title);
}
`;

const items = [
  { says: 'A loan is not late on day 21, and is late on day 22.', doc: 'README.md', quote: 'A loan lasts 21 days, and the last day still counts.', code: 'src/loans.mjs:6' },
  { says: 'A loan can be renewed twice, but not a third time.', doc: 'README.md', quote: 'A loan can be renewed twice.', code: 'src/loans.mjs:7' },
  { says: 'A reader with 5 books cannot borrow another one.', doc: 'README.md', quote: 'A reader can have 5 books at a time.', code: 'src/loans.mjs:8' },
  { says: 'A reserved book is kept until day 3.', doc: 'README.md', quote: 'A reserved book is kept for 3 days.', code: 'src/loans.mjs:9' },
  { says: 'A search with 2 letters is refused.', doc: 'docs/search.md', quote: 'A search with fewer than 3 letters is refused with a RangeError.', code: 'src/search.mjs:4' },
  { says: 'Children can have 10 books.', doc: 'README.md', quote: 'Children can have 10 books at a time.', code: 'src/loans.mjs:8' },
];
const rules = [
  { says: 'A search never shows the same title twice.', code: 'src/search.mjs:5' },
  { says: 'A longer search never finds more books.', code: 'src/search.mjs:5' },
];
const source = i => (i.quote ? `// Source: ${i.doc}: "${i.quote}"` : '// Unconfirmed rule');
const test = (i, names, from, body) => `${source(i)}\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${names} } from '../src/${from}.mjs';\n\n${body}\n`;
const [late, renew, borrow, reserved, short] = items, [twice, longer] = rules;
const refusal = test(short, 'search', 'search', "const books = [{ title: 'Emma' }];\ntest('3 letters are enough', () => assert.deepEqual(search(books, 'emm'), ['Emma']));\ntest('2 letters are refused', () => assert.throws(() => search(books, 'em'), RangeError));");
const tests = {
  1: ['test/last-day.test.mjs', test(late, 'isLate', 'loans', "test('day 21 is still in time', () => assert.equal(isLate(21), false));\ntest('day 22 is late', () => assert.equal(isLate(22), true));")],
  2: ['test/renewals.test.mjs', test(renew, 'canRenew', 'loans', "test('a second time', () => assert.equal(canRenew(1), true));\ntest('not a third time', () => assert.equal(canRenew(2), false));")],
  3: ['test/book-limit.test.mjs', test(borrow, 'canBorrow', 'loans', "test('a fifth book', () => assert.equal(canBorrow(4), true));\ntest('not a sixth', () => assert.equal(canBorrow(5), false));")],
  4: ['test/reserved.test.mjs', test(reserved, 'isReserved', 'loans', "test('kept on day 3', () => assert.equal(isReserved(3), true));\ntest('free on day 4', () => assert.equal(isReserved(4), false));")],
  // The first try imports a function that does not exist. The judge sends it back.
  5: ['test/short-search.test.mjs', refusal.replace('{ search }', '{ find as search }')],
  6: ['test/same-title.test.mjs', test(twice, 'search', 'search', "test('two copies are shown once', () => {\n  const found = search([{ title: 'Emma' }, { title: 'Emma' }, { title: 'Persuasion' }], 'emma');\n  assert.equal(new Set(found).size, found.length);\n});")],
  7: ['test/longer-search.test.mjs', test(longer, 'search', 'search', "const books = ['Emma', 'Emmeline', 'Persuasion', 'The Tenant'].map(title => ({ title }));\ntest('one more letter never finds more', () => {\n  for (const word of ['Emmeline', 'Persuasion', 'The Tenant']) {\n    for (let n = 4; n <= word.length; n++) assert.ok(search(books, word.slice(0, n)).length <= search(books, word.slice(0, n - 1)).length);\n  }\n});")],
};

export const library = {
  files: { 'README.md': readme, 'docs/search.md': searchDoc, 'src/loans.mjs': loans, 'src/search.mjs': search },
  agent(role, item, round) {
    if (role === 'study') return { answer: { summary: 'City library decides what a reader may borrow and for how long, and finds books by their title.', testCommand: 'node --test', promises: items, rules,
      interface: "src/loans.mjs: isLate(day), canRenew(timesRenewed), canBorrow(booksNow), isReserved(day), all give true or false, days count from 1. src/search.mjs: search(books, text) with books [{ title }], gives a list of titles, throws to refuse." } };
    if (role === 'cover') {
      const list = round === 1 ? Object.entries(tests) : [[5, [tests[5][0], refusal]]];
      return { files: Object.fromEntries(list.map(([, t]) => t)), answer: { tests: list.map(([n, [file]]) => ({ item: Number(n), file })) } };
    }
    const none = { does: '', code: '', impact: 'low', security: false, hint: '' };
    if (item === 5) return { answer: { ...none, cause: 'test', hint: 'The module has no export named find. The function is called search.' } };
    if (item === 6) return { answer: { ...none, cause: 'code', does: 'Two copies of the same book appear as two results.', code: 'src/search.mjs:5-5', impact: 'medium' } };
    return { answer: { ...none, cause: 'code', does: 'A book brought back on day 21 already counts as late.', code: 'src/loans.mjs:6-6', impact: 'high' } };
  },
};
