const test = require('node:test');
const assert = require('node:assert/strict');
const configure = require('../app.config.js');
const { expo } = require('../app.json');
const { build, cli } = require('../eas.json');

function resolve(profile, overrides = {}) {
  const previous = process.env;
  try {
    process.env = {
      EAS_BUILD_PROFILE: profile,
      ...build[profile].env,
      ...overrides,
    };
    return configure({ config: structuredClone(expo) });
  } finally {
    process.env = previous;
  }
}

test('production retains signing plugins, version, IDs and manual distribution', () => {
  const prod = resolve('production');
  assert.deepEqual(prod, { ...expo, updates: { enabled: false } });
  assert.equal(cli.appVersionSource, 'remote');
  assert.equal(build.production.autoIncrement, true);
  assert.equal(build.production.channel, undefined);
  assert.equal(
    build.production.env.EXPO_PUBLIC_API_URL,
    'https://drworkops.com/api',
  );
});

test('DEV uses separate identifiers, native runtime, APK and TestFlight', () => {
  const dev = resolve('preview');
  assert.equal(dev.android.package, 'com.drtrafficcontrol.mobile.dev');
  assert.equal(dev.ios.bundleIdentifier, dev.android.package);
  assert.equal(dev.extra.apiUrl, 'https://dev.drworkops.com/api');
  assert.notEqual(dev.scheme, expo.scheme);
  assert.ok(dev.updates.enabled);
  assert.match(dev.runtimeVersion, /^dev-/);
  assert.equal(build.preview.channel, 'dev');
  assert.equal(build.preview.android.buildType, 'apk');
  assert.equal(build.preview.ios.distribution, 'store');
  assert.ok(
    !dev.plugins.includes('./plugins/with-android-release-signing.cjs'),
  );
  assert.ok(!dev.plugins.includes('./plugins/with-play-update.cjs'));
  const ids = require('../google-services.json').client.map(
    (c) => c.client_info.android_client_info.package_name,
  );
  for (const id of [dev.android.package, expo.android.package])
    assert.ok(ids.includes(id));
});

test('rejects mismatched build profiles and API addresses', () => {
  for (const [a, b] of [
    ['production', 'preview'],
    ['preview', 'production'],
  ]) {
    assert.throws(() => resolve(a, build[b].env), /variant/);
    assert.throws(
      () =>
        resolve(a, { EXPO_PUBLIC_API_URL: build[b].env.EXPO_PUBLIC_API_URL }),
      /API/,
    );
  }
});

const submitIos = require('./submit-ios.cjs');
for (const profile of ['preview', 'production']) {
  test(`iOS submission targets only ${profile}`, () => {
    const bundle = resolve(profile).ios.bundleIdentifier;
    const calls = [];
    submitIos(profile, (args, env) => {
      calls.push(args);
      assert.equal(env.APP_VARIANT, build[profile].env.APP_VARIANT);
      return JSON.stringify([
        { id: 'selected', buildProfile: profile, appIdentifier: bundle },
      ]);
    });
    assert.equal(calls[0][calls[0].indexOf('--app-identifier') + 1], bundle);
    assert.equal(calls[0][calls[0].indexOf('--build-profile') + 1], profile);
    assert.deepEqual(calls[1], [
      'submit',
      '--platform',
      'ios',
      '--profile',
      profile,
      '--id',
      'selected',
    ]);
    for (const results of [
      [],
      [{ id: 'wrong', buildProfile: profile, appIdentifier: 'other' }],
      [{ id: 'wrong', buildProfile: 'other', appIdentifier: bundle }],
    ]) {
      assert.throws(
        () => submitIos(profile, () => JSON.stringify(results)),
        /No matching/,
      );
    }
  });
}
