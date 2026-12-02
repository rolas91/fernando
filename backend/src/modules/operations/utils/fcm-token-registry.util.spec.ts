import {
  MAX_FCM_TOKENS_PER_WORKER,
  normalizeFcmDevices,
  normalizeFcmTokens,
  readFcmTokenState,
  registerFcmToken,
  removeFcmDevice,
  removeFcmToken,
} from './fcm-token-registry.util';

describe('fcm token registry', () => {
  it('normalizes the stored values', () => {
    expect(normalizeFcmTokens([' a ', '', 'a', 'b'])).toEqual(['a', 'b']);
    expect(normalizeFcmTokens('nope')).toEqual([]);
    expect(normalizeFcmDevices({ dev1: ['t1'], dev2: [] })).toEqual({
      dev1: ['t1'],
    });
    expect(normalizeFcmDevices(null)).toEqual({});
  });

  it('reads the state of a worker', () => {
    expect(
      readFcmTokenState({
        fcmTokens: ['t1'],
        fcmDevices: { dev1: ['t1'] },
      }),
    ).toEqual({ tokens: ['t1'], devices: { dev1: ['t1'] } });
  });

  it('replaces the previous token of the same device on rotation', () => {
    const first = registerFcmToken(
      { tokens: [], devices: {} },
      'token-a',
      'device-1',
    );
    expect(first).toEqual({
      tokens: ['token-a'],
      devices: { 'device-1': ['token-a'] },
    });

    const rotated = registerFcmToken(first, 'token-b', 'device-1');
    expect(rotated.tokens).toEqual(['token-b']);
    expect(rotated.devices).toEqual({ 'device-1': ['token-b'] });
  });

  it('keeps the tokens of other devices', () => {
    let state = registerFcmToken(
      { tokens: [], devices: {} },
      'token-a',
      'device-1',
    );
    state = registerFcmToken(state, 'token-b', 'device-2');

    expect(state.tokens).toEqual(['token-a', 'token-b']);
    expect(state.devices).toEqual({
      'device-1': ['token-a'],
      'device-2': ['token-b'],
    });
  });

  it('moves a token to the device that registers it last', () => {
    let state = registerFcmToken(
      { tokens: [], devices: {} },
      'token-a',
      'device-1',
    );
    state = registerFcmToken(state, 'token-a', 'device-2');

    expect(state.tokens).toEqual(['token-a']);
    expect(state.devices).toEqual({ 'device-2': ['token-a'] });
  });

  it('keeps legacy tokens that no device reports', () => {
    const state = registerFcmToken(
      { tokens: ['legacy-token'], devices: {} },
      'token-a',
      'device-1',
    );

    expect(state.tokens).toEqual(['token-a', 'legacy-token']);
  });

  it('registers a token without a device id (older app versions)', () => {
    const state = registerFcmToken({ tokens: [], devices: {} }, 'token-a');

    expect(state.tokens).toEqual(['token-a']);
    expect(state.devices).toEqual({});
  });

  it('keeps the tokens of the other devices when a device signs out', () => {
    const state = registerFcmToken(
      { tokens: ['token-a'], devices: { 'device-1': ['token-a'] } },
      'token-b',
      'device-2',
    );

    expect(state.tokens).toEqual(['token-a', 'token-b']);
  });

  it('caps the number of tokens per worker', () => {
    const legacy = Array.from(
      { length: MAX_FCM_TOKENS_PER_WORKER + 5 },
      (_, index) => `legacy-${index}`,
    );
    const state = registerFcmToken(
      { tokens: legacy, devices: {} },
      'token-a',
      'device-1',
    );

    expect(state.tokens).toHaveLength(MAX_FCM_TOKENS_PER_WORKER);
    expect(state.tokens).toContain('token-a');
  });

  it('removes a single token and its device mapping', () => {
    const state = removeFcmToken(
      { tokens: ['token-a', 'token-b'], devices: { 'device-1': ['token-a'] } },
      'token-a',
    );

    expect(state.tokens).toEqual(['token-b']);
    expect(state.devices).toEqual({});
  });

  it('removes every token of a device on sign-out', () => {
    const state = removeFcmDevice(
      {
        tokens: ['token-a', 'token-b'],
        devices: { 'device-1': ['token-a'], 'device-2': ['token-b'] },
      },
      'device-1',
      'token-a',
    );

    expect(state.tokens).toEqual(['token-b']);
    expect(state.devices).toEqual({ 'device-2': ['token-b'] });
    expect(state.removedTokens).toEqual(['token-a']);
  });

  it('removes the reported token even without a device map', () => {
    const state = removeFcmDevice(
      { tokens: ['token-a'], devices: {} },
      undefined,
      'token-a',
    );

    expect(state.tokens).toEqual([]);
    expect(state.removedTokens).toEqual(['token-a']);
  });
});
