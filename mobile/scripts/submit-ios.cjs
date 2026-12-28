const { spawnSync } = require('node:child_process');
const { build, submit } = require('../eas.json');

function runEas(args, env, capture = false) {
  const result = spawnSync(
    process.execPath,
    [process.env.npm_execpath, 'exec', '--', 'eas-cli@27.5.0', ...args],
    {
      env,
      encoding: 'utf8',
      stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`EAS ${args[0]} failed`);
  return result.stdout;
}

function submitIos(profile, run = runEas) {
  if (!['preview', 'production'].includes(profile))
    throw new Error('Invalid iOS profile');
  const bundle = submit[profile].ios.bundleIdentifier;
  const env = {
    ...process.env,
    ...build[profile].env,
    EAS_BUILD_PROFILE: profile,
    EXPO_NO_DOTENV: '1',
  };
  const output = run(
    [
      'build:list',
      '--platform',
      'ios',
      '--build-profile',
      profile,
      '--app-identifier',
      bundle,
      '--distribution',
      'store',
      '--status',
      'finished',
      '--limit',
      '1',
      '--json',
      '--non-interactive',
    ],
    env,
    true,
  );
  const [item] = JSON.parse(output);
  if (
    !item?.id ||
    item.buildProfile !== profile ||
    item.appIdentifier !== bundle
  )
    throw new Error(
      `No matching iOS build. Run npm run build:ios:${profile === 'preview' ? 'dev' : 'prod'} first.`,
    );
  console.log(
    `${bundle} — ${item.appVersion} (${item.appBuildVersion}) — ${item.id}`,
  );
  run(
    ['submit', '--platform', 'ios', '--profile', profile, '--id', item.id],
    env,
  );
}

if (require.main === module) submitIos(process.argv[2]);
module.exports = submitIos;
