import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { getApiBaseUrl } from './api-config';

const PUSH_TOKEN_KEY = 'drworkops.push.token';
const PUSH_DEVICE_ID_KEY = 'drworkops.push.device-id';

const memoryStorage = new Map<string, string>();

export type PushUnregisterResult =
  | { removed: true }
  | { removed: false; reason: 'web' | 'no-token' | 'no-api-url' };

function hasNotificationPermission(value: unknown) {
  const record = value as { granted?: unknown; status?: unknown };
  return record.granted === true || record.status === 'granted';
}

function buildUrl(path: string) {
  const base = getApiBaseUrl();
  if (!base) return null;
  return `${base}${path}`;
}

async function readStored(key: string): Promise<string | null> {
  try {
    const value = await AsyncStorage.getItem(key);
    if (value !== null) memoryStorage.set(key, value);
    return value ?? memoryStorage.get(key) ?? null;
  } catch (error) {
    console.warn('[Push] storage read failed', key, error);
    return memoryStorage.get(key) ?? null;
  }
}

async function writeStored(key: string, value: string): Promise<void> {
  memoryStorage.set(key, value);
  try {
    await AsyncStorage.setItem(key, value);
  } catch (error) {
    console.warn('[Push] storage write failed', key, error);
  }
}

async function clearStored(key: string): Promise<void> {
  memoryStorage.delete(key);
  try {
    await AsyncStorage.removeItem(key);
  } catch (error) {
    console.warn('[Push] storage clear failed', key, error);
  }
}

/**
 * Stable id of this device install. It survives app restarts and lets the
 * backend replace the previous push token of this device (token rotation) and
 * remove every token of this device on sign-out.
 */
export async function getPushDeviceId(): Promise<string> {
  const existing = (await readStored(PUSH_DEVICE_ID_KEY))?.trim();
  if (existing) return existing;

  const generated = `dev-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  await writeStored(PUSH_DEVICE_ID_KEY, generated);
  return generated;
}

async function sendTokenToBackend(
  authToken: string,
  expoPushToken: string,
  deviceId: string,
) {
  const url = buildUrl('/workers/me/fcm-token');
  if (!url) return;
  await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      token: expoPushToken,
      platform: Platform.OS,
      deviceId,
    }),
  });
}

export async function registerDeviceForPush(authToken: string) {
  if (Platform.OS === 'web') return;

  const permission = await Notifications.getPermissionsAsync();
  const finalPermission = hasNotificationPermission(permission)
    ? permission
    : await Notifications.requestPermissionsAsync();
  if (!hasNotificationPermission(finalPermission)) return;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('shift_notifications', {
      name: 'Shift Notifications',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#CC0000',
    });
  }

  const pushTokenData = await Notifications.getExpoPushTokenAsync();
  if (!pushTokenData?.data) return;

  const token = pushTokenData.data;
  const deviceId = await getPushDeviceId();
  // Keep the token locally: reading it again from the OS can fail at sign-out
  // time, and without it the token would stay registered on the server.
  await writeStored(PUSH_TOKEN_KEY, token);
  await sendTokenToBackend(authToken, token, deviceId);
}

/**
 * Removes the push token of this device from the server. It uses the token
 * stored at registration time so the sign-out never depends on the OS still
 * handing out a push token.
 */
export async function unregisterDeviceForPush(
  authToken: string,
): Promise<PushUnregisterResult> {
  if (Platform.OS === 'web') return { removed: false, reason: 'web' };

  const deviceId = (await readStored(PUSH_DEVICE_ID_KEY))?.trim() ?? '';
  let token = (await readStored(PUSH_TOKEN_KEY))?.trim() ?? '';

  if (!token) {
    const pushTokenData = await Notifications.getExpoPushTokenAsync().catch(
      () => null,
    );
    token = pushTokenData?.data ?? '';
  }
  if (!token) return { removed: false, reason: 'no-token' };

  const url = buildUrl('/workers/me/fcm-token');
  if (!url) return { removed: false, reason: 'no-api-url' };

  const response = await fetch(url, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token, deviceId: deviceId || undefined }),
  });

  if (!response.ok) {
    throw new Error(
      `Push token could not be unregistered (HTTP ${response.status}).`,
    );
  }

  await clearStored(PUSH_TOKEN_KEY);
  return { removed: true };
}

export function setupPushTokenRefresh(authToken: string) {
  const sub = Notifications.addPushTokenListener((pushTokenData) => {
    if (!pushTokenData?.data) return;
    void (async () => {
      try {
        const token = pushTokenData.data as string;
        const deviceId = await getPushDeviceId();
        await writeStored(PUSH_TOKEN_KEY, token);
        await sendTokenToBackend(authToken, token, deviceId);
      } catch (err) {
        console.warn('[Push] token refresh failed', err);
      }
    })();
  });
  return () => sub.remove();
}
