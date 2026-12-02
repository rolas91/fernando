const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const pushSource = fs.readFileSync(
  path.join(__dirname, '../lib/push-notifications-service.ts'),
  'utf8',
);
const authSource = fs.readFileSync(
  path.join(__dirname, '../contexts/auth-context.tsx'),
  'utf8',
);

function parse(source, fileName) {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function findFunction(ast, name) {
  return ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
}

function callsNamed(node, name) {
  const found = [];
  const visit = (current) => {
    if (
      ts.isCallExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text === name
    ) {
      found.push(current);
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

test('the sign-out uses the stored token instead of asking the OS again', () => {
  const ast = parse(pushSource, 'push-notifications-service.ts');
  const fn = findFunction(ast, 'unregisterDeviceForPush');
  assert.ok(fn, 'unregisterDeviceForPush must exist');

  const body = fn.getText(ast);
  assert.ok(
    body.includes('PUSH_TOKEN_KEY'),
    'the sign-out must fall back to the token stored at registration time',
  );
  assert.ok(
    body.includes('deviceId'),
    'the sign-out must send the device id so every token of the device is removed',
  );
  assert.ok(
    body.includes("method: 'DELETE'"),
    'the sign-out must call the unregister endpoint',
  );
  assert.ok(
    body.includes('if (!response.ok)'),
    'a failed unregister must be reported instead of ignored',
  );
});

test('the token is kept in local storage when it is registered', () => {
  const ast = parse(pushSource, 'push-notifications-service.ts');
  const fn = findFunction(ast, 'registerDeviceForPush');
  assert.ok(fn, 'registerDeviceForPush must exist');

  const body = fn.getText(ast);
  assert.ok(
    body.includes('writeStored(PUSH_TOKEN_KEY'),
    'the token must be stored',
  );
  assert.ok(body.includes('getPushDeviceId'), 'the device id must be sent');
});

test('an expired session also unregisters the push token', () => {
  const ast = parse(authSource, 'auth-context.tsx');
  const listeners = callsNamed(ast, 'subscribeToSessionExpired');
  assert.equal(listeners.length, 1);

  const callback = listeners[0].arguments[0];
  assert.ok(callback, 'subscribeToSessionExpired needs a callback');
  assert.ok(
    callsNamed(callback, 'unregisterDeviceForPush').length > 0,
    'the expired session must unregister the push token',
  );
});

test('the sign-out reports a failed unregister instead of swallowing it', () => {
  const ast = parse(authSource, 'auth-context.tsx');
  const fn = findFunction(ast, 'AuthProvider');
  assert.ok(fn, 'AuthProvider must exist');

  const logout = fn.body.statements
    .filter((node) => ts.isVariableStatement(node))
    .flatMap((node) => node.declarationList.declarations)
    .find((node) => node.name?.getText(ast) === 'logout');
  assert.ok(logout, 'logout must exist');

  const body = logout.initializer.getText(ast);
  assert.ok(
    body.includes('unregisterDeviceForPush'),
    'logout must unregister the push token',
  );
  assert.ok(
    body.includes('console.warn'),
    'a failed unregister must stay visible in the logs',
  );
});
