import { File } from 'expo-file-system';
import { API_URL } from './config';
import { KEYS, secureDel, secureGet, secureSet } from './secure';

/** An HTTP error answer from the API (the body follows the API's error contract). */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly params?: Record<string, unknown>,
    public readonly details?: { field: string; code: string }[],
    public readonly traceId?: string,
  ) {
    super(code);
  }
}

/** No answer at all: offline, DNS failure, timeout. */
export class NetworkError extends Error {
  constructor() {
    super('NETWORK');
  }
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const TIMEOUT_MS = 20_000;
let accessToken: string | null = null;
let onSessionLost: () => void = () => undefined;
let refreshing: Promise<boolean> | null = null;

export function configureApi(opts: { onSessionLost: () => void }) {
  onSessionLost = opts.onSessionLost;
}
export function setAccessToken(t: string | null) {
  accessToken = t;
}
export const hasAccessToken = () => !!accessToken;

/** Store a token pair: the access token stays in memory, the refresh token goes to the keystore. */
export async function storeTokens(t: Tokens) {
  accessToken = t.accessToken;
  await secureSet(KEYS.refreshToken, t.refreshToken);
}

export async function clearTokens() {
  accessToken = null;
  await secureDel(KEYS.refreshToken);
}

async function rawFetch(path: string, init: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? TIMEOUT_MS);
  try {
    return await fetch(`${API_URL}${path}`, { ...init, signal: ctrl.signal });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Exchange the stored refresh token for a new pair (rotation). Concurrent callers share one refresh.
 * Returns false when the session is gone (revoked, expired); throws NetworkError when offline.
 */
export function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      const refreshToken = await secureGet(KEYS.refreshToken);
      if (!refreshToken) return false;
      const res = await rawFetch('/auth/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ refreshToken }),
      });
      // Busy (429, many phones share one carrier IP), timed out (408) or failing (5xx): temporary, keep the tokens.
      // Only an answer that the session is gone (401) signs out.
      if (res.status >= 500 || res.status === 429 || res.status === 408) throw new NetworkError();
      if (!res.ok) {
        await clearTokens();
        return false;
      }
      await storeTokens((await res.json()) as Tokens);
      return true;
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toError(status: number, body: unknown): ApiError {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return new ApiError(
    status,
    typeof b.code === 'string' ? b.code : status >= 500 ? 'INTERNAL' : 'UNEXPECTED_RESPONSE',
    b.params as Record<string, unknown> | undefined,
    b.details as { field: string; code: string }[] | undefined,
    typeof b.traceId === 'string' ? b.traceId : undefined,
  );
}

interface RequestOpts {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
  query?: Record<string, string | number | null | undefined>;
  /** Multipart upload (photo); sent as is, without a JSON content type. */
  formData?: FormData;
  timeoutMs?: number;
}

function withQuery(path: string, query?: RequestOpts['query']) {
  if (!query) return path;
  const qs = Object.entries(query)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return qs ? `${path}?${qs}` : path;
}

/** Authenticated JSON request with one transparent refresh on 401. */
export async function request<T>(path: string, opts: RequestOpts = {}): Promise<T> {
  const send = () => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    if (opts.body !== undefined && !opts.formData) headers['Content-Type'] = 'application/json';
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    return rawFetch(withQuery(path, opts.query), {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.formData ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      timeoutMs: opts.timeoutMs,
    });
  };
  let res = await send();
  if (res.status === 401 && !path.startsWith('/auth/otp')) {
    if (await refreshSession()) res = await send();
    else onSessionLost();
  }
  const body = await parse(res);
  if (!res.ok) throw toError(res.status, body);
  return body as T;
}

export const api = {
  get: <T>(path: string, query?: RequestOpts['query']) => request<T>(path, { query }),
  post: <T>(path: string, body: unknown = {}, idempotencyKey?: string) => request<T>(path, { method: 'POST', body, idempotencyKey }),
  put: <T>(path: string, body: unknown = {}) => request<T>(path, { method: 'PUT', body }),
  /** Multipart upload of one file (field "file"). */
  upload: <T>(path: string, file: { uri: string; name: string; type: string }) => {
    const form = new FormData();
    // Expo replaces the global fetch with expo/fetch, which cannot send React Native's { uri, name, type }
    // descriptor: it throws "Unsupported FormDataPart implementation" before any request is made, which rawFetch
    // reports as "no internet". expo/fetch sends a part that has bytes(), using its name and type for the headers.
    const device = new File(file.uri);
    const part = { name: file.name, type: file.type, bytes: () => device.bytes() };
    form.append('file', part as unknown as Blob);
    return request<T>(path, { method: 'POST', formData: form, timeoutMs: 60_000 });
  },
};

/** Ask the society to send a one-time code to the mobile number (same answer whether or not it belongs to a member). */
export async function requestOtp(mobile: string): Promise<{ sent: boolean; expiresInSeconds: number }> {
  const res = await rawFetch('/auth/otp/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ mobile, purpose: 'CUSTOMER_LOGIN' }),
  });
  const body = await parse(res);
  if (!res.ok) throw toError(res.status, body);
  return body as { sent: boolean; expiresInSeconds: number };
}

/** Sign in with the code: the refresh token comes back in the body and is kept in the keystore. */
export async function verifyOtp(input: { mobile: string; code: string; deviceId: string; deviceName: string }) {
  const res = await rawFetch('/auth/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ...input, purpose: 'CUSTOMER_LOGIN' }),
  });
  const body = await parse(res);
  if (!res.ok) throw toError(res.status, body);
  await storeTokens(body as Tokens);
}

/** Download a file (PDF) with the session; returns its bytes. */
export async function downloadBytes(path: string, query?: RequestOpts['query']): Promise<Uint8Array> {
  const send = () =>
    rawFetch(withQuery(path, query), { method: 'GET', headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}, timeoutMs: 60_000 });
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) throw toError(res.status, await parse(res));
  return new Uint8Array(await res.arrayBuffer());
}

/** Headers for an authenticated image (the member's photo). */
export const authHeaders = (): Record<string, string> => (accessToken ? { Authorization: `Bearer ${accessToken}` } : {});
