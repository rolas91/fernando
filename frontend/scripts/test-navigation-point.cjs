const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const code = ts.transpileModule(
  fs.readFileSync(
    path.join(__dirname, '../src/lib/navigationPoint.ts'),
    'utf8',
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  },
).outputText;
const nav = {};
new Function('exports', code)(nav);
const address = {
  assignmentAddress: ' Putnam Blvd ',
  assignmentCity: 'Pleasant Hill',
  assignmentState: 'CA',
  assignmentZipCode: '94523',
  navigationPoint: { crossStreet: 'Contra Costa Blvd' },
};
assert.equal(
  nav.intersectionQuery(address),
  'Putnam Blvd & Contra Costa Blvd, Pleasant Hill, CA 94523, USA',
);
assert.equal(
  nav.intersectionQuery({
    ...address,
    assignmentAddress: '120 Putnam Blvd, Pleasant Hill, CA 94523, USA',
  }),
  nav.intersectionQuery(address),
);
assert.throws(() => nav.checkNavigation(address), /Confirm/);
assert.doesNotThrow(() => nav.checkNavigation({}));
const result = {
  types: ['intersection'],
  address_components: [
    ['intersection', 'Putnam Blvd & Contra Costa Blvd'],
    ['locality', 'Pleasant Hill'],
    ['administrative_area_level_1', 'CA'],
    ['postal_code', '94523'],
  ].map(([type, name]) => ({
    types: [type],
    short_name: name,
    long_name: name,
  })),
};
assert.equal(nav.isIntersectionMatch(address, [result]), true);
for (const candidates of [
  [],
  [result, result],
  [{ ...result, types: ['route'] }],
  [{ ...result, partial_match: true }],
])
  assert.equal(nav.isIntersectionMatch(address, candidates), false);
assert.equal(
  nav.isIntersectionMatch({ ...address, assignmentState: 'NY' }, [result]),
  false,
);
address.navigationPoint = {
  ...address.navigationPoint,
  source: 'manual',
  addressKey: nav.navigationKey(address),
  latitude: 37.9462,
  longitude: -122.0651,
};
assert.equal(nav.confirmed(address), true);
assert.equal(
  nav.confirmed({ ...address, assignmentAddress: 'Other St' }),
  false,
);
assert.equal(
  nav.confirmed({
    ...address,
    navigationPoint: { ...address.navigationPoint, crossStreet: 'Other St' },
  }),
  false,
);
assert.equal(
  nav.confirmed(
    nav.shiftNavigationAddress({
      address: 'Putnam Blvd',
      addressCity: 'Pleasant Hill',
      addressState: 'CA',
      addressZipCode: '94523',
      navigationPoint: address.navigationPoint,
    }),
  ),
  true,
);
