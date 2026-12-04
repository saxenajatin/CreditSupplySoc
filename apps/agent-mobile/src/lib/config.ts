import Constants from 'expo-constants';

/** API base URL baked in at build time (app.config.ts → extra.apiUrl). */
export const API_URL: string = String((Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ?? 'http://10.0.2.2:3100/api/v1').replace(/\/$/, '');

/** Acknowledged collections are kept on the device for this long, then pruned (the server keeps the history). */
export const SYNCED_RETENTION_MS = 7 * 86_400_000;
/** Wrong PIN attempts before the agent must sign in with the password again. */
export const MAX_PIN_ATTEMPTS = 5;
/** Lock the app after this long in the background. */
export const LOCK_AFTER_MS = 2 * 60_000;

/**
 * Development builds only: sign-in fields prefilled from EXPO_PUBLIC_DEV_USERNAME / EXPO_PUBLIC_DEV_PASSWORD
 * (put them in .env.development.local, which is git-ignored). Release bundles never read them (__DEV__ is false).
 */
export const DEV_LOGIN = __DEV__
  ? { username: process.env.EXPO_PUBLIC_DEV_USERNAME ?? '', password: process.env.EXPO_PUBLIC_DEV_PASSWORD ?? '' }
  : { username: '', password: '' };
