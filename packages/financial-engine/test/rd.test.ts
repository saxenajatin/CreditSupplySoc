import fc from 'fast-check';
import {
  BusinessCalendar,
  DueDateRule,
  FinancialEngineError,
  LateFeeRule,
  RdPaymentPolicy,
  RdScheduleInput,
  applyRdPayments,
  assessRdDefault,
  compareDates,
  computeLateFee,
  computeRdInterest,
  computeRdPrematureClosure,
  deriveRdMaturityDate,
  generateDueDates,
  generateRdSchedule,
  projectRdMaturity,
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
const dates = (input: RdScheduleInput) => generateRdSchedule(input).map((r) => r.dueDate);

// Sunday weekly off; 2025-03-14 (Friday) holiday; 2025-03-17 (Monday) holiday for the weekly test.
const cal: BusinessCalendar = { weeklyOffDays: [0], holidays: ['2025-03-14'] };

describe('RD schedule - DAILY', () => {
  const base = { startDate: '2025-03-12', installmentCount: 6, installmentAmount: '100', calendar: cal };
  it('SKIP: holidays and Sundays are not due dates', () => {
    expect(dates({ ...base, rule: { frequency: 'DAILY', nonWorkingDayRule: 'SKIP' } })).toEqual([
      '2025-03-12', '2025-03-13', '2025-03-15', '2025-03-17', '2025-03-18', '2025-03-19',
    ]);
  });
  it('NEXT / PREVIOUS move the installment (dates may repeat)', () => {
    const next = generateRdSchedule({ ...base, rule: { frequency: 'DAILY', nonWorkingDayRule: 'NEXT' } });
    expect(next.map((r) => r.dueDate)).toEqual(['2025-03-12', '2025-03-13', '2025-03-15', '2025-03-15', '2025-03-17', '2025-03-17']);
    expect(next[2].scheduledDate).toBe('2025-03-14');
    expect(dates({ ...base, rule: { frequency: 'DAILY', nonWorkingDayRule: 'PREVIOUS' } })).toEqual([
      '2025-03-12', '2025-03-13', '2025-03-13', '2025-03-15', '2025-03-15', '2025-03-17',
    ]);
    expect(dates({ ...base, rule: { frequency: 'DAILY', nonWorkingDayRule: 'NONE' } })[2]).toBe('2025-03-14');
  });
  it('without a calendar every day is a due date', () => {
    expect(dates({ ...base, calendar: undefined, rule: { frequency: 'DAILY', nonWorkingDayRule: 'SKIP' } })[5]).toBe('2025-03-17');
  });
});

describe('RD schedule - WEEKLY', () => {
  const wcal: BusinessCalendar = { weeklyOffDays: [0], holidays: ['2025-03-17'] };
  const base = { startDate: '2025-03-12', installmentCount: 4, installmentAmount: '500', calendar: wcal };
  it('multiple collection weekdays (Mon + Thu)', () => {
    expect(dates({ ...base, calendar: undefined, rule: { frequency: 'WEEKLY', collectionWeekdays: [1, 4], holidayRule: 'NONE' } })).toEqual([
      '2025-03-13', '2025-03-17', '2025-03-20', '2025-03-24',
    ]);
  });
  it('holiday on a collection day: SKIP vs NEXT', () => {
    expect(dates({ ...base, rule: { frequency: 'WEEKLY', collectionWeekdays: [1, 4], holidayRule: 'SKIP' } })).toEqual([
      '2025-03-13', '2025-03-20', '2025-03-24', '2025-03-27',
    ]);
    expect(dates({ ...base, rule: { frequency: 'WEEKLY', collectionWeekdays: [1, 4], holidayRule: 'NEXT' } })).toEqual([
      '2025-03-13', '2025-03-18', '2025-03-20', '2025-03-24',
    ]);
  });
  it('validates weekdays', () => {
    expect(code(() => generateRdSchedule({ ...base, rule: { frequency: 'WEEKLY', collectionWeekdays: [], holidayRule: 'NONE' } }))).toBe('SCHEDULE.INVALID_WEEKDAYS');
    expect(code(() => generateRdSchedule({ ...base, rule: { frequency: 'WEEKLY', collectionWeekdays: [7], holidayRule: 'NONE' } }))).toBe('SCHEDULE.INVALID_WEEKDAYS');
    expect(code(() => generateRdSchedule({ ...base, rule: { frequency: 'WEEKLY', collectionWeekdays: [1], holidayRule: 'BAD' as 'NONE' } }))).toBe('SCHEDULE.INVALID_RULE');
    // Collection only on Sunday, which is a weekly off -> no eligible date
    expect(code(() => generateRdSchedule({ ...base, rule: { frequency: 'WEEKLY', collectionWeekdays: [0], holidayRule: 'SKIP' } }))).toBe('SCHEDULE.NO_WORKING_DAY');
  });
});

describe('RD schedule - MONTHLY', () => {
  const m = (start: string, dueDayOfMonth: number, monthEndRule: 'CLAMP' | 'NEXT_MONTH_FIRST', n = 4, calendar?: BusinessCalendar, holidayRule: 'NONE' | 'NEXT' = 'NONE') =>
    dates({ startDate: start, installmentCount: n, installmentAmount: '1000', calendar, rule: { frequency: 'MONTHLY', dueDayOfMonth, monthEndRule, holidayRule } });
  it('31st with CLAMP in a leap year', () => {
    expect(m('2024-01-31', 31, 'CLAMP')).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
  });
  it('31st with CLAMP in a non-leap year', () => {
    expect(m('2023-01-31', 31, 'CLAMP', 2)).toEqual(['2023-01-31', '2023-02-28']);
  });
  it('31st with NEXT_MONTH_FIRST', () => {
    expect(m('2024-01-31', 31, 'NEXT_MONTH_FIRST')).toEqual(['2024-01-31', '2024-03-01', '2024-03-31', '2024-05-01']);
    expect(m('2023-01-29', 29, 'NEXT_MONTH_FIRST', 2)).toEqual(['2023-01-29', '2023-03-01']);
    expect(m('2024-01-29', 29, 'NEXT_MONTH_FIRST', 2)).toEqual(['2024-01-29', '2024-02-29']);
  });
  it('first due date is the first due day on/after start, across year end', () => {
    expect(m('2025-01-15', 10, 'CLAMP', 2)).toEqual(['2025-02-10', '2025-03-10']);
    expect(m('2025-11-10', 10, 'CLAMP', 3)).toEqual(['2025-11-10', '2025-12-10', '2026-01-10']);
  });
  it('holiday adjustment (2025-08-10 is a Sunday)', () => {
    expect(m('2025-08-01', 10, 'CLAMP', 2, cal, 'NEXT')).toEqual(['2025-08-11', '2025-09-10']);
  });
  it('validation', () => {
    expect(code(() => m('2025-01-01', 32, 'CLAMP'))).toBe('SCHEDULE.INVALID_DUE_DAY');
    expect(code(() => m('2025-01-01', 0, 'CLAMP'))).toBe('SCHEDULE.INVALID_DUE_DAY');
    expect(code(() => m('2025-01-01', 5, 'X' as 'CLAMP'))).toBe('SCHEDULE.INVALID_RULE');
    expect(code(() => generateRdSchedule({ startDate: '2025-01-01', installmentCount: 0, installmentAmount: '1', rule: { frequency: 'DAILY', nonWorkingDayRule: 'SKIP' } }))).toBe('RD.INVALID_SCHEDULE');
    expect(code(() => generateRdSchedule({ startDate: '2025-01-01', installmentCount: 1, installmentAmount: '0', rule: { frequency: 'DAILY', nonWorkingDayRule: 'SKIP' } }))).toBe('RD.INVALID_SCHEDULE');
    expect(code(() => generateDueDates('2025-01-01', 1, { frequency: 'YEARLY' } as unknown as DueDateRule))).toBe('SCHEDULE.INVALID_FREQUENCY');
    expect(code(() => generateDueDates('2025-01-01', 0, { frequency: 'DAILY', nonWorkingDayRule: 'SKIP' }))).toBe('SCHEDULE.INVALID_COUNT');
  });
  it('fortnightly', () => {
    expect(generateDueDates('2025-03-01', 3, { frequency: 'FORTNIGHTLY', holidayRule: 'NEXT' }, cal).map((d) => d.dueDate)).toEqual([
      '2025-03-01', '2025-03-15', '2025-03-29',
    ]);
  });
});

describe('RD maturity date', () => {
  const input: RdScheduleInput = { startDate: '2025-01-10', installmentCount: 12, installmentAmount: '1000', rule: { frequency: 'MONTHLY', dueDayOfMonth: 10, monthEndRule: 'CLAMP', holidayRule: 'NONE' } };
  it('one period after last due / last due date / holiday adjusted', () => {
    expect(deriveRdMaturityDate(input, { rule: 'ONE_PERIOD_AFTER_LAST_DUE' })).toBe('2026-01-10');
    expect(deriveRdMaturityDate(input, { rule: 'LAST_DUE_DATE' })).toBe('2025-12-10');
    // 2026-01-10 is a Saturday
    expect(deriveRdMaturityDate({ ...input, calendar: { weeklyOffDays: [0, 6], holidays: [] } }, { rule: 'ONE_PERIOD_AFTER_LAST_DUE', holidayRule: 'NEXT' })).toBe('2026-01-12');
    expect(code(() => deriveRdMaturityDate({ ...input, installmentCount: 0 }, { rule: 'LAST_DUE_DATE' }))).toBe('RD.INVALID_SCHEDULE');
    expect(code(() => deriveRdMaturityDate(input, { rule: 'X' as 'LAST_DUE_DATE' }))).toBe('RD.INVALID_MATURITY_RULE');
  });
});

describe('late fee rules', () => {
  const lf = (rule: LateFeeRule, paid: string) => computeLateFee('1000', '2025-01-10', paid, rule, R2).toFixed(2);
  it('NONE and FLAT with grace', () => {
    expect(lf({ type: 'NONE' }, '2025-05-01')).toBe('0.00');
    expect(lf({ type: 'FLAT_PER_INSTALLMENT', amount: '50', graceDays: 3 }, '2025-01-13')).toBe('0.00');
    expect(lf({ type: 'FLAT_PER_INSTALLMENT', amount: '50', graceDays: 3 }, '2025-01-14')).toBe('50.00');
  });
  it('PERCENT with cap', () => {
    expect(lf({ type: 'PERCENT_OF_INSTALLMENT', percent: '2', graceDays: 0 }, '2025-01-11')).toBe('20.00');
    expect(lf({ type: 'PERCENT_OF_INSTALLMENT', percent: '2', graceDays: 0, maxAmount: '15' }, '2025-01-11')).toBe('15.00');
  });
  it('PER_DAY from due date vs from grace end', () => {
    // delay 10 days, grace 5: DUE_DATE -> 10 x 2 = 20; GRACE_END -> 5 x 2 = 10
    expect(lf({ type: 'PER_DAY', amountPerDay: '2', graceDays: 5, countFrom: 'DUE_DATE' }, '2025-01-20')).toBe('20.00');
    expect(lf({ type: 'PER_DAY', amountPerDay: '2', graceDays: 5, countFrom: 'GRACE_END' }, '2025-01-20')).toBe('10.00');
    expect(lf({ type: 'PER_DAY', amountPerDay: '2', graceDays: 5, countFrom: 'DUE_DATE', maxAmount: '12' }, '2025-01-20')).toBe('12.00');
  });
  it('PER_HUNDRED_PER_MONTH completed vs started months', () => {
    // due 10 Jan, paid 15 Mar: 2 complete months (+5 days). Rs 1.50 per Rs 100 per month on Rs 1000 = 15/month.
    const r = { type: 'PER_HUNDRED_PER_MONTH' as const, amountPerHundred: '1.5', graceDays: 5, countFrom: 'DUE_DATE' as const };
    expect(lf({ ...r, monthCounting: 'COMPLETED' }, '2025-03-15')).toBe('30.00');
    expect(lf({ ...r, monthCounting: 'STARTED' }, '2025-03-15')).toBe('45.00');
    // from grace end (15 Jan) to 15 Mar = exactly 2 months
    expect(lf({ ...r, monthCounting: 'STARTED', countFrom: 'GRACE_END' }, '2025-03-15')).toBe('30.00');
  });
  it('invalid rule', () => {
    expect(code(() => lf({ type: 'BOGUS', graceDays: 0 } as unknown as LateFeeRule, '2025-02-01'))).toBe('RD.INVALID_LATE_FEE');
    expect(code(() => lf({ type: 'FLAT_PER_INSTALLMENT', amount: '1', graceDays: -1 }, '2025-02-01'))).toBe('RD.INVALID_LATE_FEE');
  });
});

describe('RD payment application', () => {
  const schedule = generateRdSchedule({ startDate: '2025-01-10', installmentCount: 6, installmentAmount: '1000', rule: { frequency: 'MONTHLY', dueDayOfMonth: 10, monthEndRule: 'CLAMP', holidayRule: 'NONE' } });
  const policy: RdPaymentPolicy = {
    allowAdvance: true,
    maxAdvanceInstallments: 2,
    allowPartial: true,
    graceDays: 5,
    lateFee: { type: 'PER_HUNDRED_PER_MONTH', amountPerHundred: '1.5', graceDays: 5, countFrom: 'DUE_DATE', monthCounting: 'STARTED' },
    lateFeeRounding: R2,
  };

  it('partial, late and advance payments with late fees', () => {
    const res = applyRdPayments(
      schedule,
      [
        { date: '2025-04-25', amount: '2500' },
        { date: '2025-01-10', amount: '1000' },
        { date: '2025-02-20', amount: '1500' },
        { date: '2025-07-01', amount: '999' }, // after asOf -> ignored
      ],
      '2025-06-20',
      policy,
    );
    const s = res.installments;
    // Jan: on time. Feb: paid 20 Feb (10 days late, 1 started month -> 15.00).
    expect(s[0]).toMatchObject({ status: 'PAID', paidDate: '2025-01-10', delayDays: 0 });
    expect(s[0].lateFee.toFixed(2)).toBe('0.00');
    expect(s[1]).toMatchObject({ status: 'PAID', paidDate: '2025-02-20', delayDays: 10 });
    expect(s[1].lateFee.toFixed(2)).toBe('15.00');
    // Mar: 500 in advance on 20 Feb, completed 25 Apr (46 days: 1 month + 15 days -> 2 started months -> 30.00)
    expect(s[2]).toMatchObject({ status: 'PAID', paidDate: '2025-04-25', paidInAdvance: true, delayDays: 46 });
    expect(s[2].lateFee.toFixed(2)).toBe('30.00');
    // Apr: paid 25 Apr (15 days late -> 15.00). May: paid in advance on 25 Apr.
    expect(s[3].lateFee.toFixed(2)).toBe('15.00');
    expect(s[4]).toMatchObject({ status: 'PAID', paidInAdvance: true, delayDays: 0 });
    // Jun: unpaid as of 20 Jun (10 days > grace 5) -> OVERDUE with 15.00 accrued fee
    expect(s[5]).toMatchObject({ status: 'OVERDUE', isOverdue: true, delayDays: 10, paidDate: null });
    expect(s[5].lateFee.toFixed(2)).toBe('15.00');
    expect(res.totalPaid.toFixed(2)).toBe('5000.00');
    expect(res.totalLateFee.toFixed(2)).toBe('75.00');
    expect(res.excessAmount.toFixed(2)).toBe('0.00');
    expect(res.advanceInstallmentCount).toBe(0);
    expect(res.appliedPayments.map((p) => [p.date, p.amount.toFixed(0)])).toEqual([
      ['2025-01-10', '1000'],
      ['2025-02-20', '1500'],
      ['2025-04-25', '2500'],
    ]);
  });

  it('DUE, UPCOMING, PARTIAL statuses and advance count', () => {
    const due = applyRdPayments(schedule, [], '2025-01-12', policy);
    expect(due.installments[0].status).toBe('DUE');
    expect(due.installments[1].status).toBe('UPCOMING');
    const partial = applyRdPayments(schedule, [{ date: '2025-01-10', amount: '400' }], '2025-01-20', policy);
    expect(partial.installments[0]).toMatchObject({ status: 'PARTIAL', isOverdue: true });
    expect(partial.installments[0].balance.toFixed(0)).toBe('600');
    const adv = applyRdPayments(schedule, [{ date: '2025-01-10', amount: '2500' }], '2025-01-10', policy);
    expect(adv.advanceInstallmentCount).toBe(2);
    expect(adv.installments[2].status).toBe('PARTIAL');
  });

  it('rejections: advance not allowed, advance limit, partial not allowed, schedule complete', () => {
    const noAdv = applyRdPayments(schedule, [{ date: '2025-01-10', amount: '3000' }], '2025-01-10', { ...policy, allowAdvance: false });
    expect(noAdv.rejected).toEqual([expect.objectContaining({ reason: 'ADVANCE_NOT_ALLOWED', paymentIndex: 0 })]);
    expect(noAdv.excessAmount.toFixed(0)).toBe('2000');

    const limit = applyRdPayments(schedule, [{ date: '2025-01-10', amount: '3000' }], '2025-01-10', { ...policy, maxAdvanceInstallments: 1 });
    expect(limit.rejected[0].reason).toBe('ADVANCE_LIMIT_EXCEEDED');
    expect(limit.rejected[0].amount.toFixed(0)).toBe('1000');

    const noPartial = applyRdPayments(schedule, [{ date: '2025-01-10', amount: '1500' }], '2025-01-10', { ...policy, allowPartial: false });
    expect(noPartial.rejected[0].reason).toBe('PARTIAL_NOT_ALLOWED');
    expect(noPartial.rejected[0].amount.toFixed(0)).toBe('500');

    const complete = applyRdPayments(schedule, [{ date: '2025-06-10', amount: '7000' }], '2025-06-30', { ...policy, maxAdvanceInstallments: undefined });
    expect(complete.rejected[0]).toMatchObject({ reason: 'SCHEDULE_COMPLETE' });
    expect(complete.rejected[0].amount.toFixed(0)).toBe('1000');
  });

  it('validation', () => {
    expect(code(() => applyRdPayments([], [], '2025-01-01', policy))).toBe('RD.INVALID_SCHEDULE');
    expect(code(() => applyRdPayments(schedule, [{ date: '2025-01-10', amount: '0' }], '2025-01-10', policy))).toBe('RD.INVALID_PAYMENT');
    expect(code(() => applyRdPayments(schedule, [], '2025-01-10', { ...policy, graceDays: -1 }))).toBe('RD.INVALID_POLICY');
    expect(code(() => applyRdPayments(schedule, [], '2025-01-10', { ...policy, maxAdvanceInstallments: -1 }))).toBe('RD.INVALID_POLICY');
  });

  it('missed installments and default assessment', () => {
    // Jan on time; the 20 Apr payment settles the OLDEST unpaid (Feb) late; Mar & Apr unpaid as of 1 May.
    const res = applyRdPayments(schedule, [{ date: '2025-01-10', amount: '1000' }, { date: '2025-04-20', amount: '1000' }], '2025-05-01', policy);
    const cfg = { graceDays: 5, missedThreshold: 3, thresholdMode: 'TOTAL' as const, countLatePaidAsMissed: false };
    expect(assessRdDefault(res, '2025-05-01', cfg)).toEqual({
      missedCount: 2,
      currentConsecutiveMissed: 2,
      maxConsecutiveMissed: 2,
      isDefault: false,
      missedInstallmentNos: [3, 4],
    });
    expect(assessRdDefault(res, '2025-05-01', { ...cfg, thresholdMode: 'CONSECUTIVE', missedThreshold: 2 }).isDefault).toBe(true);
    const strict = assessRdDefault(res, '2025-05-01', { ...cfg, countLatePaidAsMissed: true });
    expect(strict.missedInstallmentNos).toEqual([2, 3, 4]);
    expect(strict.isDefault).toBe(true);
    expect(code(() => assessRdDefault(res, '2025-05-01', { ...cfg, missedThreshold: 0 }))).toBe('RD.INVALID_DEFAULT_CONFIG');
    // A run broken by an on-time payment resets currentConsecutiveMissed
    const res2 = applyRdPayments(schedule, [{ date: '2025-02-10', amount: '2000' }], '2025-03-20', policy);
    const st2 = assessRdDefault(res2, '2025-03-20', { ...cfg, countLatePaidAsMissed: true });
    expect(st2).toMatchObject({ missedInstallmentNos: [1, 3], currentConsecutiveMissed: 1, maxConsecutiveMissed: 1 });
  });
});

describe('RD interest and maturity', () => {
  const input: RdScheduleInput = { startDate: '2025-01-10', installmentCount: 12, installmentAmount: '1000', rule: { frequency: 'MONTHLY', dueDayOfMonth: 10, monthEndRule: 'CLAMP', holidayRule: 'NONE' } };
  const schedule = generateRdSchedule(input);
  const maturity = deriveRdMaturityDate(input, { rule: 'ONE_PERIOD_AFTER_LAST_DUE' }); // 2026-01-10

  it('simple running balance @ 6%, 30/360: classic P x n(n+1)/2 x r/1200 = 1000 x 78 x 6/1200 = 390', () => {
    const r = projectRdMaturity(schedule, maturity, { annualRatePercent: '6', method: 'SIMPLE_RUNNING_BALANCE', basis: '30_360', rounding: R2 });
    expect(r.interest.toFixed(2)).toBe('390.00');
    expect(r.maturityAmount.toFixed(2)).toBe('12390.00');
  });

  it('Indian bank RD formula: 1000/month x 12 @ 7.5% quarterly = 12495.69', () => {
    // Published formula: M = sum_{k=1..12} 1000 x (1 + 0.075/4)^(k/3) = 12495.6918... (bank calculators show ~12,496).
    // FRACTIONAL_COMPOUND reproduces it exactly because each deposit's remaining term is whole months.
    const r = projectRdMaturity(schedule, maturity, {
      annualRatePercent: '7.5',
      method: 'COMPOUND_RUNNING_BALANCE',
      compoundingFrequency: 'QUARTERLY',
      basis: 'ACT_365F',
      brokenPeriod: 'FRACTIONAL_COMPOUND',
      rounding: R2,
    });
    expect(r.interest.toFixed(2)).toBe('495.69');
    expect(r.maturityAmount.toFixed(2)).toBe('12495.69');
  });

  it('same RD with SIMPLE broken periods = 496.64', () => {
    // Per deposit: whole quarters compounded at 1.875%, the remaining days simple at 7.5% x days/365, e.g.
    //   10 Oct deposit: exactly 1 quarter -> 18.75; 10 Dec deposit: 31 days -> 1000 x 0.075 x 31/365 = 6.369863;
    //   10 Jan deposit: 4 quarters -> 1000 x (1.01875^4 - 1) = 77.135866. Sum of all 12 = 496.644250 (checked in doubles).
    const r = projectRdMaturity(schedule, maturity, { annualRatePercent: '7.5', method: 'COMPOUND_RUNNING_BALANCE', compoundingFrequency: 'QUARTERLY', basis: 'ACT_365F', rounding: R2 });
    expect(r.perDeposit[9].interest.toFixed(6)).toBe('18.750000');
    expect(r.perDeposit[11].interest.toFixed(6)).toBe('6.369863');
    expect(r.perDeposit[0].interest.toFixed(6)).toBe('77.135866');
    expect(r.interest.toFixed(2)).toBe('496.64');
  });

  it('actual maturity uses actual payment dates', () => {
    // Two deposits of 1000: 10 Jan and 10 Jul 2025 to 10 Jan 2026 @ 6% simple 30/360: 60 + 30 = 90
    const r = computeRdInterest(
      [{ date: '2025-01-10', amount: '1000' }, { date: '2025-07-10', amount: '1000' }],
      '2026-01-10',
      { annualRatePercent: '6', method: 'SIMPLE_RUNNING_BALANCE', basis: '30_360', rounding: R2 },
    );
    expect(r.interest.toFixed(2)).toBe('90.00');
  });

  it('validation', () => {
    const t = { annualRatePercent: '6', method: 'COMPOUND_RUNNING_BALANCE' as const, basis: 'ACT_365F' as const, rounding: R2 };
    expect(code(() => computeRdInterest([], '2026-01-10', t))).toBe('RD.COMPOUNDING_FREQUENCY_REQUIRED');
    expect(code(() => computeRdInterest([], '2026-01-10', { ...t, method: 'X' as 'SIMPLE_RUNNING_BALANCE' }))).toBe('RD.INVALID_INTEREST_METHOD');
    expect(code(() => computeRdInterest([{ date: '2026-02-01', amount: '1' }], '2026-01-10', { ...t, method: 'SIMPLE_RUNNING_BALANCE' }))).toBe('RD.DEPOSIT_AFTER_MATURITY');
  });
});

describe('RD premature closure', () => {
  // 6 deposits of 1000 on the 10th Jan..Jun 2025, closed 10 Jul 2025. Contracted 7.5% simple, 30/360.
  // Remaining months per deposit: 6,5,4,3,2,1 = 21 deposit-months.
  const deposits = ['01', '02', '03', '04', '05', '06'].map((m) => ({ date: `2025-${m}-10`, amount: '1000' }));
  const base = {
    openingDate: '2025-01-10',
    closureDate: '2025-07-10',
    deposits,
    terms: { annualRatePercent: '7.5', method: 'SIMPLE_RUNNING_BALANCE' as const, basis: '30_360' as const, rounding: R2 },
    penaltyRounding: R2,
  };
  it('rate reduced by 1 point + 1% penalty on deposits', () => {
    // interest = 1000 x 21/12 x 6.5% = 113.75; penalty = 1% x 6000 = 60; payable = 6000 + 113.75 - 60 = 6053.75
    const r = computeRdPrematureClosure({ ...base, config: { lockInMonths: 3, rateReductionPercent: '1', penaltyPercent: '1' } });
    expect(r.allowed).toBe(true);
    expect(r.applicableRatePercent.toString()).toBe('6.5');
    expect(r.interest.toFixed(2)).toBe('113.75');
    expect(r.penalty.toFixed(2)).toBe('60.00');
    expect(r.payable.toFixed(2)).toBe('6053.75');
  });
  it('explicit premature rate; penalty on deposits + interest', () => {
    // 1000 x 21/12 x 5% = 87.50; penalty 1% x 6087.50 = 60.875 -> 60.88
    const r = computeRdPrematureClosure({ ...base, config: { prematureRatePercent: '5', penaltyPercent: '1', penaltyBase: 'DEPOSITS_PLUS_INTEREST' } });
    expect(r.interest.toFixed(2)).toBe('87.50');
    expect(r.penalty.toFixed(2)).toBe('60.88');
  });
  it('lock-in not completed, no-interest window, reduction floored at 0, no penalty config', () => {
    const locked = computeRdPrematureClosure({ ...base, closureDate: '2025-03-01', deposits: deposits.slice(0, 2), config: { lockInMonths: 3 } });
    expect(locked).toMatchObject({ allowed: false, reasonCode: 'RD.LOCK_IN_NOT_COMPLETED' });
    expect(computeRdPrematureClosure({ ...base, config: { lockInDays: 365 } }).allowed).toBe(false);
    const noInt = computeRdPrematureClosure({ ...base, config: { noInterestIfBeforeMonths: 12 } });
    expect(noInt.interest.toFixed(2)).toBe('0.00');
    expect(noInt.payable.toFixed(2)).toBe('6000.00');
    expect(computeRdPrematureClosure({ ...base, config: { noInterestIfBeforeDays: 365 } }).interest.isZero()).toBe(true);
    expect(computeRdPrematureClosure({ ...base, config: { rateReductionPercent: '10' } }).applicableRatePercent.toString()).toBe('0');
    // no config at all -> contracted rate: 1000 x 21/12 x 7.5% = 131.25
    expect(computeRdPrematureClosure({ ...base, config: {} }).interest.toFixed(2)).toBe('131.25');
  });
  it('validation', () => {
    expect(code(() => computeRdPrematureClosure({ ...base, config: { prematureRatePercent: '5', rateReductionPercent: '1' } }))).toBe('RD.INVALID_PREMATURE_CONFIG');
    expect(code(() => computeRdPrematureClosure({ ...base, closureDate: '2024-12-01', config: {} }))).toBe('RD.INVALID_CLOSURE_DATE');
    expect(code(() => computeRdPrematureClosure({ ...base, config: { lockInDays: -1 } }))).toBe('RD.INVALID_PREMATURE_CONFIG');
  });
});

describe('RD schedule properties', () => {
  const ruleArb: fc.Arbitrary<{ rule: DueDateRule; strict: boolean }> = fc.oneof(
    fc.record({ rule: fc.constant<DueDateRule>({ frequency: 'DAILY', nonWorkingDayRule: 'SKIP' }), strict: fc.constant(true) }),
    fc.record({
      rule: fc.constantFrom<'NEXT' | 'PREVIOUS'>('NEXT', 'PREVIOUS').map((r): DueDateRule => ({ frequency: 'DAILY', nonWorkingDayRule: r })),
      strict: fc.constant(false),
    }),
    fc.record({
      rule: fc
        .uniqueArray(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 3 })
        .map((d): DueDateRule => ({ frequency: 'WEEKLY', collectionWeekdays: d, holidayRule: 'SKIP' })),
      strict: fc.constant(true),
    }),
    fc.record({
      rule: fc
        .tuple(fc.integer({ min: 1, max: 31 }), fc.constantFrom<'CLAMP' | 'NEXT_MONTH_FIRST'>('CLAMP', 'NEXT_MONTH_FIRST'))
        .map(([d, m]): DueDateRule => ({ frequency: 'MONTHLY', dueDayOfMonth: d, monthEndRule: m, holidayRule: 'NONE' })),
      strict: fc.constant(true),
    }),
  );
  it('length == installmentCount; dates strictly increasing (non-decreasing when holidays shift installments)', () => {
    const holidays = ['2025-03-14', '2025-08-15', '2025-10-02', '2026-01-26'];
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 700 }),
        fc.integer({ min: 1, max: 120 }),
        ruleArb,
        (offset, n, { rule, strict }) => {
          const start = new Date(Date.UTC(2025, 0, 1 + offset)).toISOString().slice(0, 10);
          const s = generateRdSchedule({ startDate: start, installmentCount: n, installmentAmount: '100', rule, calendar: { weeklyOffDays: [0], holidays } });
          expect(s).toHaveLength(n);
          expect(compareDates(s[0].dueDate, start) >= 0 || rule.frequency === 'DAILY').toBe(true);
          for (let i = 1; i < s.length; i++) {
            const c = compareDates(s[i - 1].dueDate, s[i].dueDate);
            expect(strict ? c < 0 : c <= 0).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
