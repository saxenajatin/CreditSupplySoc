/**
 * Phase 11 exit criteria: accounting books and closing.
 *  - the trial balance always balances (and the balance sheet, P&L and cash flow agree with it)
 *  - financial-year close is repeatable on a copy (the preview runs the real routine and rolls back, and posts
 *    exactly what the approved close then posts) and blocks further postings into the closed year
 * plus manual vouchers (journal, receipt, payment, contra) through maker-checker with idempotent replay, opening
 * balances, day book / ledgers / cash and bank books, bank statement import and reconciliation, branch day-close,
 * permissions and branch scope.
 */
import { randomUUID } from 'node:crypto';
import { api, bootstrap, login, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let admin: ReturnType<typeof api>; // maker (society-wide)
let admin2: ReturnType<typeof api>; // checker for the year-end close
let accountant: ReturnType<typeof api>; // checker
let manager: ReturnType<typeof api>; // HO branch manager
let b2manager: ReturnType<typeof api>; // other branch
let auditor: ReturnType<typeof api>;
let b2Id: string;
let bankId: string;
const acc: Record<string, string> = {};
let py: number; // calendar year in which the previous financial year starts
let prevFyId: string;
let curFyId: string;
const D = (md: string, yearOffset = 0) => `${py + yearOffset}-${md}`;

async function approve(approvalId: string, decision: 'APPROVE' | 'REJECT' = 'APPROVE') {
  const res = await accountant.post(`/approvals/${approvalId}/decision`, { decision, remarks: decision === 'REJECT' ? 'Wrong account' : undefined });
  expect(res.status).toBe(200);
  return res;
}

type L = [string, 'DR' | 'CR', string];
const lines = (ls: L[]) => ls.map(([a, drCr, amount]) => ({ accountId: acc[a], drCr, amount }));
const voucher = (voucherType: string, valueDate: string, ls: L[], narration = 'Test voucher', branchId?: string) =>
  ({ voucherType, branchId: branchId ?? ctx.hoId, valueDate, narration, lines: lines(ls) });

/** Submit and approve a manual voucher; returns the posted voucher id. */
async function post(voucherType: string, valueDate: string, ls: L[], narration?: string) {
  const res = await admin.post('/accounting/manual-vouchers', voucher(voucherType, valueDate, ls, narration));
  expect(res.status).toBe(201);
  expect(res.body.status).toBe('PENDING');
  await approve(res.body.approvalId);
  const mv = await ctx.prisma.manualVoucher.findUniqueOrThrow({ where: { id: res.body.manualVoucherId } });
  expect(mv.transaction_status).toBe('POSTED');
  return mv.voucher_id!;
}

/** Voucher ids are new on every run; numbers, dates, lines and amounts must be identical. */
const withoutIds = (vs: object[]) => vs.map((v) => ({ ...v, id: undefined }));

async function unbalancedVouchers() {
  const [r] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM cssl_vw_unbalanced_vouchers`;
  return Number(r.n);
}

beforeAll(async () => {
  ctx = await bootstrap();
  const year = Number(ctx.today.slice(0, 4));
  const curStart = Number(ctx.today.slice(5, 7)) >= 4 ? year : year - 1;
  py = curStart - 1;
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'admin2', 'SOCIETY_ADMIN');
  await staff(ctx, 'accountant', 'ACCOUNTANT');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'auditor', 'AUDITOR');
  const society = await ctx.prisma.society.findFirstOrThrow();
  b2Id = (await ctx.prisma.branch.create({ data: { society_id: society.id, code: 'B2', name: 'Branch Two' } })).id;
  await staff(ctx, 'b2manager', 'BRANCH_MANAGER', b2Id);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  admin2 = api(ctx, (await login(ctx, 'admin2')).accessToken);
  accountant = api(ctx, (await login(ctx, 'accountant')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  b2manager = api(ctx, (await login(ctx, 'b2manager')).accessToken);
  auditor = api(ctx, (await login(ctx, 'auditor')).accessToken);

  // The previous financial year (the one we close) becomes the first year of the books.
  const fy = await admin.post('/financial-years', { startDate: `${py}-04-01` }, false);
  expect(fy.status).toBe(201);
  prevFyId = fy.body.id;
  curFyId = (await ctx.prisma.financialYear.findFirstOrThrow({ where: { start_date: new Date(`${py + 1}-04-01T00:00:00Z`) } })).id;

  for (const code of ['1001', '3001', '3101', '3201', '2101']) acc[code] = (await ctx.prisma.ledgerAccount.findUniqueOrThrow({ where: { code } })).id;
  const group = async (code: string) => (await ctx.prisma.accountGroup.findUniqueOrThrow({ where: { code } })).id;
  const mk = async (code: string, name: string, groupCode: string, nature: 'ASSET' | 'INCOME' | 'EXPENSE') =>
    (acc[code] = (await ctx.prisma.ledgerAccount.create({ data: { code, name, group_id: await group(groupCode), nature } })).id);
  await mk('1501', 'Furniture', 'AS_FIXED', 'ASSET');
  await mk('4301', 'Miscellaneous Income', 'IN_OTHER', 'INCOME');
  await mk('5301', 'Office Rent', 'EX_ADMIN', 'EXPENSE');
  await mk('5302', 'Depreciation', 'EX_ADMIN', 'EXPENSE');
  // A bank account through the API (marks its ledger account as a bank account).
  await mk('1101', 'Bank of Test', 'AS_BANK', 'ASSET');
  const bank = await admin.post('/accounting/bank-accounts', { branchId: ctx.hoId, glAccountId: acc['1101'], bankName: 'Bank of Test', accountNo: '1234567890', accountType: 'CURRENT' }, false);
  expect(bank.status).toBe(201);
  bankId = bank.body.id;
}, 180_000);

afterAll(async () => {
  await ctx?.close();
});

describe('opening balances', () => {
  it('every event, including year-end closing, has a mapping', async () => {
    const res = await admin.get('/accounting/mappings');
    expect(res.body.missing).toEqual([]);
  });

  it('are entered only by an opening voucher on the first day of the books, balance-sheet accounts only', async () => {
    const asManual = await admin.post('/accounting/manual-vouchers', voucher('OPENING', D('04-01'), [['1001', 'DR', '100'], ['3101', 'CR', '100']]));
    expect(asManual.body.code).toBe('VALIDATION_FAILED');
    const wrongDate = await admin.post('/accounting/opening-balances', voucher('OPENING', D('04-02'), [['1001', 'DR', '100'], ['3101', 'CR', '100']]));
    expect(wrongDate.body.code).toBe('OPENING_DATE_INVALID');
    const income = await admin.post('/accounting/opening-balances', voucher('OPENING', D('04-01'), [['1001', 'DR', '100'], ['4301', 'CR', '100']]));
    expect(income.body.code).toBe('VOUCHER_RULE_OPENING');
    const manager403 = await manager.post('/accounting/opening-balances', voucher('OPENING', D('04-01'), [['1001', 'DR', '100'], ['3101', 'CR', '100']]));
    expect(manager403.status).toBe(403);

    // Share capital is closed to manual vouchers, but opening balances may use it.
    const res = await admin.post('/accounting/opening-balances', voucher('OPENING', D('04-01'), [
      ['1001', 'DR', '50000'], ['1101', 'DR', '100000'], ['1501', 'DR', '20000'], ['3001', 'CR', '120000'], ['3101', 'CR', '50000'],
    ], 'Opening balances brought forward'));
    expect(res.status).toBe(201);
    await approve(res.body.approvalId);
    const mv = await ctx.prisma.manualVoucher.findUniqueOrThrow({ where: { id: res.body.manualVoucherId } });
    const v = await ctx.prisma.voucher.findUniqueOrThrow({ where: { id: mv.voucher_id! } });
    expect(v.voucher_type).toBe('OPENING');
    expect(v.source_type).toBe('MANUAL');
    expect(v.total_amount.toFixed(2)).toBe('170000.00');
  });
});

describe('manual vouchers', () => {
  it('enforce the line rules of each voucher type', async () => {
    const cases: [string, L[], string][] = [
      ['RECEIPT', [['4301', 'DR', '10'], ['1001', 'CR', '10']], 'VOUCHER_RULE_RECEIPT'],
      ['PAYMENT', [['1001', 'DR', '10'], ['5301', 'CR', '10']], 'VOUCHER_RULE_PAYMENT'],
      ['CONTRA', [['1001', 'DR', '10'], ['5301', 'CR', '10']], 'VOUCHER_RULE_CONTRA'],
      ['JOURNAL', [['1001', 'DR', '10'], ['4301', 'CR', '10']], 'VOUCHER_RULE_JOURNAL'],
      ['JOURNAL', [['5301', 'DR', '10'], ['2101', 'CR', '10']], 'ACCOUNT_MANUAL_POSTING_BLOCKED'],
    ];
    for (const [type, ls, code] of cases) {
      const res = await admin.post('/accounting/manual-vouchers', voucher(type, D('05-10'), ls));
      expect([type, res.body.code]).toEqual([type, code]);
    }
    const unbalanced = await admin.post('/accounting/manual-vouchers', voucher('JOURNAL', D('05-10'), [['5301', 'DR', '10'], ['4301', 'CR', '9']]));
    expect(unbalanced.body.code).toBe('VALIDATION_FAILED');
    const future = await admin.post('/accounting/manual-vouchers', voucher('JOURNAL', `${py + 3}-01-01`, [['5301', 'DR', '10'], ['4301', 'CR', '10']]));
    expect(future.body.code).toBe('VOUCHER_FUTURE_DATE');
    const noKey = await admin.post('/accounting/manual-vouchers', voucher('JOURNAL', D('05-10'), [['5301', 'DR', '10'], ['4301', 'CR', '10']]), false);
    expect(noKey.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('respect permissions and branch scope', async () => {
    const ro = await auditor.post('/accounting/manual-vouchers', voucher('RECEIPT', D('05-10'), [['1001', 'DR', '10'], ['4301', 'CR', '10']]));
    expect(ro.status).toBe(403);
    const other = await b2manager.post('/accounting/manual-vouchers', voucher('RECEIPT', D('05-10'), [['1001', 'DR', '10'], ['4301', 'CR', '10']]));
    expect(other.body.code).toBe('FORBIDDEN_BRANCH');
    // The HO bank account cannot be used by another branch.
    const bankB2 = await admin.post('/accounting/manual-vouchers', voucher('RECEIPT', D('05-10'), [['1101', 'DR', '10'], ['4301', 'CR', '10']], 'x', b2Id));
    expect(bankB2.body.code).toBe('VOUCHER_BANK_BRANCH');
  });

  it('post through maker-checker; the maker cannot approve; a replay returns the original response', async () => {
    const key = randomUUID();
    const body = voucher('RECEIPT', D('05-10'), [['1001', 'DR', '5000'], ['4301', 'CR', '5000']], 'Hall rent received');
    const first = await admin.post('/accounting/manual-vouchers', body, key);
    expect(first.status).toBe(201);
    const replay = await admin.post('/accounting/manual-vouchers', body, key);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.body.manualVoucherId).toBe(first.body.manualVoucherId);
    expect(await ctx.prisma.manualVoucher.count({ where: { narration: 'Hall rent received' } })).toBe(1);

    const self = await admin.post(`/approvals/${first.body.approvalId}/decision`, { decision: 'APPROVE' });
    expect(self.status).toBe(403);
    await approve(first.body.approvalId);
    const mv = await admin.get(`/accounting/manual-vouchers/${first.body.manualVoucherId}`);
    expect(mv.body.approvalStatus).toBe('APPROVED');
    expect(mv.body.transactionStatus).toBe('POSTED');
    expect(mv.body.voucher.voucherNo).toMatch(/^HO\//);
    expect(mv.body.lines[0].account.code).toBe('1001');
  });

  it('a rejected request posts nothing', async () => {
    const res = await admin.post('/accounting/manual-vouchers', voucher('JOURNAL', D('05-11'), [['5301', 'DR', '700'], ['4301', 'CR', '700']]));
    await approve(res.body.approvalId, 'REJECT');
    const mv = await ctx.prisma.manualVoucher.findUniqueOrThrow({ where: { id: res.body.manualVoucherId } });
    expect(mv.approval_status).toBe('REJECTED');
    expect(mv.voucher_id).toBeNull();
  });

  it('payment, contra and journal post with the right voucher types', async () => {
    const pay = await post('PAYMENT', D('06-05'), [['5301', 'DR', '12000'], ['1101', 'CR', '12000']], 'Office rent paid by cheque 0001');
    const contra = await post('CONTRA', D('06-10'), [['1101', 'DR', '10000'], ['1001', 'CR', '10000']], 'Cash deposited in bank');
    const jv = await post('JOURNAL', D('09-30'), [['5302', 'DR', '2000'], ['1501', 'CR', '2000']], 'Depreciation on furniture');
    const types = await ctx.prisma.voucher.findMany({ where: { id: { in: [pay, contra, jv] } }, select: { voucher_type: true } });
    expect(types.map((t) => t.voucher_type).sort()).toEqual(['CONTRA', 'JOURNAL', 'PAYMENT']);
  });

  it('a reversed manual voucher is marked REVERSED', async () => {
    const id = await post('JOURNAL', ctx.today, [['5302', 'DR', '300'], ['1501', 'CR', '300']], 'Wrong depreciation');
    const rev = await admin.post(`/accounting/vouchers/${id}/reversal`, { reason: 'Entered twice' });
    await approve(rev.body.approvalId);
    const mv = await ctx.prisma.manualVoucher.findFirstOrThrow({ where: { voucher_id: id } });
    expect(mv.transaction_status).toBe('REVERSED');
  });
});

describe('books and statements for the previous year', () => {
  const from = () => D('04-01');
  const to = () => D('03-31', 1);

  it('the trial balance balances and shows the closing balances', async () => {
    const tb = await auditor.get(`/accounting/statements/trial-balance?from=${from()}&to=${to()}`);
    expect(tb.status).toBe(200);
    expect(tb.body.balanced).toBe(true);
    const row = (code: string) => tb.body.rows.find((r: { code: string }) => r.code === code);
    expect(row('1001').closingDr).toBe('45000.00');
    expect(row('1101').closingDr).toBe('98000.00');
    expect(row('1501').closingDr).toBe('18000.00');
    expect(row('3001').closingCr).toBe('120000.00');
    expect(tb.body.totals.debit).toBe(tb.body.totals.credit);
    expect(tb.body.totals.closingDr).toBe(tb.body.totals.closingCr);
    expect(await unbalancedVouchers()).toBe(0);
  });

  it('income and expenditure, balance sheet and cash flow agree with the ledger', async () => {
    const pl = await accountant.get(`/accounting/statements/profit-and-loss?from=${from()}&to=${to()}`);
    expect(pl.body.totalIncome).toBe('5000.00');
    expect(pl.body.totalExpenditure).toBe('14000.00');
    expect(pl.body.surplus).toBe('-9000.00');

    const bs = await accountant.get(`/accounting/statements/balance-sheet?asOf=${to()}`);
    expect(bs.body.balanced).toBe(true);
    expect(bs.body.totalAssets).toBe('161000.00');
    expect(bs.body.currentSurplus).toBe('-9000.00');
    expect(bs.body.totalLiabilitiesAndEquity).toBe('161000.00');

    const cf = await accountant.get(`/accounting/statements/cash-flow?from=${from()}&to=${to()}`);
    expect(cf.body.reconciles).toBe(true);
    expect(cf.body.openingCash).toBe('0.00');
    expect(cf.body.closingCash).toBe('143000.00');
    const section = (c: string) => cf.body.sections.find((s: { category: string }) => s.category === c);
    expect(section('OPERATING').net).toBe('-7000.00');
    expect(section('INVESTING').net).toBe('-20000.00');
    expect(section('FINANCING').net).toBe('170000.00');
  });

  it('day book, general ledger, cash book and bank book', async () => {
    const day = await accountant.get(`/accounting/books/day-book?from=${D('06-01')}&to=${D('06-30')}`);
    expect(day.body.total).toBe(2);
    expect(day.body.totalAmount).toBe('22000.00');
    expect(day.body.data[0].lines.length).toBe(2);

    const cash = await accountant.get(`/accounting/books/ledger?book=CASH&from=${D('05-01')}&to=${to()}`);
    expect(cash.body.opening).toBe('50000.00');
    expect(cash.body.closing).toBe('45000.00');
    expect(cash.body.data.map((e: { balance: string }) => e.balance)).toEqual(['55000.00', '45000.00']);
    expect(cash.body.data[1].counterAccounts[0].code).toBe('1101');

    const bank = await accountant.get(`/accounting/books/ledger?book=BANK&bankAccountId=${bankId}&from=${from()}&to=${to()}`);
    expect(bank.body.closing).toBe('98000.00');
    expect(bank.body.total).toBe(3);

    const gl = await accountant.get(`/accounting/books/ledger?book=ACCOUNT&accountId=${acc['5301']}&from=${from()}&to=${to()}`);
    expect(gl.body.debit).toBe('12000.00');
    const missing = await accountant.get(`/accounting/books/ledger?book=ACCOUNT&from=${from()}&to=${to()}`);
    expect(missing.body.code).toBe('VALIDATION_FAILED');
  });

  it('branch scope applies to every book', async () => {
    const denied = await b2manager.get(`/accounting/statements/trial-balance?from=${from()}&to=${to()}&branchId=${ctx.hoId}`);
    expect(denied.body.code).toBe('FORBIDDEN_BRANCH');
    const own = await b2manager.get(`/accounting/statements/trial-balance?from=${from()}&to=${to()}`);
    expect(own.body.rows).toEqual([]);
    expect(own.body.balanced).toBe(true);
  });
});

describe('bank reconciliation', () => {
  const statement = () => ({
    bankAccountId: bankId,
    fileName: 'statement-june.csv',
    lines: [
      { txnDate: D('04-01'), description: 'Balance brought forward', credit: '100000', balance: '100000' },
      { txnDate: D('06-07'), description: 'Cheque 0001', reference: '0001', debit: '12000', balance: '88000' },
      { txnDate: D('06-30'), description: 'Bank charges', debit: '250', balance: '87750' },
    ],
  });

  it('imports a statement once; a re-import skips the rows already loaded', async () => {
    const imp = await accountant.post('/accounting/bank-statements', statement(), false);
    expect(imp.status).toBe(201);
    expect(imp.body.lineCount).toBe(3);
    const again = await accountant.post('/accounting/bank-statements', statement(), false);
    expect(again.body.code).toBe('BANK_STATEMENT_EMPTY');
    const bad = await accountant.post('/accounting/bank-statements', { ...statement(), lines: [{ txnDate: D('06-30'), description: 'x', debit: '1', credit: '1', balance: null }] }, false);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
  });

  it('auto-matches by amount, direction and nearby date, and reconciles to the statement balance', async () => {
    const auto = await accountant.post('/accounting/bank-reconciliation/auto-match', { bankAccountId: bankId, toleranceDays: 3 }, false);
    expect(auto.body.matched).toBe(2);
    const rec = await accountant.get(`/accounting/bank-reconciliation/statement?bankAccountId=${bankId}&asOf=${D('06-30')}`);
    expect(rec.body.bookBalance).toBe('98000.00');
    expect(rec.body.depositsNotCredited).toBe('10000.00');
    expect(rec.body.bankDebitsNotInBooks).toBe('250.00');
    expect(rec.body.computedBankBalance).toBe('87750.00');
    expect(rec.body.statementBalance).toBe('87750.00');
    expect(rec.body.difference).toBe('0.00');
  });

  it('manual match checks amount and account; lines can be unmatched, ignored and restored', async () => {
    const lines = await accountant.get(`/accounting/bank-statements/lines?bankAccountId=${bankId}`);
    const charges = lines.body.find((l: { description: string }) => l.description === 'Bank charges');
    const cheque = lines.body.find((l: { description: string }) => l.description === 'Cheque 0001');
    expect(cheque.status).toBe('MATCHED');
    const open = await accountant.get(`/accounting/bank-reconciliation/unmatched-entries?bankAccountId=${bankId}`);
    expect(open.body.length).toBe(1); // the contra deposit
    const wrong = await accountant.post('/accounting/bank-reconciliation/matches', { statementLineId: charges.id, ledgerEntryId: open.body[0].id }, false);
    expect(wrong.body.code).toBe('BANK_MATCH_INVALID');

    expect((await accountant.post(`/accounting/bank-statements/lines/${cheque.id}/status`, { action: 'UNMATCH' }, false)).status).toBe(201);
    const entries = await accountant.get(`/accounting/bank-reconciliation/unmatched-entries?bankAccountId=${bankId}`);
    const chequeEntry = entries.body.find((e: { credit: string }) => e.credit === '12000.00');
    expect((await accountant.post('/accounting/bank-reconciliation/matches', { statementLineId: cheque.id, ledgerEntryId: chequeEntry.id }, false)).status).toBe(201);

    expect((await accountant.post(`/accounting/bank-statements/lines/${charges.id}/status`, { action: 'IGNORE' }, false)).status).toBe(201);
    expect((await accountant.post(`/accounting/bank-statements/lines/${charges.id}/status`, { action: 'IGNORE' }, false)).body.code).toBe('BANK_MATCH_INVALID');
    expect((await accountant.post(`/accounting/bank-statements/lines/${charges.id}/status`, { action: 'RESTORE' }, false)).status).toBe(201);
    const denied = await b2manager.post(`/accounting/bank-statements/lines/${charges.id}/status`, { action: 'IGNORE' }, false);
    expect(denied.status).toBe(403);
  });
});

describe('branch day-close', () => {
  it('requires the counted cash to equal the book cash, then blocks postings for the day', async () => {
    await post('RECEIPT', ctx.today, [['1001', 'DR', '1000'], ['4301', 'CR', '1000']], 'Receipt today');
    const sum = await manager.get(`/accounting/day-close/summary?branchId=${ctx.hoId}&date=${ctx.today}`);
    expect(sum.body.cashReceipts).toBe('1000.00');
    const book = sum.body.bookCash;
    expect(book).toBe('46000.00');

    const mismatch = await manager.post('/accounting/day-closes', { branchId: ctx.hoId, businessDate: ctx.today, physicalCash: '45900' }, false);
    expect(mismatch.body.code).toBe('DAY_CLOSE_CASH_MISMATCH');
    expect(mismatch.body.params).toEqual({ book: '46000.00', physical: '45900.00' });
    const other = await b2manager.post('/accounting/day-closes', { branchId: ctx.hoId, businessDate: ctx.today, physicalCash: book }, false);
    expect(other.body.code).toBe('FORBIDDEN_BRANCH');
    const closed = await manager.post('/accounting/day-closes', { branchId: ctx.hoId, businessDate: ctx.today, physicalCash: book }, false);
    expect(closed.status).toBe(201);
    expect(closed.body.status).toBe('CLOSED');
    const twice = await manager.post('/accounting/day-closes', { branchId: ctx.hoId, businessDate: ctx.today, physicalCash: book }, false);
    expect(twice.body.code).toBe('DAY_ALREADY_CLOSED');

    const blocked = await admin.post('/accounting/manual-vouchers', voucher('RECEIPT', ctx.today, [['1001', 'DR', '10'], ['4301', 'CR', '10']]));
    expect(blocked.body.code).toBe('BRANCH_DAY_CLOSED');
    // The database itself refuses, whatever the caller.
    await expect(ctx.prisma.$transaction((tx) => tx.$queryRaw`SELECT cssl_sp_post_voucher(${JSON.stringify({
      voucherType: 'JOURNAL', branchId: ctx.hoId, valueDate: ctx.today, narration: 'direct', eventCode: 'TEST', sourceType: 'TEST', sourceId: randomUUID(),
      sourcePurpose: 'X', createdBy: randomUUID(), lines: [{ accountId: acc['5301'], drCr: 'DR', amount: '1.00' }, { accountId: acc['4301'], drCr: 'CR', amount: '1.00' }],
    })}::jsonb)`)).rejects.toThrow(/CSSL_BRANCH_DAY_CLOSED/);
    // Other branches are not affected.
    const b2 = await admin.post('/accounting/manual-vouchers', voucher('RECEIPT', ctx.today, [['1001', 'DR', '10'], ['4301', 'CR', '10']], 'B2 receipt', b2Id));
    expect(b2.status).toBe(201);

    // Reopening needs society-wide permission.
    const byManager = await manager.post(`/accounting/day-closes/${closed.body.id}/reopen`, { reason: 'Late receipt' }, false);
    expect(byManager.body.code).toBe('FORBIDDEN_BRANCH');
    const reopened = await admin.post(`/accounting/day-closes/${closed.body.id}/reopen`, { reason: 'Late receipt' }, false);
    expect(reopened.body.status).toBe('REOPENED');
    await post('RECEIPT', ctx.today, [['1001', 'DR', '10'], ['4301', 'CR', '10']], 'Late receipt');
    const history = await manager.get(`/accounting/day-closes?from=${ctx.today}&to=${ctx.today}`);
    expect(history.body.length).toBe(1);
  });
});

describe('financial-year closing', () => {
  it('cannot start while periods are open or before the year has ended', async () => {
    const st = await admin.get(`/financial-years/${prevFyId}/closing`);
    expect(st.body.canClose).toBe(false);
    expect(st.body.checks.periodsOpen).toBe(12);
    expect(st.body.checks.surplusAccount.code).toBe('3201');
    const early = await admin.post(`/financial-years/${prevFyId}/closing`, {});
    expect(early.body.code).toBe('FY_PERIODS_OPEN');
    const current = await admin.post(`/financial-years/${curFyId}/closing`, {});
    expect(current.body.code).toBe('FY_NOT_ENDED');
  });

  let preview: { netSurplus: string; voucherCount: number; carriedForward: number; vouchers: { voucherNo: string; lines: { drCr: string; amount: string; account: { code: string } }[] }[] };

  it('the preview runs the real close and rolls it back, giving the same result every time', async () => {
    const fy = await admin.get('/financial-years');
    const periods = fy.body.find((y: { id: string }) => y.id === prevFyId).periods;
    for (const per of periods) expect((await admin.put(`/periods/${per.id}/status`, { status: 'CLOSED' })).status).toBe(200);
    expect((await admin.get(`/financial-years/${prevFyId}/closing`)).body.canClose).toBe(true);

    const p1 = await admin.post(`/financial-years/${prevFyId}/closing/preview`, {}, false);
    const p2 = await admin.post(`/financial-years/${prevFyId}/closing/preview`, {}, false);
    expect(p1.status).toBe(201);
    preview = p1.body;
    expect(withoutIds(p2.body.vouchers)).toEqual(withoutIds(p1.body.vouchers));
    expect(preview.netSurplus).toBe('-9000.00');
    expect(preview.voucherCount).toBe(1);
    const lines = preview.vouchers[0].lines.map((l) => `${l.account.code} ${l.drCr} ${l.amount}`);
    expect(lines).toEqual(['4301 DR 5000', '5301 CR 12000', '5302 CR 2000', '3201 DR 9000']);
    // Nothing was kept.
    expect(await ctx.prisma.voucher.count({ where: { source_type: 'FY_CLOSING' } })).toBe(0);
    expect((await ctx.prisma.financialYear.findUniqueOrThrow({ where: { id: prevFyId } })).status).toBe('OPEN');
    expect(await ctx.prisma.financialYearClosing.count()).toBe(0);
  });

  it('closes through maker-checker exactly as previewed, carries balances forward and blocks further postings', async () => {
    const req = await admin.post(`/financial-years/${prevFyId}/closing`, { remarks: 'Audited accounts' });
    expect(req.status).toBe(201);
    expect(req.body.status).toBe('PENDING');
    const approval = await ctx.prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.body.approvalId } });
    expect(approval.summary).toMatchObject({ netSurplus: '-9000.00', voucherCount: 1 });
    // The checker must hold financialYears.close.
    expect((await accountant.post(`/approvals/${req.body.approvalId}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    expect((await admin2.post(`/approvals/${req.body.approvalId}/decision`, { decision: 'APPROVE' })).status).toBe(200);

    const fy = await ctx.prisma.financialYear.findUniqueOrThrow({ where: { id: prevFyId }, include: { periods: true } });
    expect(fy.status).toBe('CLOSED');
    expect(fy.periods.every((x) => x.status === 'LOCKED')).toBe(true);
    const result = await admin.get(`/financial-years/${prevFyId}/closing/result`);
    expect(withoutIds(result.body.vouchers)).toEqual(withoutIds(preview.vouchers));

    // Income and expenditure are closed into the surplus account; the year's result is still reported.
    const tb = await accountant.get(`/accounting/statements/trial-balance?from=${D('04-01')}&to=${D('03-31', 1)}`);
    expect(tb.body.balanced).toBe(true);
    const row = (code: string) => tb.body.rows.find((r: { code: string }) => r.code === code);
    expect(row('4301').closingCr).toBe('0.00');
    expect(row('5301').closingDr).toBe('0.00');
    expect(row('3201').closingDr).toBe('9000.00');
    const pl = await accountant.get(`/accounting/statements/profit-and-loss?from=${D('04-01')}&to=${D('03-31', 1)}`);
    expect(pl.body.surplus).toBe('-9000.00');
    const bs = await accountant.get(`/accounting/statements/balance-sheet?asOf=${D('03-31', 1)}`);
    expect(bs.body.balanced).toBe(true);
    expect(bs.body.currentSurplus).toBe('0.00');

    const ob = await accountant.get(`/financial-years/${curFyId}/opening-balances`);
    expect(ob.body.mismatches).toBe(0);
    const bal = (code: string) => ob.body.rows.find((r: { code: string }) => r.code === code)?.balance;
    expect(bal('1001')).toBe('45000');
    expect(bal('3201')).toBe('9000');
    expect(bal('4301')).toBeUndefined();

    // Postings into the closed year are refused by the API and by the database.
    const late = await admin.post('/accounting/manual-vouchers', voucher('JOURNAL', D('12-01'), [['5301', 'DR', '10'], ['4301', 'CR', '10']]));
    expect(late.body.code).toBe('FINANCIAL_YEAR_CLOSED');
    await expect(ctx.prisma.$transaction((tx) => tx.$queryRaw`SELECT cssl_sp_post_voucher(${JSON.stringify({
      voucherType: 'JOURNAL', branchId: ctx.hoId, valueDate: D('12-01'), narration: 'direct', eventCode: 'TEST', sourceType: 'TEST', sourceId: randomUUID(),
      sourcePurpose: 'X', createdBy: randomUUID(), lines: [{ accountId: acc['5301'], drCr: 'DR', amount: '1.00' }, { accountId: acc['4301'], drCr: 'CR', amount: '1.00' }],
    })}::jsonb)`)).rejects.toThrow(/CSSL_FINANCIAL_YEAR_CLOSED/);
    const again = await admin.post(`/financial-years/${prevFyId}/closing`, {});
    expect(again.body.code).toBe('FINANCIAL_YEAR_CLOSED');
    // Carried-forward balances are immutable.
    await expect(ctx.prisma.financialYearOpeningBalance.deleteMany({ where: { financial_year_id: curFyId } })).rejects.toThrow(/CSSL_IMMUTABLE_RECORD/);
    expect(await unbalancedVouchers()).toBe(0);
  });

  it('the current year continues from the carried-forward balances', async () => {
    const curStart = D('04-01', 1);
    const tb = await accountant.get(`/accounting/statements/trial-balance?from=${curStart}&to=${ctx.today}`);
    expect(tb.body.balanced).toBe(true);
    const row = (code: string) => tb.body.rows.find((r: { code: string }) => r.code === code);
    expect(row('1001').openingDr).toBe('45000.00');
    expect(row('4301')?.openingCr ?? '0.00').toBe('0.00');
  });
});
