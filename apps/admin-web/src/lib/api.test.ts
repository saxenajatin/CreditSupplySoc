import { describe, expect, it } from 'vitest';
import { refreshRetryDelay } from './api';

describe('session refresh retry', () => {
  it('signs out only when the server says the session is gone', () => {
    expect(refreshRetryDelay(401, null, 0)).toBeNull();
    expect(refreshRetryDelay(403, null, 0)).toBeNull();
    expect(refreshRetryDelay(422, null, 0)).toBeNull();
  });

  it('waits and retries when the server is busy, failing or unreachable', () => {
    expect(refreshRetryDelay(429, '7', 0)).toBe(7000);
    expect(refreshRetryDelay(429, '600', 0)).toBe(30_000);
    expect(refreshRetryDelay(429, null, 1)).toBe(2000);
    expect(refreshRetryDelay(503, null, 2)).toBe(4000);
    expect(refreshRetryDelay(0, null, 0)).toBe(1000);
  });
});
