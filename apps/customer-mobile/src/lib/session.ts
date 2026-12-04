import * as Device from 'expo-device';
import * as LocalAuthentication from 'expo-local-authentication';
import { create } from 'zustand';
import { ApiError, NetworkError, api, clearTokens, configureApi, refreshSession, requestOtp, verifyOtp } from './api';
import { MAX_PIN_ATTEMPTS } from './config';
import { KEYS, checkPin, deviceId, hasPin, savePin, secureDel, secureGet, secureSet } from './secure';

export interface Me {
  user: { id: string; fullName: string; fullNameGu: string | null; mobile: string | null; userType: string; preferredLanguage: 'en' | 'gu'; memberId: string | null };
}

/**
 * starting   → reading the keystore
 * onboarding → first start on this phone: language and what the app offers
 * signedOut  → mobile number and one-time code
 * pinSetup   → choose a PIN (and fingerprint) after the first sign-in on this phone
 * locked     → PIN / fingerprint to unlock the stored session
 * ready      → the app
 */
export type SessionStatus = 'starting' | 'onboarding' | 'signedOut' | 'pinSetup' | 'locked' | 'ready';

interface SessionState {
  status: SessionStatus;
  me: Me | null;
  biometricEnabled: boolean;
}

export const useSession = create<SessionState>(() => ({ status: 'starting', me: null, biometricEnabled: false }));

configureApi({
  // The server ended the session (expired after the society's limit, or signed out elsewhere): sign in again.
  onSessionLost: () => useSession.setState({ status: 'signedOut', me: null }),
});

export class SessionError extends Error {
  constructor(public readonly code: string, public readonly params?: Record<string, unknown>) {
    super(code);
  }
}

/** App start: first run shows onboarding; a stored session is unlocked with the PIN; otherwise sign in. */
export async function bootSession() {
  const [token, pin, bio, onboarded] = await Promise.all([secureGet(KEYS.refreshToken), hasPin(), secureGet(KEYS.biometric), secureGet(KEYS.onboarded)]);
  useSession.setState({ biometricEnabled: bio === '1', status: onboarded !== '1' ? 'onboarding' : token && pin ? 'locked' : 'signedOut' });
}

export async function finishOnboarding() {
  await secureSet(KEYS.onboarded, '1');
  await bootSession();
}

async function loadMe(): Promise<Me> {
  const me = await api.get<Me>('/auth/me');
  if (me.user.userType !== 'CUSTOMER' || !me.user.memberId) {
    await clearTokens();
    throw new SessionError('NOT_A_MEMBER');
  }
  return me;
}

/** After the PIN or fingerprint: restore the server session. The member's data is never kept on the phone. */
async function unlockSession() {
  if (!(await refreshSession())) {
    useSession.setState({ status: 'signedOut', me: null });
    return;
  }
  useSession.setState({ status: 'ready', me: await loadMe() });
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

export const sendCode = (mobile: string) => requestOtp(mobile);

/** Sign in with the one-time code. Another member's number on this phone starts clean (their PIN is not ours). */
export async function signInWithCode(mobile: string, code: string) {
  await verifyOtp({ mobile, code, deviceId: await deviceId(), deviceName: Device.modelName ?? 'Android' });
  const previous = await secureGet(KEYS.mobile);
  if (previous && previous !== mobile) {
    await secureDel(KEYS.pin);
    await secureDel(KEYS.biometric);
    useSession.setState({ biometricEnabled: false });
  }
  await secureSet(KEYS.mobile, mobile);
  const me = await loadMe();
  useSession.setState({ me, status: (await hasPin()) ? 'ready' : 'pinSetup' });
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

export async function logout() {
  try {
    await api.post('/auth/logout');
  } catch (e) {
    if (!(e instanceof NetworkError) && !(e instanceof ApiError)) throw e;
  }
  await forgetDevice();
}

/** Remove the stored session and PIN from this phone. */
async function forgetDevice() {
  await clearTokens();
  await secureDel(KEYS.pin);
  await secureDel(KEYS.pinAttempts);
  await secureDel(KEYS.biometric);
  useSession.setState({ status: 'signedOut', me: null, biometricEnabled: false });
}
