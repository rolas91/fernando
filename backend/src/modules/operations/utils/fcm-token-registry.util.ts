/**
 * Bookkeeping for the push tokens of a worker.
 *
 * `tokens` is the flat list the notification sender uses. `devices` indexes
 * which tokens belong to which device install (keyed by the device id sent by
 * the mobile app) so a sign-out can drop every token that the device
 * registered, and so a rotated token does not linger forever.
 */

export const MAX_FCM_TOKENS_PER_WORKER = 10;

export type FcmDeviceIndex = Record<string, string[]>;

export type FcmTokenState = {
  tokens: string[];
  devices: FcmDeviceIndex;
};

export function normalizeFcmTokens(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tokens = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return Array.from(new Set(tokens));
}

export function normalizeFcmDevices(value: unknown): FcmDeviceIndex {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const devices: FcmDeviceIndex = {};
  for (const [rawId, rawTokens] of Object.entries(
    value as Record<string, unknown>,
  )) {
    const deviceId = rawId.trim();
    if (!deviceId) continue;
    const tokens = normalizeFcmTokens(rawTokens);
    if (tokens.length > 0) devices[deviceId] = tokens;
  }
  return devices;
}

export function readFcmTokenState(worker: {
  fcmTokens?: string[] | null;
  fcmDevices?: Record<string, string[]> | null;
}): FcmTokenState {
  return {
    tokens: normalizeFcmTokens(worker.fcmTokens),
    devices: normalizeFcmDevices(worker.fcmDevices),
  };
}

function dedupe(tokens: string[]): string[] {
  return Array.from(new Set(tokens));
}

/**
 * Registers a token. When a device id is provided the device reports its live
 * token, so the previous tokens of that same device are dropped (rotation)
 * and the token stops belonging to any other device.
 */
export function registerFcmToken(
  state: FcmTokenState,
  token: string,
  deviceId?: string,
): FcmTokenState {
  const normalizedToken = token.trim();
  if (!normalizedToken) return state;

  const devices: FcmDeviceIndex = { ...state.devices };
  let staleTokens: string[] = [];

  if (deviceId) {
    // The device reports its live token: the ones it used before are stale
    // and must not keep receiving notifications.
    staleTokens = devices[deviceId] ?? [];
    devices[deviceId] = [normalizedToken];
    for (const [otherId, list] of Object.entries(devices)) {
      if (otherId === deviceId) continue;
      const next = list.filter((item) => item !== normalizedToken);
      if (next.length > 0) devices[otherId] = next;
      else delete devices[otherId];
    }
  }

  const deviceTokens = Object.values(devices).flat();
  const legacyTokens = dedupe([normalizedToken, ...state.tokens]).filter(
    (item) => !deviceTokens.includes(item) && !staleTokens.includes(item),
  );
  const tokens = dedupe([...deviceTokens, ...legacyTokens]).slice(
    0,
    MAX_FCM_TOKENS_PER_WORKER,
  );

  return { tokens, devices };
}

/** Removes a single token and every device mapping that pointed to it. */
export function removeFcmToken(
  state: FcmTokenState,
  token: string,
): FcmTokenState {
  const normalizedToken = token.trim();
  if (!normalizedToken) return state;

  const devices: FcmDeviceIndex = {};
  for (const [deviceId, list] of Object.entries(state.devices)) {
    const next = list.filter((item) => item !== normalizedToken);
    if (next.length > 0) devices[deviceId] = next;
  }

  return {
    tokens: state.tokens.filter((item) => item !== normalizedToken),
    devices,
  };
}

/**
 * Removes every token registered by a device install plus the token that was
 * reported, so a sign-out always clears the device even when the device map
 * is out of date.
 */
export function removeFcmDevice(
  state: FcmTokenState,
  deviceId: string | undefined,
  token: string,
): FcmTokenState & { removedTokens: string[] } {
  const normalizedDeviceId = deviceId?.trim() ?? '';
  const deviceTokens = normalizedDeviceId
    ? (state.devices[normalizedDeviceId] ?? [])
    : [];
  const removedTokens = dedupe([
    ...deviceTokens,
    ...(token.trim() ? [token.trim()] : []),
  ]);

  let next = state;
  if (normalizedDeviceId) {
    const devices: FcmDeviceIndex = { ...state.devices };
    delete devices[normalizedDeviceId];
    next = { tokens: state.tokens, devices };
  }

  for (const removed of removedTokens) {
    next = removeFcmToken(next, removed);
  }

  return { ...next, removedTokens };
}
