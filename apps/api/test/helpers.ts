import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { hash } from '@node-rs/argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { seedBase, setupSociety, todayIn, toDbDate } from '@cssl/database';
import { startTestDatabase, TestDatabase } from '../../../database/test-utils';
import { createApp } from '../src/bootstrap';
import { loadEnv } from '../src/config/env';

export const PASSWORD = 'Str0ng#Passw0rd!';

export interface TestCtx {
  db: TestDatabase;
  prisma: PrismaClient;
  app: INestApplication;
  http: ReturnType<typeof request>;
  today: string;
  hoId: string;
  close: () => Promise<void>;
}

export async function bootstrap(opts: { society?: boolean } = { society: true }): Promise<TestCtx> {
  process.env.RATE_LIMIT_SCALE = '1000';
  const db = await startTestDatabase();
  const prisma = new PrismaClient({ datasources: { db: { url: db.url } } });
  await seedBase(prisma);
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'cssl-files-'));
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: db.url,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_DIR: storage,
    OTP_PROVIDER: 'log',
    CORS_ORIGINS: 'http://localhost:5173',
  });
  const app = await createApp(env);
  await app.init();
  const today = todayIn('Asia/Kolkata');
  let hoId = '';
  if (opts.society !== false) {
    const year = Number(today.slice(0, 4));
    const fyStart = Number(today.slice(5, 7)) >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
    const s = await setupSociety(
      prisma,
      {
        society: {
          name: 'Test Co-op Society', nameGu: 'ટેસ્ટ સહકારી મંડળી', registrationNo: 'GUJ/1', registrationDate: '2000-01-01',
          societyType: 'Credit & Supply', registeredAddress: 'Ahmedabad', state: 'Gujarat', district: 'Ahmedabad',
          authorizedActivities: [], otherRegistrations: [], fyStartMonth: 4, timezone: 'Asia/Kolkata', dateFormat: 'DD/MM/YYYY',
        },
        headOffice: { code: 'HO', name: 'Head Office', nameGu: 'મુખ્ય કચેરી' },
        firstFinancialYearStart: fyStart,
      },
      null,
    );
    hoId = s.branch.id;
  }
  return {
    db, prisma, app, http: request(app.getHttpServer()), today, hoId,
    close: async () => {
      await app.close();
      await prisma.$disconnect();
      await db.stop();
    },
  };
}

/** Create a staff user directly (known password, no forced change) with one role. */
export async function staff(ctx: TestCtx, username: string, roleCode: string, branchId: string | null = null, mustChange = false) {
  const role = await ctx.prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
  return ctx.prisma.user.create({
    data: {
      username, full_name: username, user_type: 'STAFF', password_hash: await hash(PASSWORD), must_change_password: mustChange,
      home_branch_id: branchId, roles: { create: [{ role_id: role.id, branch_id: branchId, scope_key: branchId ?? '*' }] },
    },
  });
}

export async function login(ctx: TestCtx, username: string, password = PASSWORD) {
  const res = await ctx.http.post('/api/v1/auth/login').send({ username, password, clientApp: 'agent-mobile' });
  if (res.status !== 200) throw new Error(`login ${username} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string; mustChangePassword: boolean };
}

export function api(ctx: TestCtx, token: string) {
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  return {
    get: (url: string) => auth(ctx.http.get(`/api/v1${url}`)),
    post: (url: string, body?: object, idem?: string | false) => {
      const r = auth(ctx.http.post(`/api/v1${url}`));
      if (idem !== false) r.set('Idempotency-Key', idem ?? randomUUID());
      return r.send(body ?? {});
    },
    put: (url: string, body?: object) => auth(ctx.http.put(`/api/v1${url}`)).send(body ?? {}),
    del: (url: string) => auth(ctx.http.delete(`/api/v1${url}`)),
  };
}

export const MEMBERSHIP_RULES = {
  minAgeYears: 18, maxAgeYears: null, shareFaceValue: '100.00', minSharesOnAdmission: 1, maxSharesPerMember: 100,
  admissionFee: '10.00', membershipFee: '5.00', requireNominee: true, requirePan: false, requireKycVerifiedForAdmission: false,
  storeFullAadhaar: false, aadhaarConsentVersion: 'TEST-1', duplicateChecks: ['PAN', 'MOBILE', 'AADHAAR_LAST4_BIRTH_DATE', 'NAME_BIRTH_DATE'],
  duplicateCheckBlocks: true, documentExpiryAlertDays: 30,
};

export async function setRules(ctx: TestCtx, overrides: Partial<typeof MEMBERSHIP_RULES> = {}) {
  await ctx.prisma.systemSetting.create({
    data: { key: 'membership.rules', scope_key: '*', effective_from: toDbDate('2000-01-01'), value: { ...MEMBERSHIP_RULES, ...overrides } },
  });
}

let seq = 0;
export function memberInput(branchId: string, today: string, overrides: Record<string, unknown> = {}) {
  seq++;
  return {
    branchId,
    firstName: `Ramesh${seq}`,
    lastName: 'Patel',
    fullNameGu: 'રમેશ પટેલ',
    gender: 'MALE',
    birthDate: '1985-06-15',
    mobile: `98${String(10000000 + seq * 7919).slice(0, 8)}`,
    applicationDate: today,
    preferredLanguage: 'gu',
    permanentAddress: { line1: '12 Main Road', villageCity: 'Anand', district: 'Anand', state: 'Gujarat', pincode: '388001' },
    nominees: [{ name: 'Sita Patel', relationship: 'Wife', sharePercent: '100' }],
    sharesApplied: 5,
    payment: { paymentMode: 'CASH' },
    ...overrides,
  };
}
