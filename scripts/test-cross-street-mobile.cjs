// Exercise the existing mobile navigation handler without installing an app or launching navigation.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require('../frontend/node_modules/typescript');
const source = fs.readFileSync(
  path.join(__dirname, '../mobile/app/work-orders/index.tsx'),
  'utf8',
);
const start = source.indexOf('const openNavigationApp =');
const end = source.indexOf('const chooseNavigationApp =', start);
assert.ok(start >= 0 && end > start);
const code = ts.transpileModule(source.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;
const handler = new Function(
  'Platform',
  'Linking',
  'selectedShift',
  'assignment',
  'Alert',
  code + ';return openNavigationApp;',
);
(async () => {
  for (const OS of ['ios', 'android'])
    for (const app of ['google', 'waze']) {
      for (const [latitude, longitude] of [
        [37.9462, -122.0651],
        [37.33522, -121.89003],
        [37.78, -122.42],
      ]) {
        const urls = [];
        const open = handler(
          { OS },
          {
            openURL: async (url) => {
              urls.push(decodeURIComponent(url));
              if (urls.length === 1) throw Error('Simulated app unavailable');
            },
          },
          { latitude, longitude, address: 'Wrong street' },
          { location: 'Other street' },
          { alert: assert.fail },
        );
        await open(app);
        assert.equal(urls.length, 2);
        for (const url of urls)
          assert.ok(
            url.includes(latitude.toFixed(6) + ',' + longitude.toFixed(6)) &&
              !url.includes('street'),
          );
        assert.ok(
          urls[0].startsWith(
            app === 'waze'
              ? 'https://waze.com/ul?ll='
              : OS === 'ios'
                ? 'comgooglemaps://?daddr='
                : 'google.navigation:q=',
          ),
        );
      }
      let address;
      await handler(
        { OS },
        {
          openURL: async (url) => {
            address = decodeURIComponent(url);
          },
        },
        { address: 'Main Street' },
        { location: 'Elsewhere' },
        { alert: assert.fail },
      )(app);
      assert.ok(address.includes('Main Street'));
    }
  console.log(
    'Passed iOS and Android URL simulations for Google Maps, Waze, fallbacks and legacy street addresses.',
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
