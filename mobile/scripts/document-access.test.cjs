/* global __dirname */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function screen(name) {
  const source = fs.readFileSync(
    path.join(__dirname, '../app/work-orders', name),
    'utf8',
  );
  return ts.createSourceFile(
    name,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}

function javascript(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
}

const ast = screen('job-documents.tsx');
const component = ast.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'JobDocumentsScreen',
);
const declarations = component.body.statements
  .filter(ts.isVariableStatement)
  .flatMap((node) => [...node.declarationList.declarations]);
const callback = (name) =>
  declarations.find((node) => node.name.getText(ast) === name).getText(ast);
const focus = component.body.statements.find(
  (node) =>
    ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(ast) === 'useFocusEffect',
);

function harness(fetchAssignmentById) {
  let read;
  let preview = null;
  let focusCallback;
  let appListener;
  const opened = [];
  const AppState = {
    currentState: 'active',
    addEventListener(_event, listener) {
      appListener = listener;
      return {
        remove() {
          appListener = null;
        },
      };
    },
  };
  const create = new Function(
    'fetchAssignmentById',
    'setRead',
    'setPreviewDoc',
    'setViewerLoading',
    'useCallback',
    'useFocusEffect',
    'AppState',
    'Linking',
    javascript(`
      const scope = 'scope-A', token = 'token', assignmentId = 'assignment', shiftId = 'A';
      const active = { current: false }, requestId = { current: 0 };
      const ${callback('revalidate')};
      const ${callback('openDocument')};
      ${focus.getText(ast)}
      return { revalidate, openDocument };
    `),
  );
  const actions = create(
    fetchAssignmentById,
    (next) => {
      read = next;
    },
    (next) => {
      preview = next;
    },
    () => {},
    (fn) => fn,
    (fn) => {
      focusCallback = fn;
    },
    AppState,
    {
      openURL: async (url) => {
        opened.push(url);
      },
    },
  );
  return {
    ...actions,
    focus: () => focusCallback(),
    appState: (state) => appListener(state),
    get read() {
      return read;
    },
    get preview() {
      return preview;
    },
    opened,
  };
}

const document = {
  id: 'doc',
  url: 'https://files.example/plan.pdf',
  title: 'Plan',
  tag: 'Reference',
};
const assignment = (documents) => ({
  id: 'assignment',
  quickAccess: { documents },
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('focus and each open request fresh permission for the selected shift', async () => {
  const requests = [];
  const h = harness(async (params) => {
    requests.push(params);
    return assignment([document]);
  });
  const blur = h.focus();
  await flush();
  await h.openDocument(document, false);
  assert.equal(h.preview.url, document.url);
  await h.openDocument(document, true);
  assert.deepEqual(h.opened, [document.url]);
  assert.equal(requests.length, 3);
  for (const request of requests) assert.equal(request.shiftId, 'A');
  blur();
});

test('unchecking a previously loaded document blocks both preview and external open', async () => {
  let allowed = true;
  const h = harness(async () => assignment(allowed ? [document] : []));
  h.focus();
  await flush();
  await h.openDocument(document, false);
  allowed = false;
  await h.openDocument(document, true);
  assert.equal(h.preview, null);
  assert.deepEqual(h.read.assignment.quickAccess.documents, []);
  assert.deepEqual(h.opened, []);
  await h.openDocument(document, false);
  assert.equal(h.preview, null);
});

test('a failed revalidation clears previous data and preview; retry restores authorized data', async () => {
  let fail = false;
  const h = harness(async () => {
    if (fail) throw Error('offline');
    return assignment([document]);
  });
  h.focus();
  await flush();
  await h.openDocument(document, false);
  fail = true;
  await h.openDocument(document, true);
  assert.equal(h.read.status, 'error');
  assert.equal(h.read.assignment, null);
  assert.equal(h.preview, null);
  assert.deepEqual(h.opened, []);
  fail = false;
  await h.revalidate();
  assert.equal(h.read.status, 'ready');
});

test('returning from background revalidates and never restores a revoked preview', async () => {
  let allowed = true;
  const h = harness(async () => assignment(allowed ? [document] : []));
  h.focus();
  await flush();
  await h.openDocument(document, false);
  h.appState('background');
  assert.equal(h.preview, null);
  assert.equal(h.read.assignment, null);
  allowed = false;
  h.appState('active');
  await flush();
  assert.deepEqual(h.read.assignment.quickAccess.documents, []);
});

test('a response received after leaving the screen cannot open or restore a document', async () => {
  const pending = deferred();
  let next = Promise.resolve(assignment([document]));
  const h = harness(() => next);
  const blur = h.focus();
  await flush();
  next = pending.promise;
  const opening = h.openDocument(document, true);
  blur();
  pending.resolve(assignment([document]));
  await opening;
  assert.deepEqual(h.opened, []);
  assert.equal(h.read.assignment, null);
});

test('an older response cannot override a newer denial', async () => {
  const pending = deferred();
  let next = Promise.resolve(assignment([document]));
  const h = harness(() => next);
  h.focus();
  await flush();
  next = pending.promise;
  const opening = h.openDocument(document, false);
  next = Promise.resolve(assignment([]));
  await h.revalidate();
  pending.resolve(assignment([document]));
  await opening;
  assert.equal(h.preview, null);
  assert.deepEqual(h.read.assignment.quickAccess.documents, []);
});

test('manual shift selection survives rerender; a changed route still selects its shift', () => {
  const detail = screen('index.tsx');
  let effect;
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(detail) === 'useEffect' &&
      node.arguments[0]?.getText(detail).includes('setSelectedShiftId(shiftId)')
    )
      effect = node;
    ts.forEachChild(node, visit);
  }
  visit(detail);
  assert.ok(effect);
  const get = new Function(
    'shiftId',
    'selectedShiftId',
    'setSelectedShiftId',
    javascript(
      `return { run: ${effect.arguments[0].getText(detail)}, deps: ${effect.arguments[1].getText(detail)} };`,
    ),
  );
  let selected = 'A';
  let previous;
  const render = (route) => {
    const next = get(route, selected, (id) => {
      selected = id;
    });
    if (!previous || next.deps.some((dep, i) => !Object.is(dep, previous[i])))
      next.run();
    previous = next.deps;
  };
  render('A');
  selected = 'B';
  render('A');
  assert.equal(selected, 'B');
  render('C');
  assert.equal(selected, 'C');
});
