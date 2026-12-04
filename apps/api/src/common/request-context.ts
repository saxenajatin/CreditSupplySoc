import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal } from '../modules/rbac/principal';

export interface RequestContext {
  traceId: string;
  ip?: string;
  userAgent?: string;
  deviceId?: string;
  principal?: Principal;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function ctx(): RequestContext | undefined {
  return requestContext.getStore();
}
