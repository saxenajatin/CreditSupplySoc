import { JwtService } from '@nestjs/jwt';
import { throttleTracker } from '../src/common/throttle-tracker';

const secret = 'a'.repeat(64);
const track = throttleTracker(secret);
const sign = (s: string, payload: object) => new JwtService({ secret: s }).sign(payload, { algorithm: 'HS256', expiresIn: 60 });

describe('rate-limit tracker', () => {
  it('counts a request with a valid access token against its user, not the shared office IP', () => {
    const token = sign(secret, { sub: 'u1', sid: 's1', typ: 'STAFF' });
    expect(track({ ip: '10.0.0.1', headers: { authorization: `Bearer ${token}` } })).toBe('user:u1');
  });

  it('counts sign-in, missing and forged tokens against the IP', () => {
    expect(track({ ip: '10.0.0.1', headers: {} })).toBe('ip:10.0.0.1');
    const forged = sign('b'.repeat(64), { sub: 'u2', sid: 's2', typ: 'STAFF' });
    expect(track({ ip: '10.0.0.1', headers: { authorization: `Bearer ${forged}` } })).toBe('ip:10.0.0.1');
    expect(track({ ip: '10.0.0.1', headers: { authorization: 'Bearer not-a-token' } })).toBe('ip:10.0.0.1');
  });
});
