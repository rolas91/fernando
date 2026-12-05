const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(
  path.join(__dirname, '../lib/assignment-query.ts'),
  'utf8',
);
const context = vm.createContext({ exports: {}, URL });
vm.runInContext(
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText,
  context,
);
const { buildAssignmentQuery, assignmentQueryString } = context.exports;

test('scopes the assignments request to the selected shift', () => {
  const query = Object.assign(
    {},
    buildAssignmentQuery({ status: 'all', shiftId: 'shift-1' }),
  );
  assert.deepEqual(query, { status: 'all', shiftId: 'shift-1' });
});

test('leaves out a blank shift so clients keep every visible shift', () => {
  for (const shiftId of [undefined, '', '   ']) {
    const query = Object.assign(
      {},
      buildAssignmentQuery({ status: 'all', shiftId }),
    );
    assert.deepEqual(query, { status: 'all' });
  }
});

test('keeps the status and trims the search', () => {
  const query = Object.assign(
    {},
    buildAssignmentQuery({ status: 'all', search: '  bridge  ' }),
  );
  assert.deepEqual(query, { status: 'all', search: 'bridge' });
});

test('encodes the query string', () => {
  assert.equal(
    assignmentQueryString({ search: 'a b&c', shiftId: 'shift 1' }),
    'search=a%20b%26c&shiftId=shift%201',
  );
  assert.equal(assignmentQueryString({}), '');
});
