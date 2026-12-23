// Push notifications on this phone (LOOP-341). The server half is LOOP-342.
//
// Permission is only ever asked for from something the user tapped. iOS shows
// its prompt once: a blind one that gets denied can't be asked again.

import { api } from '@/app/lib/api';
import { isRunningInExpoGo } from 'expo';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export type PushPermission = 'granted' | 'denied' | 'undetermined';

const TOKEN_KEY = 'loop.pushToken';

/**
 * Loaded lazily because Android's Expo Go has had no push since SDK 53, and
 * touching the module there errors. Null there and on web.
 */
const Notifications: typeof import('expo-notifications') | null =
  Platform.OS === 'web' || (Platform.OS === 'android' && isRunningInExpoGo())
    ? null
    : // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('expo-notifications');

export const pushAvailable = Notifications !== null;

// Without this a notification that arrives while the app is open shows nothing.
Notifications?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export async function getPushPermission(): Promise<PushPermission> {
  if (!Notifications) return 'undetermined';
  const { granted, canAskAgain } = await Notifications.getPermissionsAsync();
  if (granted) return 'granted';
  return canAskAgain ? 'undetermined' : 'denied';
}

/** Asks the OS. Call only from a tap. */
export async function requestPushPermission(): Promise<PushPermission> {
  if (!Notifications) return 'undetermined';
  // Android needs a channel before it will show the permission prompt.
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Longhorn Loop',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }
  await Notifications.requestPermissionsAsync();
  return getPushPermission();
}

/**
 * Tell the server where to reach this phone. Safe to call on every launch and
 * sign-in (tokens rotate): it does nothing without permission and never prompts
 * or throws.
 */
export async function registerForPush(authToken: string): Promise<void> {
  // Simulators are skipped: they aren't a phone to deliver to.
  if (!Notifications || !Device.isDevice) return;
  try {
    if ((await getPushPermission()) !== 'granted') return;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    await api.post('/users/me/push-token', {
      token: authToken,
      body: { token, platform: Platform.OS },
    });
    await SecureStore.setItemAsync(TOKEN_KEY, token);
  } catch (err) {
    console.warn('[push] could not register:', err);
  }
}

/** On sign out, so the next person to hold this phone doesn't get these. */
export async function unregisterPush(authToken: string): Promise<void> {
  if (!Notifications) return;
  try {
    const token = await SecureStore.getItemAsync(TOKEN_KEY);
    if (!token) return;
    await api.delete('/users/me/push-token', { token: authToken, body: { token } });
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch (err) {
    console.warn('[push] could not unregister:', err);
  }
}

/**
 * Calls `onTap` with the payload of each push the user taps (LOOP-346),
 * including the one that launched the app. Returns the unsubscribe.
 */
export function onPushTap(onTap: (data: Record<string, unknown>) => void): () => void {
  if (!Notifications) return () => {};
  const api = Notifications;
  // The launching tap can reach both the stored response and the listener.
  let handled: string | null = null;
  const handle = (response: import('expo-notifications').NotificationResponse) => {
    const { identifier, content } = response.notification.request;
    if (identifier === handled) return;
    handled = identifier;
    // Cleared so the next launch doesn't replay it.
    api.clearLastNotificationResponse();
    onTap(content.data ?? {});
  };
  const sub = api.addNotificationResponseReceivedListener(handle);
  const launched = api.getLastNotificationResponse();
  if (launched) handle(launched);
  return () => sub.remove();
}
