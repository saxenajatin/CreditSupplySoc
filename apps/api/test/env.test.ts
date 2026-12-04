import { randomBytes } from 'node:crypto';
import { loadEnv } from '../src/config/env';

/** Environment checks for the customer OTP providers (the development shortcuts never reach production). */
const base = {
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
  JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  STORAGE_DRIVER: 'local',
  CORS_ORIGINS: 'http://localhost:5173',
};

describe('OTP provider settings', () => {
  it('fixed: accepts a 4 to 6 digit code in development and test', () => {
    expect(loadEnv({ ...base, NODE_ENV: 'development', OTP_PROVIDER: 'fixed', OTP_FIXED_CODE: '1234' }).OTP_FIXED_CODE).toBe('1234');
    expect(loadEnv({ ...base, NODE_ENV: 'test', OTP_PROVIDER: 'fixed', OTP_FIXED_CODE: '123456' }).OTP_PROVIDER).toBe('fixed');
  });

  it('fixed: needs a valid code', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'development', OTP_PROVIDER: 'fixed' })).toThrow(/OTP_FIXED_CODE/);
    expect(() => loadEnv({ ...base, NODE_ENV: 'development', OTP_PROVIDER: 'fixed', OTP_FIXED_CODE: '12' })).toThrow();
    expect(() => loadEnv({ ...base, NODE_ENV: 'development', OTP_PROVIDER: 'fixed', OTP_FIXED_CODE: 'abcd' })).toThrow();
  });

  it('fixed and log are refused in production', () => {
    const prod = { ...base, NODE_ENV: 'production', STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };
    expect(() => loadEnv({ ...prod, OTP_PROVIDER: 'fixed', OTP_FIXED_CODE: '1234' })).toThrow(/not allowed in production/);
    expect(() => loadEnv({ ...prod, OTP_PROVIDER: 'log' })).toThrow(/not allowed in production/);
    expect(loadEnv({ ...prod, OTP_PROVIDER: 'none' }).OTP_PROVIDER).toBe('none');
  });
});
