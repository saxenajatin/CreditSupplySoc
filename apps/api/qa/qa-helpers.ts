/**
 * QA helpers: builds on the e2e harness (isolated embedded Postgres per file) and records every executed case
 * to a JSON results file (QA_RESULTS_DIR) so the findings report can be assembled from real runs.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toDbDate } from '@cssl/database';
import { api, memberInput, TestCtx } from '../test/helpers';

export * from '../test/helpers';

export type Api = ReturnType<typeof api>;

const OUT_DIR = process.env.QA_RESULTS_DIR ?? path.join(os.tmpdir(), 'cssl-qa-results');
fs.mkdirSync(OUT_DIR, { recursive: true });

export interface CaseResult {
  id: string;
  area: string;
  role: string;
  scenario: string;
  expected: string;
  actual: string;
  result: 'PASS' | 'FAIL' | 'BLOCKED';
}

const results: CaseResult[] = [];
let suiteName = 'qa';

export function startSuite(name: string) {
  suiteName = name;
  results.length = 0;
}

export function flushResults() {
  fs.writeFileSync(path.join(OUT_DIR, `${suiteName}.json`), JSON.stringify(results, null, 2));
}

/** Record one case; returns whether it passed so the jest test can also assert. */
export function record(c: Omit<CaseResult, 'result'> & { pass: boolean; blocked?: boolean }): boolean {
  results.push({
    id: c.id, area: c.area, role: c.role, scenario: c.scenario, expected: c.expected, actual: c.actual,
    result: c.blocked ? 'BLOCKED' : c.pass ? 'PASS' : 'FAIL',
  });
  return c.pass;
}

/** Short "status code/body" description of a supertest response. */
export function desc(res: { status: number; body: unknown }) {
  const b = res.body as Record<string, unknown> | undefined;
  const code = b && typeof b === 'object' && 'code' in b ? ` ${String(b.code)}` : '';
  return `${res.status}${code}`;
}

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const CASH = { paymentMode: 'CASH' };

export const SB_TERMS = {
  interestRate: '4', interestMethod: 'DAILY_PRODUCT', dayCountBasis: 'ACT_365F', minBalanceFromDay: 10, postingFrequency: 'MONTHLY',
  minInterestPosting: '0', roundingMode: 'HALF_UP', roundingUnit: '0.01', minOpeningBalance: '500', minBalance: '100', maxBalance: null,
  maxDepositPerTxn: '200000', maxWithdrawalPerTxn: null, maxWithdrawalsPerMonth: null, withdrawalApprovalAbove: '5000', interestOnClosure: true,
};
export const RD_TERMS = {
  frequency: 'MONTHLY', collectionWeekdays: [], dueDayOfMonth: 1, monthEndRule: 'CLAMP', holidayRule: 'NONE',
  minInstallments: 1, maxInstallments: 120, minInstallmentAmount: '100', maxInstallmentAmount: '100000', installmentMultiple: '100',
  interestRate: '7.5', interestMethod: 'COMPOUND_RUNNING_BALANCE', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND',
  dayCountBasis: 'ACT_365F', roundingMode: 'HALF_UP', roundingUnit: '0.01', maturityRule: 'ONE_PERIOD_AFTER_LAST_DUE', maturityHolidayRule: 'NONE',
  allowAdvance: true, maxAdvanceInstallments: 3, allowPartial: true, graceDays: 5,
  lateFeeType: 'PER_HUNDRED_PER_MONTH', lateFeeValue: '1.5', lateFeeCountFrom: 'DUE_DATE', lateFeeMonthCounting: 'STARTED', lateFeeMax: null,
  missedThreshold: 3, defaultMode: 'TOTAL', countLatePaidAsMissed: false,
  prematureAllowed: true, lockInMonths: 3, prematureRateMode: 'REDUCTION', prematureRateValue: '1', noInterestBeforeMonths: 0,
  prematurePenaltyPercent: '1', penaltyBase: 'DEPOSITS',
};

export async function approveWith(by: Api, approvalId: string) {
  const res = await by.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  if (res.status !== 200) throw new Error(`approve ${approvalId}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/** Create and approve a member in a branch (maker and checker must be different users). */
export async function newMember(ctx: TestCtx, maker: Api, checker: Api, branchId: string) {
  const input = memberInput(branchId, ctx.today);
  const created = await maker.post('/members', input);
  if (created.status !== 201) throw new Error(`member: ${created.status} ${JSON.stringify(created.body)}`);
  await approveWith(checker, created.body.approval.approvalId);
  await ctx.prisma.member.update({ where: { id: created.body.id }, data: { admission_date: toDbDate('2020-01-01') } });
  return { id: created.body.id as string, mobile: input.mobile as string };
}

export async function otpSignIn(ctx: TestCtx, mobile: string, deviceId = 'phone-1') {
  const req = await ctx.http.post('/api/v1/auth/otp/request').send({ mobile, purpose: 'CUSTOMER_LOGIN' });
  if (req.status !== 200) throw new Error(`otp request ${req.status} ${JSON.stringify(req.body)}`);
  const challenge = await ctx.prisma.otpChallenge.findFirstOrThrow({ where: { mobile }, orderBy: { created_at: 'desc' } });
  await ctx.prisma.otpChallenge.update({ where: { id: challenge.id }, data: { code_hash: sha256(`${mobile}:123456`) } });
  const res = await ctx.http.post('/api/v1/auth/otp/verify').send({ mobile, purpose: 'CUSTOMER_LOGIN', code: '123456', deviceId, deviceName: 'QA phone' });
  if (res.status !== 200) throw new Error(`otp verify ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string };
}

export async function openSavings(ctx: TestCtx, officer: Api, checker: Api, memberId: string, schemeId: string, deposit = '1000', openingDate = ctx.today) {
  const sb = await officer.post('/savings/accounts', { memberId, schemeId, openingDate, openingDeposit: deposit, payment: CASH });
  if (sb.status !== 201) throw new Error(`savings: ${sb.status} ${JSON.stringify(sb.body)}`);
  await approveWith(checker, sb.body.approval.approvalId);
  return sb.body.id as string;
}

export async function unbalancedVoucherCount(ctx: TestCtx) {
  const [u] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM (SELECT voucher_id FROM cssl_ledger_entries GROUP BY voucher_id HAVING SUM(debit) <> SUM(credit)) x`;
  return Number(u.n);
}

export { randomUUID };
