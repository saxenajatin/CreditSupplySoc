import fc from 'fast-check';
import {
  AssetBucket,
  FinancialEngineError,
  LoanMethod,
  LoanOverdueConfig,
  LoanScheduleInput,
  allocateByOrder,
  applyPartPayment,
  classifyAsset,
  computeForeclosureQuote,
  computeLoanOverdue,
  emi,
  generateLoanSchedule,
  sum,
} from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};
const R2 = { mode: 'HALF_UP' as const, unit: '0.01' };
const monthly1 = { frequency: 'MONTHLY' as const, dueDayOfMonth: 1, monthEndRule: 'CLAMP' as const, holidayRule: 'NONE' as const };
const base: LoanScheduleInput = {
  principal: '100000',
  annualRatePercent: '12',
  installmentCount: 12,
  method: 'REDUCING_BALANCE_EMI',
  disbursementDate: '2025-01-01',
  dueDateRule: monthly1,
  periodsPerYear: 12,
  interestComputation: 'PERIODIC_RATE',
  rounding: R2,
};
const f2 = (rows: { principal: { toFixed(n: number): string }; interest: { toFixed(n: number): string }; emi: { toFixed(n: number): string } }) =>
  [rows.principal.toFixed(2), rows.interest.toFixed(2), rows.emi.toFixed(2)];

describe('emi()', () => {
  it('100000 @ 12% for 12 months = 8884.88', () => {
    // r = 0.01; EMI = 100000 x 0.01 x 1.01^12 / (1.01^12 - 1) = 8884.8788678...
    expect(emi('100000', '12', 12, 12).toFixed(2)).toBe('8884.88');
  });
  it('zero rate = P / n', () => {
    expect(emi('12000', '0', 12, 12).toString()).toBe('1000');
  });
  it('validation', () => {
    expect(code(() => emi('0', '12', 12, 12))).toBe('LOAN.INVALID_PRINCIPAL');
    expect(code(() => emi('1', '12', 0, 12))).toBe('LOAN.INVALID_TENURE');
    expect(code(() => emi('1', '-1', 1, 12))).toBe('LOAN.INVALID_RATE');
    expect(code(() => emi('1', '1', 1, 0))).toBe('LOAN.INVALID_PERIODS_PER_YEAR');
  });
});

describe('loan schedule', () => {
  it('reducing EMI: standard amortisation table, last row absorbs paise residue', () => {
    // Row 1: interest 100000 x 1% = 1000.00, principal 7884.88. ... Row 12: opening 8796.88, interest 87.97,
    // principal 8796.88 -> EMI 8884.85 (3 paise less than standard due to per-row interest rounding).
    // Total interest 6618.53 (independently re-computed with a paise-rounded spreadsheet-style loop).
    const s = generateLoanSchedule(base);
    expect(s.installmentAmount.toFixed(2)).toBe('8884.88');
    expect(s.rows).toHaveLength(12);
    expect(s.rows[0].dueDate).toBe('2025-02-01');
    expect(f2(s.rows[0])).toEqual(['7884.88', '1000.00', '8884.88']);
    expect(s.rows[1].interest.toFixed(2)).toBe('921.15');
    expect(s.rows[11].opening.toFixed(2)).toBe('8796.88');
    expect(f2(s.rows[11])).toEqual(['8796.88', '87.97', '8884.85']);
    expect(s.rows[11].closing.toFixed(2)).toBe('0.00');
    expect(s.totalPrincipal.toFixed(2)).toBe('100000.00');
    expect(s.totalInterest.toFixed(2)).toBe('6618.53');
    expect(s.totalPayable.toFixed(2)).toBe('106618.53');
  });
  it('EMI rounded UP to the rupee: 8885, last installment 8883.46', () => {
    const s = generateLoanSchedule({ ...base, emiRounding: { mode: 'UP', unit: '1' } });
    expect(s.installmentAmount.toFixed(2)).toBe('8885.00');
    expect(f2(s.rows[11])).toEqual(['8795.50', '87.96', '8883.46']);
    expect(s.totalPrincipal.toFixed(2)).toBe('100000.00');
    expect(s.totalInterest.toFixed(2)).toBe('6618.46');
  });
  it('flat: 100000 @ 10% flat for 12 months', () => {
    // total interest 10000; EMI 110000/12 = 9166.67; interest/row 833.33; principal 8333.34;
    // last: principal 100000 - 11 x 8333.34 = 8333.26, interest 10000 - 11 x 833.33 = 833.37, EMI 9166.63
    const s = generateLoanSchedule({ ...base, method: 'FLAT', annualRatePercent: '10' });
    expect(s.installmentAmount.toFixed(2)).toBe('9166.67');
    expect(f2(s.rows[0])).toEqual(['8333.34', '833.33', '9166.67']);
    expect(f2(s.rows[11])).toEqual(['8333.26', '833.37', '9166.63']);
    expect(s.totalInterest.toFixed(2)).toBe('10000.00');
    expect(s.totalPrincipal.toFixed(2)).toBe('100000.00');
  });
  it('flat vs reducing: flat costs more for the same nominal rate', () => {
    const flat = generateLoanSchedule({ ...base, method: 'FLAT' });
    const red = generateLoanSchedule(base);
    expect(flat.totalInterest.toFixed(2)).toBe('12000.00');
    expect(flat.totalInterest.gt(red.totalInterest)).toBe(true);
  });
  it('flat with actual days: 12000 x 12% x 365/365 over 2025-01-01..2026-01-01', () => {
    const s = generateLoanSchedule({ ...base, principal: '12000', method: 'FLAT', interestComputation: 'ACTUAL_DAYS', basis: 'ACT_365F' });
    expect(s.totalInterest.toFixed(2)).toBe('1440.00');
  });
  it('equal principal: 12000 @ 12% for 3 months -> 4120, 4080, 4040', () => {
    const s = generateLoanSchedule({ ...base, principal: '12000', installmentCount: 3, method: 'REDUCING_BALANCE_EQUAL_PRINCIPAL' });
    expect(s.rows.map((r) => r.emi.toFixed(2))).toEqual(['4120.00', '4080.00', '4040.00']);
    expect(s.installmentAmount.toFixed(2)).toBe('4120.00');
  });
  it('equal principal residue goes to the last installment: 10000 / 3', () => {
    const s = generateLoanSchedule({ ...base, principal: '10000', installmentCount: 3, method: 'REDUCING_BALANCE_EQUAL_PRINCIPAL', annualRatePercent: '0' });
    expect(s.rows.map((r) => r.principal.toFixed(2))).toEqual(['3333.33', '3333.33', '3333.34']);
  });
  it('actual-days interest (ACT_365F): 31, 28, 31 days', () => {
    // EMI 34002.21 (periodic formula). Row1: 100000 x 12% x 31/365 = 1019.18; Row2: 67016.97 x 12% x 28/365 = 616.92;
    // Row3: 33631.68 x 12% x 31/365 = 342.77, last principal 33631.68 -> EMI 33974.45
    const s = generateLoanSchedule({ ...base, installmentCount: 3, interestComputation: 'ACTUAL_DAYS', basis: 'ACT_365F' });
    expect(s.rows.map((r) => r.interest.toFixed(2))).toEqual(['1019.18', '616.92', '342.77']);
    expect(f2(s.rows[2])).toEqual(['33631.68', '342.77', '33974.45']);
  });
  it('weekly loan on a calendar and daily loan skipping Sundays', () => {
    const cal = { weeklyOffDays: [0], holidays: ['2025-01-14'] };
    const w = generateLoanSchedule({
      ...base,
      principal: '5200',
      installmentCount: 4,
      periodsPerYear: 52,
      dueDateRule: { frequency: 'WEEKLY', collectionWeekdays: [2], holidayRule: 'NEXT' },
      calendar: cal,
    });
    // Tuesdays after 1 Jan 2025: 7, 14 (holiday -> 15), 21, 28
    expect(w.rows.map((r) => r.dueDate)).toEqual(['2025-01-07', '2025-01-15', '2025-01-21', '2025-01-28']);
    expect(w.totalPrincipal.toFixed(2)).toBe('5200.00');
    const d = generateLoanSchedule({ ...base, principal: '1000', installmentCount: 7, periodsPerYear: 365, dueDateRule: { frequency: 'DAILY', nonWorkingDayRule: 'SKIP' }, calendar: cal, firstDueDate: '2025-01-03' });
    expect(d.rows.map((r) => r.dueDate)).toEqual(['2025-01-03', '2025-01-04', '2025-01-06', '2025-01-07', '2025-01-08', '2025-01-09', '2025-01-10']);
  });
  it('validation', () => {
    expect(code(() => generateLoanSchedule({ ...base, method: 'X' as 'FLAT' }))).toBe('LOAN.INVALID_METHOD');
    expect(code(() => generateLoanSchedule({ ...base, interestComputation: 'ACTUAL_DAYS' }))).toBe('LOAN.BASIS_REQUIRED');
    expect(code(() => generateLoanSchedule({ ...base, interestComputation: 'X' as 'ACTUAL_DAYS' }))).toBe('LOAN.INVALID_INTEREST_COMPUTATION');
    expect(code(() => generateLoanSchedule({ ...base, firstDueDate: '2025-01-01' }))).toBe('LOAN.INVALID_FIRST_DUE_DATE');
    expect(code(() => generateLoanSchedule({ ...base, installmentCount: 0 }))).toBe('LOAN.INVALID_TENURE');
  });
});

describe('loan schedule properties', () => {
  it('principal sum == loan amount exactly; balances never negative; last closing == 0; EMI rows equal', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1000_00, max: 10_000_000_00 }),
        fc.integer({ min: 0, max: 3600 }),
        fc.integer({ min: 1, max: 120 }),
        fc.constantFrom<LoanMethod>('FLAT', 'REDUCING_BALANCE_EMI', 'REDUCING_BALANCE_EQUAL_PRINCIPAL'),
        fc.constantFrom('PERIODIC_RATE', 'ACTUAL_DAYS') as fc.Arbitrary<'ACTUAL_DAYS'>,
        fc.constantFrom(
          { mode: 'HALF_UP' as const, unit: '0.01' },
          { mode: 'UP' as const, unit: '1' },
          { mode: 'DOWN' as const, unit: '1' },
          { mode: 'UP' as const, unit: '10' },
        ),
        (paise, bp, n, method, computation, emiRounding) => {
          const principal = (paise / 100).toFixed(2);
          const s = generateLoanSchedule({
            ...base,
            principal,
            annualRatePercent: (bp / 100).toFixed(2),
            installmentCount: n,
            method,
            interestComputation: computation,
            basis: 'ACT_365F',
            emiRounding,
          });
          expect(s.totalPrincipal.toFixed(2)).toBe(principal);
          expect(s.rows.length).toBeLessThanOrEqual(n);
          expect(s.rows[s.rows.length - 1].closing.isZero()).toBe(true);
          for (const r of s.rows) {
            expect(r.opening.gte(0) && r.closing.gte(0) && r.principal.gte(0) && r.interest.gte(0)).toBe(true);
            expect(r.closing.eq(r.opening.minus(r.principal))).toBe(true);
          }
          if (method === 'REDUCING_BALANCE_EMI') {
            // every row except the last pays exactly the standard EMI (unless interest exceeds it)
            s.rows.slice(0, -1).forEach((r) => expect(r.emi.eq(s.installmentAmount) || r.principal.isZero()).toBe(true));
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('part payment', () => {
  const s = generateLoanSchedule(base);
  it('REDUCE_EMI: 20000 after the 3rd EMI -> new EMI 6550.07 for the remaining 9', () => {
    // outstanding after row 3 = 76108.02; new balance 56108.02; EMI(56108.02, 1%, 9) = 6550.0706 -> 6550.07
    const r = applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2025-04-01', amount: '20000', mode: 'REDUCE_EMI' });
    expect(r.outstandingBefore.toFixed(2)).toBe('76108.02');
    expect(r.outstandingAfter.toFixed(2)).toBe('56108.02');
    expect(r.newInstallmentAmount.toFixed(2)).toBe('6550.07');
    expect(r.remainingInstallments).toBe(9);
    expect(r.rows).toHaveLength(12);
    expect(r.rows[3].installmentNo).toBe(4);
    expect(f2(r.rows[11])).toEqual(['6485.22', '64.85', '6550.07']);
    expect(sum(r.rows.map((x) => x.principal)).plus('20000').toFixed(2)).toBe('100000.00');
  });
  it('REDUCE_TENURE: same EMI 8884.88, loan ends after 7 more installments', () => {
    const r = applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2025-04-01', amount: '20000', mode: 'REDUCE_TENURE' });
    expect(r.newInstallmentAmount.toFixed(2)).toBe('8884.88');
    expect(r.remainingInstallments).toBe(7);
    expect(r.rows).toHaveLength(10);
    expect(r.rows[9].dueDate).toBe('2025-11-01');
    expect(f2(r.rows[9])).toEqual(['4899.87', '49.00', '4948.87']);
    expect(sum(r.rows.map((x) => x.principal)).plus('20000').toFixed(2)).toBe('100000.00');
  });
  it('equal principal: both modes', () => {
    const loan = { ...base, principal: '12000', method: 'REDUCING_BALANCE_EQUAL_PRINCIPAL' as const };
    const sch = generateLoanSchedule(loan).rows; // 1000 principal per month
    // After row 2 (paid 1 Mar), outstanding 10000; pay 4000 -> 6000.
    const emiMode = applyPartPayment({ loan, schedule: sch, paymentDate: '2025-03-01', amount: '4000', mode: 'REDUCE_EMI' });
    expect(emiMode.rows[2].principal.toFixed(2)).toBe('600.00'); // 6000 / 10
    expect(emiMode.rows[2].interest.toFixed(2)).toBe('60.00');
    const ten = applyPartPayment({ loan, schedule: sch, paymentDate: '2025-03-01', amount: '4000', mode: 'REDUCE_TENURE' });
    expect(ten.remainingInstallments).toBe(6);
    expect(ten.rows[2].principal.toFixed(2)).toBe('1000.00');
  });
  it('actual-days interest splits the period at the payment date', () => {
    const loan = { ...base, installmentCount: 3, interestComputation: 'ACTUAL_DAYS' as const, basis: 'ACT_365F' as const };
    const sch = generateLoanSchedule(loan).rows;
    // Pay 30000 on 15 Feb. Row 2 interest = 67016.97 x 12% x 14/365 + 37016.97 x 12% x 14/365
    //   = 308.4616 + 170.3795 = 478.8411 -> 478.84
    const r = applyPartPayment({ loan, schedule: sch, paymentDate: '2025-02-15', amount: '30000', mode: 'REDUCE_EMI' });
    expect(r.rows[1].interest.toFixed(2)).toBe('478.84');
    expect(r.rows[1].opening.toFixed(2)).toBe('37016.97');
  });
  it('validation', () => {
    expect(code(() => applyPartPayment({ loan: { ...base, method: 'FLAT' }, schedule: s.rows, paymentDate: '2025-04-01', amount: '1', mode: 'REDUCE_EMI' }))).toBe('LOAN.PART_PAYMENT_UNSUPPORTED');
    expect(code(() => applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2025-04-01', amount: '76108.02', mode: 'REDUCE_EMI' }))).toBe('LOAN.PART_PAYMENT_EXCEEDS_OUTSTANDING');
    expect(code(() => applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2026-02-01', amount: '1', mode: 'REDUCE_EMI' }))).toBe('LOAN.NO_REMAINING_INSTALLMENTS');
    expect(code(() => applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2024-12-01', amount: '1', mode: 'REDUCE_EMI' }))).toBe('LOAN.INVALID_PAYMENT_DATE');
    expect(code(() => applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2025-04-01', amount: '1', mode: 'X' as 'REDUCE_EMI' }))).toBe('LOAN.INVALID_PART_PAYMENT_MODE');
    // before any installment is due, outstanding = full principal
    const early = applyPartPayment({ loan: base, schedule: s.rows, paymentDate: '2025-01-01', amount: '50000', mode: 'REDUCE_EMI' });
    expect(early.outstandingBefore.toFixed(2)).toBe('100000.00');
  });
});

describe('payment allocation', () => {
  it('allocates in the configured order', () => {
    const out = { PENAL: '100', CHARGES: '50', INTEREST: '200', PRINCIPAL: '1000' };
    const a = allocateByOrder('320', out, ['CHARGES', 'PENAL', 'INTEREST', 'PRINCIPAL']);
    expect([a.allocation.CHARGES, a.allocation.PENAL, a.allocation.INTEREST, a.allocation.PRINCIPAL].map((d) => d.toString())).toEqual(['50', '100', '170', '0']);
    const b = allocateByOrder('500', out, ['PRINCIPAL', 'INTEREST']);
    expect(b.allocation.PRINCIPAL.toString()).toBe('500');
    expect(b.allocation.PENAL.toString()).toBe('0');
    const c = allocateByOrder('2000', { INTEREST: '200' }, ['INTEREST', 'PRINCIPAL']);
    expect(c.remaining.toString()).toBe('1800');
    expect(code(() => allocateByOrder('1', out, ['PENAL', 'PENAL']))).toBe('LOAN.INVALID_ALLOCATION_ORDER');
    expect(code(() => allocateByOrder('1', out, ['FEES' as 'PENAL']))).toBe('LOAN.INVALID_ALLOCATION_ORDER');
    expect(code(() => allocateByOrder('1', out, []))).toBe('LOAN.INVALID_ALLOCATION_ORDER');
  });
});

describe('overdue, DPD and penal', () => {
  // 12000 @ 12%, 3 months equal principal: dues 1 Feb (4000+120), 1 Mar (4000+80), 1 Apr (4000+40)
  const loan = { ...base, principal: '12000', installmentCount: 3, method: 'REDUCING_BALANCE_EQUAL_PRINCIPAL' as const };
  const rows = generateLoanSchedule(loan).rows;
  const cfg: LoanOverdueConfig = {
    graceDays: 5,
    penal: { type: 'RATE_ON_OVERDUE_PRINCIPAL', ratePercentPa: '24', basis: 'ACT_365F', accrueFrom: 'DUE_DATE' },
    allocationOrder: ['PENAL', 'INTEREST', 'PRINCIPAL'],
    rounding: R2,
  };

  it('partial payment after grace: penal first, then interest, then principal (oldest first)', () => {
    // Penal per day on 4000 at 24% = 4000 x 0.24 / 365 = 2.630137
    // On 10 Mar: inst1 37 days (97.315068) + inst2 9 days (23.671233) = 120.986301 -> 120.99
    // 4120 paid: penal 120.99, interest 120 + 80, principal 3799.01 to inst1 -> inst1 principal left 200.99
    // As of 20 Mar: inst1 = 97.315068 + 200.99 x 0.24/365 x 10 (1.321578) ; inst2 = 19 days (49.972603)
    //   total 148.609249 -> 148.61; due = 148.61 - 120.99 = 27.62. DPD = 20 Mar - 1 Feb = 47.
    const r = computeLoanOverdue({ schedule: rows, payments: [{ date: '2025-03-10', amount: '4120' }], asOfDate: '2025-03-20', config: cfg });
    expect(r.penalPaid.toFixed(2)).toBe('120.99');
    expect(r.penalAccrued.toFixed(2)).toBe('148.61');
    expect(r.penalDue.toFixed(2)).toBe('27.62');
    expect(r.dpd).toBe(47);
    expect(r.overduePrincipal.toFixed(2)).toBe('4200.99');
    expect(r.overdueInterest.toFixed(2)).toBe('0.00');
    expect(r.installments[0]).toMatchObject({ status: 'PARTIALLY_PAID', daysPastDue: 47 });
    expect(r.installments[0].principalUnpaid.toFixed(2)).toBe('200.99');
    expect(r.installments[0].penalAccrued.toFixed(2)).toBe('98.64');
    expect(r.installments[1]).toMatchObject({ status: 'PARTIALLY_PAID', daysPastDue: 19 });
    expect(r.installments[2].status).toBe('NOT_DUE');
    expect(r.totalPaid.toFixed(2)).toBe('4120.00');
  });

  it('payment within grace attracts no penal; DPD 0 when nothing past due', () => {
    const r = computeLoanOverdue({ schedule: rows, payments: [{ date: '2025-02-05', amount: '4120' }], asOfDate: '2025-02-20', config: cfg });
    expect(r.penalAccrued.toFixed(2)).toBe('0.00');
    expect(r.installments[0]).toMatchObject({ status: 'PAID', settledDate: '2025-02-05' });
    expect(r.dpd).toBe(0);
    // Still in grace: unpaid on 1 Mar evaluated 3 Mar -> no penal yet, DPD 2
    const g = computeLoanOverdue({ schedule: rows, payments: [{ date: '2025-02-05', amount: '4120' }], asOfDate: '2025-03-03', config: cfg });
    expect(g.penalAccrued.toFixed(2)).toBe('0.00');
    expect(g.dpd).toBe(2);
    expect(g.installments[1].status).toBe('UNPAID');
  });

  it('penal from grace end; on overdue installment; flat per installment; none', () => {
    // inst1: 6 Feb -> 20 Mar = 42 days; inst2: 6 Mar -> 20 Mar = 14 days; 56 x 2.630137 = 147.287671 -> 147.29
    const ge = computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-03-20', config: { ...cfg, penal: { ...cfg.penal, accrueFrom: 'GRACE_END' } as LoanOverdueConfig['penal'] } });
    expect(ge.penalAccrued.toFixed(2)).toBe('147.29');
    // 4120 x 24% / 365 x 10 days = 27.0904 -> 27.09
    const inst = computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-02-11', config: { ...cfg, penal: { type: 'RATE_ON_OVERDUE_INSTALLMENT', ratePercentPa: '24', basis: 'ACT_365F', accrueFrom: 'DUE_DATE' } } });
    expect(inst.penalAccrued.toFixed(2)).toBe('27.09');
    const flat = computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-03-20', config: { ...cfg, penal: { type: 'FLAT_PER_INSTALLMENT', amount: '100' } } });
    expect(flat.penalAccrued.toFixed(2)).toBe('200.00');
    const none = computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-03-20', config: { ...cfg, penal: { type: 'NONE' } } });
    expect(none.penalAccrued.toFixed(2)).toBe('0.00');
    expect(none.overduePrincipal.toFixed(2)).toBe('8000.00');
    expect(none.overdueInterest.toFixed(2)).toBe('200.00');
  });

  it('penal stops when the installment is settled late', () => {
    // inst1 paid on 11 Feb (10 days late, beyond grace): penal accrued at payment = 10 x 2.630137 = 26.30, paid first;
    // 4146.30 = 26.30 penal + 120 interest + 4000 principal settles it. Penal stops accruing on settlement.
    const r = computeLoanOverdue({ schedule: rows, payments: [{ date: '2025-02-11', amount: '4146.30' }], asOfDate: '2025-02-25', config: cfg });
    expect(r.penalPaid.toFixed(2)).toBe('26.30');
    expect(r.installments[0].settledDate).toBe('2025-02-11');
    expect(r.penalAccrued.toFixed(2)).toBe('26.30');
    expect(r.penalDue.toFixed(2)).toBe('0.00');
  });

  it('excess payment is held as advance and applied on the next due dates; charges', () => {
    const r = computeLoanOverdue({
      schedule: rows,
      payments: [{ date: '2025-02-01', amount: '10000' }],
      charges: [{ date: '2025-02-10', amount: '500' }],
      asOfDate: '2025-03-01',
      config: { ...cfg, allocationOrder: ['CHARGES', 'PENAL', 'INTEREST', 'PRINCIPAL'] },
    });
    // 10000 - 4120 = 5880 advance; on 1 Mar 4080 applied to inst2 -> 1800 left. Charge 500 unpaid.
    expect(r.installments[0].status).toBe('PAID');
    expect(r.installments[1]).toMatchObject({ status: 'PAID', settledDate: '2025-03-01' });
    expect(r.installments[2].status).toBe('NOT_DUE');
    expect(r.advanceBalance.toFixed(2)).toBe('1800.00');
    expect(r.chargesDue.toFixed(2)).toBe('500.00');
    // A later payment pays the charge first
    const r2 = computeLoanOverdue({
      schedule: rows,
      payments: [{ date: '2025-02-15', amount: '4620' }],
      charges: [{ date: '2025-02-10', amount: '500' }],
      asOfDate: '2025-02-15',
      config: { ...cfg, penal: { type: 'NONE' }, allocationOrder: ['CHARGES', 'INTEREST', 'PRINCIPAL'] },
    });
    expect(r2.chargesPaid.toFixed(2)).toBe('500.00');
    expect(r2.installments[0].status).toBe('PAID');
  });

  it('validation', () => {
    expect(code(() => computeLoanOverdue({ schedule: [], payments: [], asOfDate: '2025-01-01', config: cfg }))).toBe('LOAN.INVALID_SCHEDULE');
    expect(code(() => computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-01-01', config: { ...cfg, graceDays: -1 } }))).toBe('LOAN.INVALID_OVERDUE_CONFIG');
    expect(code(() => computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-01-01', config: { ...cfg, penal: { type: 'X' } as never } }))).toBe('LOAN.INVALID_PENAL');
    expect(code(() => computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-01-01', config: { ...cfg, penal: { type: 'FLAT_PER_INSTALLMENT', amount: '-1' } } }))).toBe('LOAN.INVALID_PENAL');
    expect(code(() => computeLoanOverdue({ schedule: rows, payments: [{ date: '2025-01-01', amount: '0' }], asOfDate: '2025-01-01', config: cfg }))).toBe('LOAN.INVALID_PAYMENT');
  });
});

describe('foreclosure', () => {
  const loan = { ...base, principal: '12000', installmentCount: 3, method: 'REDUCING_BALANCE_EQUAL_PRINCIPAL' as const };
  const rows = generateLoanSchedule(loan).rows;
  const overdue = computeLoanOverdue({
    schedule: rows,
    payments: [{ date: '2025-02-01', amount: '4120' }],
    asOfDate: '2025-03-15',
    config: { graceDays: 5, penal: { type: 'NONE' }, allocationOrder: ['INTEREST', 'PRINCIPAL'], rounding: R2 },
  });
  it('quote on 15 Mar with inst2 unpaid', () => {
    // due principal 4000 + due interest 80; future principal 4000; accrued 4000 x 12% x 14/365 = 18.41
    // charge 2% x 8000 + 100 = 260; GST 18% = 46.80. Total = 8000 + 80 + 18.41 + 260 + 46.80 = 8405.21
    const q = computeForeclosureQuote({
      schedule: rows,
      disbursementDate: '2025-01-01',
      foreclosureDate: '2025-03-15',
      annualRatePercent: '12',
      basis: 'ACT_365F',
      overdue,
      config: { chargePercentOfOutstanding: '2', chargeFlat: '100', taxPercentOnCharge: '18', rounding: R2 },
    });
    expect(q.futurePrincipal.toFixed(2)).toBe('4000.00');
    expect(q.duePrincipal.toFixed(2)).toBe('4000.00');
    expect(q.dueInterest.toFixed(2)).toBe('80.00');
    expect(q.accruedInterest.toFixed(2)).toBe('18.41');
    expect(q.foreclosureCharge.toFixed(2)).toBe('260.00');
    expect(q.taxOnCharge.toFixed(2)).toBe('46.80');
    expect(q.totalPayable.toFixed(2)).toBe('8405.21');
  });
  it('before the first due date, no charges configured', () => {
    // 12000 x 12% x 14/365 = 55.23
    const ov = computeLoanOverdue({ schedule: rows, payments: [], asOfDate: '2025-01-15', config: { graceDays: 0, penal: { type: 'NONE' }, allocationOrder: ['INTEREST', 'PRINCIPAL'], rounding: R2 } });
    const q = computeForeclosureQuote({ schedule: rows, disbursementDate: '2025-01-01', foreclosureDate: '2025-01-15', annualRatePercent: '12', basis: 'ACT_365F', overdue: ov, config: { rounding: R2 } });
    expect(q.accruedInterest.toFixed(2)).toBe('55.23');
    expect(q.totalPayable.toFixed(2)).toBe('12055.23');
  });
  it('rejects an overdue computed on another date', () => {
    expect(code(() => computeForeclosureQuote({ schedule: rows, disbursementDate: '2025-01-01', foreclosureDate: '2025-03-16', annualRatePercent: '12', basis: 'ACT_365F', overdue, config: { rounding: R2 } }))).toBe(
      'LOAN.FORECLOSURE_OVERDUE_DATE_MISMATCH',
    );
  });
});

describe('asset classification', () => {
  const buckets: AssetBucket[] = [
    { code: 'SUB_STANDARD', minDpd: 91 },
    { code: 'STANDARD', minDpd: 0 },
    { code: 'DOUBTFUL', minDpd: 456 },
    { code: 'LOSS', minDpd: 1000 },
  ];
  it('picks the highest qualifying bucket', () => {
    expect(classifyAsset(0, buckets)).toBe('STANDARD');
    expect(classifyAsset(90, buckets)).toBe('STANDARD');
    expect(classifyAsset(91, buckets)).toBe('SUB_STANDARD');
    expect(classifyAsset(456, buckets)).toBe('DOUBTFUL');
    expect(classifyAsset(5000, buckets)).toBe('LOSS');
  });
  it('validation', () => {
    expect(code(() => classifyAsset(10, [{ code: 'X', minDpd: 30 }]))).toBe('LOAN.NO_ASSET_BUCKET');
    expect(code(() => classifyAsset(10, []))).toBe('LOAN.NO_ASSET_BUCKET');
    expect(code(() => classifyAsset(-1, buckets))).toBe('LOAN.INVALID_DPD');
    expect(code(() => classifyAsset(1, [{ code: 'X', minDpd: -1 }]))).toBe('LOAN.INVALID_ASSET_BUCKET');
  });
});
