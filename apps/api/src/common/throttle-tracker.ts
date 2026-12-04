import { JwtService } from '@nestjs/jwt';
import type { AccessTokenClaims } from './auth.guard';

/**
 * Rate-limit bucket for a request (rules §8). A request with a valid access token is counted against its user, so staff
 * who share one office IP (or one reverse proxy) do not use up each other's allowance. Anything else, including sign-in
 * and a forged or expired token, is counted against the client IP. The token signature is checked here, so a made-up
 * token cannot be used to open fresh buckets.
 */
/** The parts of the HTTP request the tracker reads. */
interface TrackedRequest {
  headers?: { authorization?: string };
  ip?: string;
  socket?: { remoteAddress?: string };
}

export function throttleTracker(secret: string) {
  const jwt = new JwtService({ secret, verifyOptions: { algorithms: ['HS256'] } });
  return (req: TrackedRequest): string => {
    const header = req.headers?.authorization ?? '';
    if (header.startsWith('Bearer ')) {
      try {
        const claims = jwt.verify<AccessTokenClaims>(header.slice(7));
        if (claims?.sub) return `user:${claims.sub}`;
      } catch {
        /* invalid or expired: fall back to the IP */
      }
    }
    return `ip:${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}`;
  };
}
