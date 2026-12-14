const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(name) {
  const source = fs.readFileSync(path.join(__dirname, '../src/lib', name + '.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  new Function('exports', code)(exports);
  return exports;
}

const { documentsForProject, isProjectDocument } = load('projectDocuments');
const library = ['https://files.example/work-orders/project-documents/plan.pdf', 'permit'];
const first = documentsForProject(['local'], [], library);
assert.deepEqual(first, ['local', ...library]);
first.pop();
assert.deepEqual(documentsForProject([], [], library), [library[0], 'permit']);
assert.deepEqual(documentsForProject(first, library, ['other']), ['local', 'other']);
assert.deepEqual(documentsForProject(first, library), ['local']);
assert.equal(isProjectDocument(library[0]), true);
assert.equal(isProjectDocument('https://files.example/work-orders/draft/plan.pdf'), false);

const { defaultAssignmentRole, assignmentRoleOptions } = load('workerRoleMatch');
const roles = [{ name: 'Flagger' }, { name: 'Lead' }];
assert.equal(defaultAssignmentRole(assignmentRoleOptions(roles)), 'Lead');
roles[1].status = 'inactive';
assert.equal(defaultAssignmentRole(assignmentRoleOptions(roles)), 'Flagger');
