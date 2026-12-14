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

const googlePoint = { ...address.navigationPoint, source: 'google' };
assert.equal(nav.confirmed({ ...address, navigationPoint: googlePoint }), true);
assert.equal(
  nav.confirmed({
    ...address,
    navigationPoint: googlePoint,
    assignmentCity: 'Other',
  }),
  false,
);

const market = {
  assignmentAddress: 'Market St',
  assignmentCity: 'San Francisco',
  assignmentState: 'CA',
  navigationPoint: { crossStreet: '5th St' },
};
assert.equal(
  nav.intersectionQuery(market),
  'Market St & 5th St, San Francisco, CA, USA',
);
const marketMatch = {
  types: ['intersection'],
  address_components: [
    ['intersection', '5th Street & Market Street'],
    ['locality', 'San Francisco'],
    ['administrative_area_level_1', 'CA'],
  ].map(([type, name]) => ({
    types: [type],
    short_name: name,
    long_name: name,
  })),
};
assert.equal(nav.isIntersectionMatch(market, [marketMatch]), true);
assert.equal(
  nav.isIntersectionMatch({ ...market, assignmentCity: 'Oakland' }, [
    marketMatch,
  ]),
  false,
);
assert.equal(
  nav.isIntersectionMatch(
    { ...market, navigationPoint: { crossStreet: '6th St' } },
    [marketMatch],
  ),
  false,
);
assert.throws(() => nav.checkNavigation(market), /Confirm/);

const mission = {
  address: 'Mission St',
  addressCity: 'San Francisco',
  addressState: 'California',
  navigationPoint: { crossStreet: '16th St' },
  crossStreetLocationDetail: 'meet at',
};
assert.equal(nav.notificationLocation(mission, market), 'Mission St & 16th St, San Francisco, California · meet at');
assert.equal(nav.notificationLocation({}, market), 'Market St & 5th St, San Francisco, CA');
assert.equal(nav.notificationLocation({address: '10 Main St'}, market), '10 Main St');
