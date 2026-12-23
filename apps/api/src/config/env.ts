import { z } from 'zod';

/** Environment configuration, validated at boot. See .env.example at the repo root. */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /**
     * staging: a hosted test deployment (e.g. Vercel preview) built and run as production, but allowed the fixed
     * test OTP and ephemeral local storage. Never set it where real member data lives.
     */
    DEPLOY_STAGE: z.enum(['production', 'staging']).default('production'),
    PORT: z.coerce.number().int().default(3000),
    API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
    DATABASE_URL: z.string().min(1),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
    /** Seconds a just-rotated refresh token is still accepted while its successor is unused (0 = strict). */
    REFRESH_REUSE_GRACE_SECONDS: z.coerce.number().int().min(0).max(120).default(30),
    /** 32-byte key (base64) for AES-256-GCM encryption of sensitive fields (e.g. full Aadhaar). */
    FIELD_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'FIELD_ENCRYPTION_KEY must be 32 bytes base64'),
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('./storage'),
    S3_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().default('ap-south-1'),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: z.coerce.boolean().default(false),
    UPLOAD_MAX_BYTES: z.coerce.number().int().default(5 * 1024 * 1024),
    REDIS_URL: z.string().optional(),
    PDF_BROWSER_CHANNEL: z.string().optional(),
    PDF_BROWSER_PATH: z.string().optional(),
    /** none: OTP sign-in off · log: development, code written to the API log · fixed: development / testing, every code is OTP_FIXED_CODE. */
    OTP_PROVIDER: z.enum(['none', 'log', 'fixed']).default('none'),
    OTP_FIXED_CODE: z.string().regex(/^\d{4,6}$/).optional(),
    OTP_TTL_SECONDS: z.coerce.number().int().default(300),
    TRUST_PROXY: z.coerce.boolean().default(false),
    /** Public page that verifies agent collection receipts; the receipt QR code encodes `<url>/<token>`. */
    RECEIPT_VERIFY_URL: z.string().url().default('http://localhost:5173/verify/receipt'),
  })
  .superRefine((v, ctx) => {
    if (v.STORAGE_DRIVER === 's3' && (!v.S3_BUCKET || !v.S3_ACCESS_KEY_ID || !v.S3_SECRET_ACCESS_KEY)) {
      ctx.addIssue({ code: 'custom', message: 'S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required for STORAGE_DRIVER=s3' });
    }
    const strictProduction = v.NODE_ENV === 'production' && v.DEPLOY_STAGE !== 'staging';
    if (strictProduction && (v.OTP_PROVIDER === 'log' || v.OTP_PROVIDER === 'fixed')) {
      ctx.addIssue({ code: 'custom', message: `OTP_PROVIDER=${v.OTP_PROVIDER} is not allowed in production` });
    }
    if (v.OTP_PROVIDER === 'fixed' && !v.OTP_FIXED_CODE) {
      ctx.addIssue({ code: 'custom', message: 'OTP_PROVIDER=fixed needs OTP_FIXED_CODE (4 to 6 digits)' });
    }
    if (strictProduction && v.STORAGE_DRIVER === 'local') {
      ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=local is not allowed in production; use s3' });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${msg}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
