const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../app/work-orders/form.tsx'), 'utf8');
const ast = ts.createSourceFile('form.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ['materialUsageSummary', 'missingMaterialId', 'initializeResourceUsage'];
const functions = ast.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name?.text));
const code = ts.transpileModule(functions.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
const context = vm.createContext({});
vm.runInContext(code, context);

test('only identified quantities count and missing selections block submission', () => {
  const type = 'Daily Crew Rental';
  const blank = { type, actualQuantity: 15 };
  const cones = { type, materialId: '1010', actualQuantity: 15 };
  const materials = [blank, cones];
  const summary = context.materialUsageSummary(materials, type);
  assert.equal(summary.count, 1);
  assert.equal(summary.totalUsed, 15);
  assert.equal(context.missingMaterialId({ materials }), blank);
  blank.actualQuantity = 0;
  assert.equal(context.missingMaterialId({ materials }), undefined);
  blank.materialId = '1011';
  blank.actualQuantity = 15;
  assert.equal(context.materialUsageSummary(materials, type).totalUsed, 30);
  assert.equal(context.missingMaterialId({ materials }), undefined);
});

test('reopening submitted materials preserves removals while new forms get planned defaults', () => {
  const plans = { materials: [{ type: 'Rental', materialIds: ['1010'], items: [{ id: '1010', estimatedQuantity: 10 }] }] };
  assert.equal(context.initializeResourceUsage({ materials: [] }, plans, true).materials.length, 0);
  assert.equal(context.initializeResourceUsage({ materials: [] }, plans).materials[0].actualQuantity, 10);
});
