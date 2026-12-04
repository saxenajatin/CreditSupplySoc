import * as Device from 'expo-device';
import * as LocalAuthentication from 'expo-local-authentication';
import { create } from 'zustand';
import { ApiError, NetworkError, api, clearTokens, configureApi, refreshSession, signIn } from './api';
import { cacheGet, cacheSet, clearCache, unsentCount } from './db';
import { MAX_PIN_ATTEMPTS } from './config';
import { KEYS, checkPin, deviceId, hasPin, savePin, secureDel, secureGet, secureSet } from './secure';
import { clearAuthRequired } from './sync';

export interface Me {
  user: { id: string; username: string; fullName: string; fullNameGu: string | null; preferredLanguage: 'en' | 'gu'; mustChangePassword: boolean };
  permissions: string[];
  branches: { id: string; code: string; name: string; nameGu: string | null }[];
}

/**
 * starting      → reading the keystore
 * signedOut     → login screen
 * changePassword→ the server requires a new password first
 * pinSetup      → choose a PIN (and biometrics) after the first sign-in on this phone
 * locked        → PIN / fingerprint to unlock the stored session (works offline)
 * ready         → the app
 */
export type SessionStatus = 'starting' | 'signedOut' | 'changePassword' | 'pinSetup' | 'locked' | 'ready';

interface SessionState {
  status: SessionStatus;
  me: Me | null;
  /** The profile shown comes from the device cache (no server answer yet). */
  offline: boolean;
  biometricEnabled: boolean;
}

export const useSession = create<SessionState>(() => ({ status: 'starting', me: null, offline: false, biometricEnabled: false }));

configureApi({
  onSessionLost: () => {
    // Keep the PIN and queue: the agent signs in again and syncing continues.
    useSession.setState({ status: 'signedOut', me: null });
  },
});

export class SessionError extends Error {
  constructor(public readonly code: string, public readonly params?: Record<string, unknown>) {
    super(code);
  }
}

async function loadProfile(): Promise<{ me: Me; offline: boolean }> {
  try {
    const me = await api.get<Me>('/auth/me');
    await cacheSet('me', me);
    return { me, offline: false };
  } catch (e) {
    const cached = await cacheGet<Me>('me');
    if (e instanceof NetworkError && cached) return { me: cached.data, offline: true };
    throw e;
  }
}

/** App start: a stored session is unlocked with the PIN; otherwise the agent signs in. */
export async function bootSession() {
  const [token, pin, bio] = await Promise.all([secureGet(KEYS.refreshToken), hasPin(), secureGet(KEYS.biometric)]);
  useSession.setState({ biometricEnabled: bio === '1', status: token && pin ? 'locked' : 'signedOut' });
}

/** After the PIN or fingerprint: restore the server session (or continue offline with the cached profile). */
async function unlockSession() {
  let offline = false;
  try {
    if (!(await refreshSession())) {
      useSession.setState({ status: 'signedOut', me: null });
      return;
    }
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e;
    offline = true;
  }
  const cached = await cacheGet<Me>('me');
  if (offline) {
    if (!cached) throw new SessionError('OFFLINE_FIRST_SIGN_IN');
    useSession.setState({ status: 'ready', me: cached.data, offline: true });
    return;
  }
  const p = await loadProfile();
  useSession.setState({ status: 'ready', me: p.me, offline: p.offline });
}

export async function unlockWithPin(pin: string) {
  const r = await checkPin(pin);
  if (!r.ok) {
    if (r.attempts >= MAX_PIN_ATTEMPTS) {
      await forgetDevice();
      throw new SessionError('PIN_LOCKED');
    }
    throw new SessionError('PIN_WRONG', { remaining: MAX_PIN_ATTEMPTS - r.attempts });
  }
  await unlockSession();
}

export async function biometricAvailable(): Promise<boolean> {
  return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
}

export async function unlockWithBiometric(prompt: string, cancel: string): Promise<boolean> {
  const r = await LocalAuthentication.authenticateAsync({ promptMessage: prompt, cancelLabel: cancel, disableDeviceFallback: true });
  if (!r.success) return false;
  await unlockSession();
  return true;
}

/** Sign in with username and password. A phone with another agent's unsent collections cannot be used by someone else. */
export async function login(username: string, password: string) {
  const previous = await secureGet(KEYS.username);
  if (previous && previous.toLowerCase() !== username.trim().toLowerCase() && (await unsentCount()) > 0) {
    throw new SessionError('DEVICE_HAS_UNSENT', { username: previous });
  }
  const res = await signIn({ username: username.trim(), password, deviceId: await deviceId(), deviceName: Device.modelName ?? 'Android' });
  if (previous && previous.toLowerCase() !== username.trim().toLowerCase()) {
    // Another agent's phone: start clean (their PIN and cached data are not ours).
    await clearCache();
    await secureDel(KEYS.pin);
    await secureDel(KEYS.biometric);
  }
  await secureSet(KEYS.username, username.trim());
  clearAuthRequired();
  if (res.mustChangePassword) {
    useSession.setState({ status: 'changePassword', me: null });
    return;
  }
  await afterSignIn();
}

async function afterSignIn() {
  const p = await loadProfile();
  if (!p.me.permissions.includes('agents.collect')) {
    await clearTokens();
    throw new SessionError('NOT_AN_AGENT');
  }
  useSession.setState({ me: p.me, offline: p.offline, status: (await hasPin()) ? 'ready' : 'pinSetup' });
}

export async function changePassword(currentPassword: string, newPassword: string) {
  await api.post('/auth/change-password', { currentPassword, newPassword });
  // The server ends other sessions on a password change; sign in again with the new password.
  const username = await secureGet(KEYS.username);
  if (!username) throw new SessionError('NOT_SIGNED_IN');
  await login(username, newPassword);
}

export async function setupPin(pin: string, biometric: boolean) {
  await savePin(pin);
  await secureSet(KEYS.biometric, biometric ? '1' : '0');
  useSession.setState({ status: 'ready', biometricEnabled: biometric });
}

export async function setBiometric(enabled: boolean) {
  await secureSet(KEYS.biometric, enabled ? '1' : '0');
  useSession.setState({ biometricEnabled: enabled });
}

export function lock() {
  if (useSession.getState().status === 'ready') useSession.setState({ status: 'locked' });
}

/** Sign out. Refused while the server has not acknowledged every collection (nothing may be lost). */
export async function logout() {
  const unsent = await unsentCount();
  if (unsent > 0) throw new SessionError('UNSENT_COLLECTIONS', { count: unsent });
  try {
    await api.post('/auth/logout');
  } catch (e) {
    if (!(e instanceof NetworkError) && !(e instanceof ApiError)) throw e;
  }
  await forgetDevice();
}

/** Remove the stored session, PIN and cached data from this phone (the unsent queue is never deleted here). */
async function forgetDevice() {
  await clearTokens();
  await secureDel(KEYS.pin);
  await secureDel(KEYS.pinAttempts);
  await secureDel(KEYS.biometric);
  await clearCache();
  useSession.setState({ status: 'signedOut', me: null, offline: false, biometricEnabled: false });
}

/** Refresh the profile from the server (pull to refresh); keeps the cached copy when offline. */
export async function reloadProfile() {
  const p = await loadProfile();
  useSession.setState({ me: p.me, offline: p.offline });
}
