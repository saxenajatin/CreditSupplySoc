/**
 * Phase 4 + 5 exit criteria: society configuration, member admission through maker-checker with a
 * balanced voucher, duplicate checks, nominees, KYC verification, share transactions, status changes,
 * member ledger and branch scoping.
 */
import { randomUUID } from 'node:crypto';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let maker: ReturnType<typeof api>;
let checker: ReturnType<typeof api>;
let br2: string;

async function ledgerSum(sourceId: string) {
  const rows = await ctx.prisma.$queryRaw<{ code: string; dr: string; cr: string }[]>`
    SELECT a.code, SUM(le.debit)::text AS dr, SUM(le.credit)::text AS cr
      FROM cssl_ledger_entries le JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
      JOIN cssl_chart_of_accounts a ON a.id = le.account_id
     WHERE v.source_id = ${sourceId} GROUP BY a.code ORDER BY a.code`;
  return Object.fromEntries(rows.map((r) => [r.code, { dr: Number(r.dr), cr: Number(r.cr) }]));
}

async function admit(input = memberInput(ctx.hoId, ctx.today)) {
  const created = await maker.post('/members', input);
  expect(created.status).toBe(201);
  const approvalId = created.body.approval.approvalId;
  const decided = await checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(decided.status).toBe(200);
  return created.body.id as string;
}

beforeAll(async () => {
  ctx = await bootstrap();
  const s = await ctx.prisma.society.findFirstOrThrow();
  br2 = (await ctx.prisma.branch.create({ data: { society_id: s.id, code: 'BR2', name: 'Branch 2' } })).id;
  await staff(ctx, 'maker', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  maker = api(ctx, (await login(ctx, 'maker')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
});
afterAll(async () => ctx?.close());

describe('configuration', () => {
  it('refuses admissions until membership rules are configured (nothing hardcoded)', async () => {
    const res = await maker.post('/members', memberInput(ctx.hoId, ctx.today));
    expect(res.body.code).toBe('SETTING_NOT_CONFIGURED');
  });

  it('validates and versions policy settings', async () => {
    await staff(ctx, 'admin', 'SOCIETY_ADMIN');
    const admin = api(ctx, (await login(ctx, 'admin')).accessToken);
    const bad = await admin.put('/settings/membership.rules', { effectiveFrom: '2000-01-01', value: { minAgeYears: 'x' } });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    await setRules(ctx);
    const got = await admin.get('/settings/membership.rules');
    expect(got.body.current.shareFaceValue).toBe('100.00');
  });

  it('reports unmapped accounting components', async () => {
    const admin = api(ctx, (await login(ctx, 'admin')).accessToken);
    const res = await admin.get('/accounting/mappings');
    expect(res.status).toBe(200);
    expect(res.body.missing).toEqual([]);
  });
});

describe('admission', () => {
  it('creates a pending application without posting money', async () => {
    const res = await maker.post('/members', memberInput(ctx.hoId, ctx.today));
    expect(res.status).toBe(201);
    expect(res.body.approval.status).toBe('PENDING');
    const m = await ctx.prisma.member.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(m.status).toBe('PENDING_APPROVAL');
    expect(m.member_no).toBeNull();
    expect(await ctx.prisma.voucher.count({ where: { source_id: m.id } })).toBe(0);
  });

  it('the maker cannot approve their own application', async () => {
    await staff(ctx, 'bm2', 'BRANCH_MANAGER', ctx.hoId);
    const bm = api(ctx, (await login(ctx, 'bm2')).accessToken);
    const created = await bm.post('/members', memberInput(ctx.hoId, ctx.today));
    const res = await bm.post(`/approvals/${created.body.approval.approvalId}/decision`, { decision: 'APPROVE' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MAKER_CANNOT_CHECK');
  });

  it('approval assigns a member number and posts one balanced voucher (Dr cash, Cr share capital + fees)', async () => {
    const id = await admit();
    const m = await ctx.prisma.member.findUniqueOrThrow({ where: { id } });
    expect(m.status).toBe('ACTIVE');
    expect(m.member_no).toMatch(/^M\d{6}$/);
    const sums = await ledgerSum(id);
    // 5 shares × 100 + admission 10 + membership 5
    expect(sums['1001']).toEqual({ dr: 515, cr: 0 });
    expect(sums['3001']).toEqual({ dr: 0, cr: 500 });
    expect(sums['4101']).toEqual({ dr: 0, cr: 10 });
    expect(sums['4102']).toEqual({ dr: 0, cr: 5 });
    const st = await ctx.prisma.shareCapitalTxn.findFirstOrThrow({ where: { member_id: id } });
    expect(st.txn_status).toBe('POSTED');
    expect(st.certificate_no).toMatch(/^SC\d{6}$/);
  });

  it('a retried approval click never executes twice (idempotent)', async () => {
    const created = await maker.post('/members', memberInput(ctx.hoId, ctx.today));
    const key = randomUUID();
    const a = await checker.post(`/approvals/${created.body.approval.approvalId}/decision`, { decision: 'APPROVE' }, key);
    const b = await checker.post(`/approvals/${created.body.approval.approvalId}/decision`, { decision: 'APPROVE' }, key);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(await ctx.prisma.voucher.count({ where: { source_id: created.body.id } })).toBe(1);
  });

  it('rejection marks the application rejected and posts nothing', async () => {
    const created = await maker.post('/members', memberInput(ctx.hoId, ctx.today));
    const noRemarks = await checker.post(`/approvals/${created.body.approval.approvalId}/decision`, { decision: 'REJECT' });
    expect(noRemarks.status).toBe(422);
    await checker.post(`/approvals/${created.body.approval.approvalId}/decision`, { decision: 'REJECT', remarks: 'Incomplete documents' });
    const m = await ctx.prisma.member.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(m.status).toBe('REJECTED');
    expect(await ctx.prisma.voucher.count({ where: { source_id: m.id } })).toBe(0);
  });

  it('blocks duplicates by the configured checks', async () => {
    const input = memberInput(ctx.hoId, ctx.today, { pan: 'ABCDE1234F' });
    await maker.post('/members', input);
    const dup = await maker.post('/members', { ...memberInput(ctx.hoId, ctx.today), pan: 'abcde1234f' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('MEMBER_DUPLICATE');
    expect(dup.body.params.matches[0].matchedOn).toContain('PAN');
  });

  it('enforces nominee shares, age and aadhaar consent rules', async () => {
    const nominee = await maker.post('/members', memberInput(ctx.hoId, ctx.today, { nominees: [{ name: 'A', relationship: 'Son', sharePercent: '60' }] }));
    expect(nominee.body.code).toBe('MEMBER_NOMINEE_SHARE_TOTAL');
    const young = await maker.post('/members', memberInput(ctx.hoId, ctx.today, { birthDate: `${Number(ctx.today.slice(0, 4)) - 10}-01-01` }));
    expect(young.body.code).toBe('MEMBER_AGE_NOT_ELIGIBLE');
    const noConsent = await maker.post('/members', memberInput(ctx.hoId, ctx.today, { aadhaar: '999941057058' }));
    expect(noConsent.status).toBe(422);
  });

  it('stores only the masked Aadhaar when the bylaws do not require the full number', async () => {
    const res = await maker.post('/members', memberInput(ctx.hoId, ctx.today, { aadhaar: '9999 4105 7058', aadhaarConsent: true }));
    expect(res.status).toBe(201);
    const m = await ctx.prisma.member.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(m.aadhaar_last4).toBe('7058');
    expect(m.aadhaar_encrypted).toBeNull();
    expect(m.aadhaar_consent_at).not.toBeNull();
  });

  it('accepts Gujarati digits in input and stores ASCII values', async () => {
    const res = await maker.post('/members', memberInput(ctx.hoId, ctx.today, { mobile: '૯૮૭૬૫૪૩૨૧૦' }));
    expect(res.status).toBe(201);
    const m = await ctx.prisma.member.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(m.mobile).toBe('9876543210');
  });
});

describe('after admission', () => {
  let memberId: string;
  beforeAll(async () => {
    memberId = await admit();
  });

  it('returns amounts as strings and dates as YYYY-MM-DD', async () => {
    const res = await maker.get(`/members/${memberId}`);
    expect(res.body.shareHolding).toEqual({ shares: 5, amount: '500.00' });
    expect(res.body.birthDate).toBe('1985-06-15');
    expect(typeof res.body.shareTxns[0].amount).toBe('string');
  });

  it('KYC: the uploader cannot verify their own document; another user can', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const token = (await login(ctx, 'maker')).accessToken;
    const file = await ctx.http
      .post('/api/v1/files?purpose=member-document')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', png, { filename: 'pan.png', contentType: 'image/png' });
    expect(file.status).toBe(201);
    const fake = await ctx.http
      .post('/api/v1/files?purpose=member-document')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('not an image'), { filename: 'x.png', contentType: 'image/png' });
    expect(fake.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const doc = await maker.post(`/members/${memberId}/documents`, { fileId: file.body.id, documentType: 'PAN', documentNo: 'ABCDE9999Z' }, false);
    expect(doc.status).toBe(201);
    expect(doc.body.documentNoMasked).toBe('XXXXXX999Z');
    expect(doc.body.documentNoEncrypted).toBeUndefined();
    const self = await maker.put(`/members/${memberId}/documents/${doc.body.id}/verification`, { status: 'VERIFIED' });
    expect(self.status).toBe(403);
    const ok = await checker.put(`/members/${memberId}/documents/${doc.body.id}/verification`, { status: 'VERIFIED' });
    expect(ok.body.verificationStatus).toBe('VERIFIED');
  });

  it('replaces nominees while keeping history', async () => {
    const res = await maker.put(`/members/${memberId}/nominees`, {
      nominees: [
        { name: 'Son', relationship: 'Son', sharePercent: '50' },
        { name: 'Daughter', relationship: 'Daughter', sharePercent: '50' },
      ],
    });
    expect(res.status).toBe(200);
    expect(await ctx.prisma.nominee.count({ where: { member_id: memberId } })).toBe(3);
    expect(await ctx.prisma.nominee.count({ where: { member_id: memberId, deleted_at: null } })).toBe(2);
  });

  it('additional shares and refunds post balanced vouchers through approval', async () => {
    const buy = await maker.post(`/members/${memberId}/share-transactions`, { txnType: 'ADDITIONAL', shareCount: 3, valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    await checker.post(`/approvals/${buy.body.approvalId}/decision`, { decision: 'APPROVE' });
    const tooMany = await maker.post(`/members/${memberId}/share-transactions`, { txnType: 'REFUND', shareCount: 50, valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(tooMany.body.code).toBe('SHARE_REFUND_EXCEEDS_HOLDING');
    const refund = await maker.post(`/members/${memberId}/share-transactions`, { txnType: 'REFUND', shareCount: 2, valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    await checker.post(`/approvals/${refund.body.approvalId}/decision`, { decision: 'APPROVE' });
    const m = await maker.get(`/members/${memberId}`);
    expect(m.body.shareHolding).toEqual({ shares: 6, amount: '600.00' });
  });

  it('non-cash payments require a bank account of the branch', async () => {
    const res = await maker.post(`/members/${memberId}/share-transactions`, { txnType: 'ADDITIONAL', shareCount: 1, valueDate: ctx.today, payment: { paymentMode: 'UPI', paymentRef: 'UTR1' } });
    expect(res.status).toBe(422);
  });

  it('member ledger shows running balances', async () => {
    const res = await maker.get(`/members/${memberId}/ledger`);
    const share = res.body.filter((r: { accountCode: string }) => r.accountCode === '3001');
    expect(share.map((r: { balance: string }) => r.balance)).toEqual(['500.00', '800.00', '600.00']);
  });

  it('closure refunds the full share holding and blocks further changes', async () => {
    // Deposit officers do not hold members.status.change by default; a branch manager requests it.
    const denied = await maker.post(`/members/${memberId}/status-change`, { action: 'SUSPEND', effectiveDate: ctx.today, reason: 'x' });
    expect(denied.body.code).toBe('FORBIDDEN');
    const bm = api(ctx, (await login(ctx, 'bm2')).accessToken);
    const res = await bm.post(`/members/${memberId}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Member request', refund: { paymentMode: 'CASH' } });
    expect(res.body.status).toBe('PENDING');
    await checker.post(`/approvals/${res.body.approvalId}/decision`, { decision: 'APPROVE' });
    const m = await maker.get(`/members/${memberId}`);
    expect(m.body.status).toBe('CLOSED');
    expect(m.body.shareHolding.shares).toBe(0);
    const again = await bm.post(`/members/${memberId}/status-change`, { action: 'SUSPEND', effectiveDate: ctx.today, reason: 'x' });
    expect(again.body.code).toBe('MEMBER_INVALID_STATUS_TRANSITION');
  });
});

describe('branch scope', () => {
  it('a branch user cannot see or act on another branch', async () => {
    await staff(ctx, 'br2officer', 'DEPOSIT_OFFICER', br2);
    const other = api(ctx, (await login(ctx, 'br2officer')).accessToken);
    const list = await other.get('/members');
    expect(list.body.total).toBe(0);
    const hoMember = await ctx.prisma.member.findFirstOrThrow({ where: { branch_id: ctx.hoId } });
    expect((await other.get(`/members/${hoMember.id}`)).body.code).toBe('FORBIDDEN_BRANCH');
    const create = await other.post('/members', memberInput(ctx.hoId, ctx.today));
    expect(create.body.code).toBe('FORBIDDEN_BRANCH');
  });
});

describe('ledger integrity', () => {
  it('every voucher is balanced and debits equal credits overall', async () => {
    const unbalanced = await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_unbalanced_vouchers`;
    expect(unbalanced).toEqual([]);
    const [tot] = await ctx.prisma.$queryRaw<{ d: string; c: string }[]>`SELECT SUM(debit)::text d, SUM(credit)::text c FROM cssl_ledger_entries`;
    expect(tot.d).toBe(tot.c);
  });

  it('dashboard figures come from the ledger', async () => {
    const admin = api(ctx, (await login(ctx, 'admin')).accessToken);
    const res = await admin.get('/dashboard/summary');
    expect(res.status).toBe(200);
    const [cash] = await ctx.prisma.$queryRaw<{ b: string }[]>`
      SELECT SUM(debit - credit)::text b FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id WHERE a.is_cash`;
    expect(res.body.cashInHand).toBe(Number(cash.b).toFixed(2));
  });
});
