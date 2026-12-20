const { spawnSync } = require('node:child_process');
const { preview } = require('../eas.json').build;

// EAS Update does not load the build profile. Pin the same variables for Metro.
const result = spawnSync(
  process.execPath,
  [
    process.env.npm_execpath,
    'exec',
    '--',
    'eas-cli@27.5.0',
    'update',
    '--channel',
    preview.channel,
    '--platform',
    'all',
    '--message',
    process.argv.slice(2).join(' ') || 'WorkOps DEV',
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, ...preview.env, EXPO_NO_DOTENV: '1' },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
