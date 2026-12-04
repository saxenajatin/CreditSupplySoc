import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

/**
 * Secrets live in the platform keystore (Android Keystore / iOS Keychain) through expo-secure-store, never in
 * SQLite or plain files. "This device only": they are not restored onto another phone from a backup.
 */
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export const KEYS = {
  refreshToken: 'cssl.refreshToken',
  dbKey: 'cssl.dbKey',
  pin: 'cssl.pin',
  pinAttempts: 'cssl.pinAttempts',
  biometric: 'cssl.biometric',
  username: 'cssl.username',
  deviceId: 'cssl.deviceId',
  language: 'cssl.language',
  receiptPaper: 'cssl.receiptPaper',
} as const;

export const secureGet = (key: string) => SecureStore.getItemAsync(key, OPTS);
export const secureSet = (key: string, value: string) => SecureStore.setItemAsync(key, value, OPTS);
export const secureDel = (key: string) => SecureStore.deleteItemAsync(key, OPTS);

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Random hex string from the platform's secure random generator. */
export async function randomHex(byteCount: number): Promise<string> {
  return hex(await Crypto.getRandomBytesAsync(byteCount));
}

/** The SQLCipher key for the offline database, created once per installation. */
export async function databaseKey(): Promise<string> {
  const existing = await secureGet(KEYS.dbKey);
  if (existing) return existing;
  const key = await randomHex(32);
  await secureSet(KEYS.dbKey, key);
  return key;
}

/** A stable random id for this installation (sent with collections as deviceId; not a hardware identifier). */
export async function deviceId(): Promise<string> {
  const existing = await secureGet(KEYS.deviceId);
  if (existing) return existing;
  const id = Crypto.randomUUID();
  await secureSet(KEYS.deviceId, id);
  return id;
}

/**
 * PIN storage: a salted, iterated SHA-256 hash. The PIN only unlocks this device's stored session (the server
 * session itself needs the refresh token, which also sits in the keystore). Too many wrong PINs wipe the session.
 */
// The keystore and the attempt limit are the real protection; the rounds only slow an offline guess of a copied hash.
const PIN_ROUNDS = 1_000;

async function hashPin(pin: string, salt: string): Promise<string> {
  let h = `${salt}:${pin}`;
  for (let i = 0; i < PIN_ROUNDS; i++) {
    h = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}${h}`);
  }
  return h;
}

export async function savePin(pin: string): Promise<void> {
  const salt = await randomHex(16);
  await secureSet(KEYS.pin, `${salt}$${await hashPin(pin, salt)}`);
  await secureDel(KEYS.pinAttempts);
}

export async function hasPin(): Promise<boolean> {
  return !!(await secureGet(KEYS.pin));
}

/** Constant-time string comparison (both are hex digests of equal length). */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Checks the PIN and counts failures. Returns the attempts used so far when wrong. */
export async function checkPin(pin: string): Promise<{ ok: true } | { ok: false; attempts: number }> {
  const stored = await secureGet(KEYS.pin);
  if (!stored) return { ok: false, attempts: Number.MAX_SAFE_INTEGER };
  const [salt, digest] = stored.split('$');
  if (same(await hashPin(pin, salt), digest)) {
    await secureDel(KEYS.pinAttempts);
    return { ok: true };
  }
  const attempts = Number((await secureGet(KEYS.pinAttempts)) ?? '0') + 1;
  await secureSet(KEYS.pinAttempts, String(attempts));
  return { ok: false, attempts };
}
