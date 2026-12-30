import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { narrow } from '../src/subset.mjs';
import { temp } from './helpers.mjs';

const PATH = 'PATH="$PWD/node_modules/.bin:$PATH" ';
const short = (command, files = ['test/a.test.js'], script) => {
  const dir = temp();
  if (script) writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: script }));
  return narrow(command, dir)?.(files)?.replace(PATH, '') ?? null;
};

test('common test commands can run some files alone', () => {
  assert.equal(short('npm test', undefined, { test: 'node --test test/*.test.mjs' }), 'node --test test/a.test.js');
  assert.equal(short('npm test', undefined, { test: 'NODE_ENV=test jest --config conf.js --ci' }), 'NODE_ENV=test jest --config conf.js --ci test/a.test.js');
  assert.equal(short('npx vitest'), 'npx vitest run test/a.test.js');
  assert.equal(short('uv run pytest -q tests', ['tests/test_a.py']), 'uv run pytest -q tests/test_a.py');
  assert.equal(short('.venv/bin/python -m pytest', ['tests/test_a.py']), '.venv/bin/python -m pytest tests/test_a.py');
  assert.equal(short('go test -race ./...', ['pkg/a_test.go', 'pkg/b_test.go']), 'go test -race ./pkg');
});

test('a command that is not understood is left alone', () => {
  assert.equal(short('npm test', undefined, { test: 'tsc && jest' }), null);
  assert.equal(short('npm test', undefined, { pretest: 'build', test: 'jest' }), null);
  assert.equal(short('make test'), null);
  assert.equal(short('npm test', undefined, { test: 'exit 0' }), null);
});

test('a file name cannot add to the command', () => {
  assert.equal(short('jest', ['test/a;id.test.js']), null);
  assert.equal(short('jest', ['--config=x.test.js']), null);
  assert.equal(narrow('make test', '/', 'make only F="{files}"')(['test/$(id).py']), null);
});
