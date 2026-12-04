import type { ApiErrorBody } from '@cssl/shared-types';
import i18n from './i18n';

/** Error returned by the API with a translatable code (rules §11). */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly params?: Record<string, unknown>,
    public readonly details?: ApiErrorBody['details'],
    public readonly traceId?: string,
  ) {
    super(code);
  }
}

type TokenListener = (token: string | null) => void;
let accessToken: string | null = null;
let onTokenChange: TokenListener = () => undefined;
let onSessionLost: () => void = () => undefined;

export function configureApi(opts: { onTokenChange: TokenListener; onSessionLost: () => void }) {
  onTokenChange = opts.onTokenChange;
  onSessionLost = opts.onSessionLost;
}

export function setAccessToken(token: string | null) {
  accessToken = token;
  onTokenChange(token);
}

let refreshing: Promise<boolean> | null = null;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pause before retrying a refresh that failed for a temporary reason; null = the session is really gone. */
export function refreshRetryDelay(status: number, retryAfter: string | null, attempt: number): number | null {
  if (status !== 0 && status !== 429 && status < 500) return null; // 401 / 403: signed out, expired or revoked
  const asked = Number(retryAfter);
  if (status === 429 && Number.isFinite(asked) && asked > 0) return Math.min(asked, 30) * 1000;
  return 1000 * 2 ** attempt;
}

/**
 * Single-flight refresh using the httpOnly cookie. Concurrent 401s wait for the same refresh. Only an answer that the
 * session is gone signs the user out: a busy server (429, which staff on one office IP can reach together), a server
 * error or a dropped connection is retried a few times first.
 */
export function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      for (let attempt = 0; ; attempt++) {
        let status = 0;
        let retryAfter: string | null = null;
        try {
          const r = await fetch('/api/v1/auth/refresh', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cssl-admin' },
            body: '{}',
          });
          if (r.ok) {
            const body = await r.json();
            setAccessToken(body.accessToken);
            return true;
          }
          status = r.status;
          retryAfter = r.headers.get('Retry-After');
        } catch {
          /* network error: status 0 */
        }
        const delay = refreshRetryDelay(status, retryAfter, attempt);
        if (delay === null || attempt >= 3) return false;
        await wait(delay);
      }
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Idempotency key for money-moving calls. Reuse the same key when retrying the same action. */
  idempotencyKey?: string;
  formData?: FormData;
  raw?: boolean;
}

function buildUrl(path: string, query?: RequestOptions['query']) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return `/api/v1${path}${s ? `?${s}` : ''}`;
}

export async function request<T = unknown>(method: string, path: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'cssl-admin', 'Accept-Language': i18n.language };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  if (!opts.formData && opts.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      credentials: 'same-origin',
      body: opts.formData ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
  } catch {
    throw new ApiError(0, 'NETWORK');
  }

  if (res.status === 401 && !retried && !path.startsWith('/auth/login')) {
    if (await refreshSession()) return request<T>(method, path, opts, true);
    setAccessToken(null);
    onSessionLost();
  }
  if (!res.ok) {
    let body: Partial<ApiErrorBody> = {};
    try {
      body = await res.json();
    } catch {
      /* non-JSON error */
    }
    throw new ApiError(res.status, body.code ?? 'INTERNAL', body.params, body.details, body.traceId);
  }
  if (opts.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: RequestOptions['query']) => request<T>('GET', path, { query }),
  post: <T>(path: string, body?: unknown, idempotencyKey?: string) => request<T>('POST', path, { body: body ?? {}, idempotencyKey }),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body: body ?? {} }),
  del: <T>(path: string) => request<T>('DELETE', path),
  upload: (file: File, purpose: string) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ id: string; contentType: string; sizeBytes: number; originalName: string }>('POST', '/files', {
      formData: fd,
      query: { purpose },
    });
  },
  /** Fetch a protected binary (file, PDF) as an object URL. Caller must revoke it. */
  blobUrl: async (path: string, query?: RequestOptions['query']) => {
    const res = await request<Response>('GET', path, { query, raw: true });
    return URL.createObjectURL(await res.blob());
  },
};

export function newIdempotencyKey() {
  return crypto.randomUUID();
}
