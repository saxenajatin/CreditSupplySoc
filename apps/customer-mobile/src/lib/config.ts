import Constants from 'expo-constants';

/** API base URL baked in at build time (app.config.ts → extra.apiUrl). */
export const API_URL: string = String((Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ?? 'http://10.0.2.2:3100/api/v1').replace(/\/$/, '');

/** Wrong PIN attempts before the member must sign in with a new OTP. */
export const MAX_PIN_ATTEMPTS = 5;
/** Lock the app after this long in the background. */
export const LOCK_AFTER_MS = 2 * 60_000;
/** Wait before another OTP may be requested (the server also limits requests per mobile). */
export const OTP_RESEND_SECONDS = 60;
/** Maturities shown on the home screen: deposits maturing within this many days. */
export const MATURITY_WINDOW_DAYS = 90;

/**
 * Development builds only: the mobile number prefilled from EXPO_PUBLIC_DEV_MOBILE (put it in .env.development.local,
 * which is git-ignored). Release bundles never read it (__DEV__ is false).
 */
export const DEV_MOBILE = __DEV__ ? process.env.EXPO_PUBLIC_DEV_MOBILE ?? '' : '';
