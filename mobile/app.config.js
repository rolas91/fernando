module.exports = ({ config }) => {
  let result = config;
  if (process.env.EAS_PROJECT_ID) {
    result = {
      ...result,
      extra: {
        ...result.extra,
        eas: { ...result.extra?.eas, projectId: process.env.EAS_PROJECT_ID },
      },
    };
  }
  if (process.env.GOOGLE_SERVICES_JSON) {
    result = {
      ...result,
      android: {
        ...result.android,
        googleServicesFile: process.env.GOOGLE_SERVICES_JSON,
      },
    };
  }
  const variant = process.env.APP_VARIANT;
  const api = process.env.EXPO_PUBLIC_API_URL;
  const profile = process.env.EAS_BUILD_PROFILE;
  const profiles = require('./eas.json').build;
  const expected = profiles[profile]?.env?.APP_VARIANT;
  if (
    (expected && expected !== variant) ||
    (variant && !['dev', 'production'].includes(variant))
  ) {
    throw new Error('Invalid WorkOps build variant');
  }
  const expectedApi =
    variant === 'dev'
      ? 'https://dev.drworkops.com/api'
      : 'https://drworkops.com/api';
  if (variant && api !== expectedApi) {
    throw new Error('WorkOps API does not match the build variant');
  }
  if (variant !== 'dev') {
    return { ...result, updates: { enabled: false } };
  }

  const icon = './assets/images/icon-dev.png';
  const identifier = 'com.drtrafficcontrol.mobile.dev';
  return {
    ...result,
    name: 'DR WorkOps DEV',
    scheme: 'drworkops-dev',
    icon,
    extra: { ...result.extra, apiUrl: api, variant: 'dev' },
    ios: { ...result.ios, bundleIdentifier: identifier },
    android: {
      ...result.android,
      package: identifier,
      googleServicesFile: './google-services.json',
      adaptiveIcon: { foregroundImage: icon, backgroundColor: '#FF7900' },
    },
    plugins: result.plugins.filter(
      (plugin) =>
        ![
          './plugins/with-play-update.cjs',
          './plugins/with-android-release-signing.cjs',
        ].includes(plugin),
    ),
    runtimeVersion: 'dev-1',
    updates: {
      enabled: true,
      url: 'https://u.expo.dev/' + result.extra.eas.projectId,
    },
  };
};
