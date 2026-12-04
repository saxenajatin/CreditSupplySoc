/**
 * Full E2E, stage 2: deposit schemes and loan products with standard co-operative society terms, set up by
 * admin@test.com through the admin web (Savings → Schemes, RD → Schemes, FD → Schemes, Loans → Products).
 */
import { BASE, PASSWORD, expectSuccess, fillForm, login, run, saveDialog, saveState, step } from './lib.mjs';

/** Open the "new" modal on a list page unless a row with this code already exists (re-runs). */
async function openNew(page, url, button, code) {
  await page.goto(`${BASE}${url}`);
  await page.getByRole('button', { name: button }).waitFor();
  await page.waitForLoadState('networkidle');
  if (await page.getByRole('row').filter({ hasText: code }).count()) {
    step(`  ${code} exists, skipped`);
    return null;
  }
  await page.getByRole('button', { name: button }).click();
  return page.getByRole('dialog');
}

const SAVINGS = [
  {
    code: 'SB-GEN', name: 'General Savings Account', nameGu: 'સામાન્ય બચત ખાતું', description: 'Regular savings for members; 4% p.a. on daily product, credited quarterly.',
    terms: {
      'terms.interestRate': '4.00', 'terms.interestMethod': 'DAILY_PRODUCT', 'terms.dayCountBasis': 'ACT_365F', 'terms.postingFrequency': 'QUARTERLY',
      'terms.minInterestPosting': '1', 'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1', 'terms.interestOnClosure': true,
      'terms.minOpeningBalance': '500', 'terms.minBalance': '500', 'terms.maxBalance': '', 'terms.maxDepositPerTxn': '200000',
      'terms.maxWithdrawalPerTxn': '50000', 'terms.maxWithdrawalsPerMonth': '10', 'terms.withdrawalApprovalAbove': '25000',
    },
  },
  {
    code: 'SB-SR', name: 'Senior Citizen Savings', nameGu: 'વરિષ્ઠ નાગરિક બચત ખાતું', description: 'Savings for members aged 60+; 4.5% p.a. on daily product.',
    terms: {
      'terms.interestRate': '4.50', 'terms.interestMethod': 'DAILY_PRODUCT', 'terms.dayCountBasis': 'ACT_365F', 'terms.postingFrequency': 'QUARTERLY',
      'terms.minInterestPosting': '1', 'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1', 'terms.interestOnClosure': true,
      'terms.minOpeningBalance': '1000', 'terms.minBalance': '1000', 'terms.maxWithdrawalPerTxn': '50000', 'terms.withdrawalApprovalAbove': '25000',
    },
  },
];

const RD = [
  {
    code: 'RD-MON', name: 'Monthly Recurring Deposit', nameGu: 'માસિક રિકરિંગ ડિપોઝિટ', description: '12 to 120 monthly installments; 7.25% p.a. compounded quarterly.',
    terms: {
      'terms.frequency': 'MONTHLY', 'terms.dueDayOfMonth': '10', 'terms.monthEndRule': 'CLAMP', 'terms.holidayRule': 'NONE',
      'terms.minInstallments': '12', 'terms.maxInstallments': '120', 'terms.installmentMultiple': '100', 'terms.minInstallmentAmount': '500', 'terms.maxInstallmentAmount': '50000',
      'terms.interestRate': '7.25', 'terms.interestMethod': 'COMPOUND_RUNNING_BALANCE', 'terms.compoundingFrequency': 'QUARTERLY', 'terms.brokenPeriod': 'FRACTIONAL_COMPOUND',
      'terms.dayCountBasis': 'ACT_365F', 'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1', 'terms.maturityRule': 'ONE_PERIOD_AFTER_LAST_DUE',
      'terms.allowAdvance': true, 'terms.maxAdvanceInstallments': '6', 'terms.allowPartial': false, 'terms.graceDays': '5',
      'terms.lateFeeType': 'PER_HUNDRED_PER_MONTH', 'terms.lateFeeValue': '1.50', 'terms.lateFeeMax': '',
      'terms.missedThreshold': '3', 'terms.defaultMode': 'CONSECUTIVE', 'terms.prematureAllowed': true, 'terms.lockInMonths': '6',
      'terms.prematureRateMode': 'REDUCTION', 'terms.prematureRateValue': '1', 'terms.noInterestBeforeMonths': '3',
    },
  },
  {
    code: 'DD-PIGMY', name: 'Daily Deposit (Pigmy)', nameGu: 'દૈનિક બચત (પિગ્મી)', description: 'Daily collection by field agents for 1 year; 4% p.a. simple interest.',
    terms: {
      'terms.frequency': 'DAILY', 'terms.holidayRule': 'SKIP',
      'terms.minInstallments': '90', 'terms.maxInstallments': '365', 'terms.installmentMultiple': '10', 'terms.minInstallmentAmount': '50', 'terms.maxInstallmentAmount': '2000',
      'terms.interestRate': '4.00', 'terms.interestMethod': 'SIMPLE_RUNNING_BALANCE', 'terms.dayCountBasis': 'ACT_365F', 'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1',
      'terms.maturityRule': 'LAST_DUE_DATE', 'terms.allowAdvance': true, 'terms.allowPartial': false, 'terms.graceDays': '0', 'terms.lateFeeType': 'NONE',
      'terms.missedThreshold': '30', 'terms.defaultMode': 'TOTAL', 'terms.prematureAllowed': true, 'terms.lockInMonths': '3',
      'terms.prematureRateMode': 'REDUCTION', 'terms.prematureRateValue': '1', 'terms.noInterestBeforeMonths': '3',
    },
  },
];

const FD_SLABS = [
  [7, '5.00'], [46, '6.00'], [180, '6.75'], [365, '7.50'], [730, '7.75'], [1095, '7.50'],
];

await run('stage 2 products', async ({ page, shot }) => {
  await login(page, 'admin@test.com', PASSWORD);

  for (const s of SAVINGS) {
    step(`savings scheme ${s.code}`);
    const dlg = await openNew(page, '/savings/schemes', 'New scheme', s.code);
    if (!dlg) continue;
    await fillForm(dlg, { code: s.code, name: s.name, nameGu: s.nameGu, description: s.description });
    await fillForm(dlg, s.terms);
    await shot(`savings-scheme-${s.code}`);
    await saveDialog(page);
    await expectSuccess(page, 'Saved successfully.');
  }
  await page.getByRole('row').filter({ hasText: 'SB-SR' }).waitFor();
  await shot('savings-schemes');

  for (const s of RD) {
    step(`RD scheme ${s.code}`);
    const dlg = await openNew(page, '/rd/schemes', 'New scheme', s.code);
    if (!dlg) continue;
    await fillForm(dlg, { code: s.code, name: s.name, nameGu: s.nameGu, description: s.description });
    await fillForm(dlg, s.terms);
    await shot(`rd-scheme-${s.code}`);
    await saveDialog(page);
    await expectSuccess(page, 'Saved successfully.');
  }
  await page.getByRole('row').filter({ hasText: 'DD-PIGMY' }).waitFor();
  await shot('rd-schemes');

  step('FD scheme FD-REG with rate slabs');
  let dlg = await openNew(page, '/fd/schemes', 'New scheme', 'FD-REG');
  if (dlg) {
    await fillForm(dlg, {
      code: 'FD-REG', name: 'Fixed Deposit', nameGu: 'મુદતી થાપણ', description: '7 days to 10 years; cumulative or monthly/quarterly payout; senior citizens +0.50%.',
      'terms.minAmount': '1000', 'terms.maxAmount': '', 'terms.amountMultiple': '100', 'terms.minTenureDays': '7', 'terms.maxTenureDays': '3650',
    });
    for (let i = 0; i < FD_SLABS.length; i++) {
      if (i > 0) {
        const row = dlg.locator(`[name="terms.rateSlabs.${i}.minDays"]`);
        for (let attempt = 0; attempt < 3 && !(await row.count()); attempt++) {
          if (attempt) console.log(`  ! Add rate click ${attempt} did not add row ${i}`);
          await dlg.getByRole('button', { name: 'Add rate' }).click();
          await row.waitFor({ timeout: 3000 }).catch(() => undefined);
        }
      }
      await fillForm(dlg, { [`terms.rateSlabs.${i}.minDays`]: FD_SLABS[i][0], [`terms.rateSlabs.${i}.ratePercent`]: FD_SLABS[i][1] });
    }
    await fillForm(dlg, {
      'terms.seniorCitizenExtraRate': '0.50', 'terms.seniorCitizenAge': '60', 'terms.cumulativeMethod': 'COMPOUND', 'terms.compoundingFrequency': 'QUARTERLY',
      'terms.brokenPeriod': 'FRACTIONAL_COMPOUND', 'terms.dayCountBasis': 'ACT_365F', 'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1',
      'terms.tdsApplicable': true, 'terms.prematureAllowed': true, 'terms.lockInDays': '7', 'terms.prematureRateBasis': 'COMPLETED_TENURE_SLAB',
      'terms.capAtContractedRate': true, 'terms.prematurePenaltyRate': '1', 'terms.minimumDaysForInterest': '7', 'terms.renewalAllowed': true,
    });
    await shot('fd-scheme');
    await saveDialog(page);
    await expectSuccess(page, 'Saved successfully.');
  }
  await page.getByRole('row').filter({ hasText: 'FD-REG' }).waitFor();
  await shot('fd-schemes');

  step('enable secured (collateral) loans in Loan features');
  await page.goto(`${BASE}/admin/policies`);
  await page.getByRole('tab', { name: 'Loan features' }).click();
  await page.locator('input[name="value.collateralLoansEnabled"]').waitFor();
  await page.locator('input[name="value.collateralLoansEnabled"]').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expectSuccess(page, 'Saved successfully.');

  step('loan product PL-01 (personal, reducing EMI)');
  dlg = await openNew(page, '/loans/products', 'New loan product', 'PL-01');
  if (dlg) {
    await fillForm(dlg, {
      code: 'PL-01', name: 'Personal Loan', nameGu: 'વ્યક્તિગત લોન', category: 'PERSONAL', description: 'Unsecured member loan against guarantors; 12% to 14% p.a. reducing EMI.',
      'terms.minAmount': '10000', 'terms.maxAmount': '500000', 'terms.minRatePercent': '12', 'terms.maxRatePercent': '14',
      'terms.minInstallments': '6', 'terms.maxInstallments': '60',
      'terms.repaymentFrequency': 'MONTHLY', 'terms.method': 'REDUCING_BALANCE_EMI', 'terms.interestComputation': 'PERIODIC_RATE',
      'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1', 'terms.emiRoundingMode': 'UP', 'terms.emiRoundingUnit': '1',
      'terms.processingFeePercent': '1', 'terms.processingFeeFlat': '0', 'terms.feeTaxPercent': '18', 'terms.processingFeeMin': '250', 'terms.processingFeeMax': '2500',
      'terms.graceDays': '7', 'terms.penalType': 'RATE_ON_OVERDUE_INSTALLMENT', 'terms.penalAccrueFrom': 'GRACE_END', 'terms.penalRatePercent': '2',
      'terms.allowAdvance': true, 'terms.partPaymentAllowed': true, 'terms.partPaymentMinAmount': '5000',
      'terms.foreclosureAllowed': true, 'terms.foreclosureMinDays': '90', 'terms.foreclosureChargePercent': '2',
      'terms.minAgeYears': '21', 'terms.maxAgeYears': '65', 'terms.minMembershipDays': '0', 'terms.maxActiveLoans': '2', 'terms.shareMultipleLimit': '',
      'terms.maxRepaymentToIncomePercent': '50', 'terms.minGuarantors': '0', 'terms.maxGuarantors': '2',
    });
    await shot('loan-product-PL');
    await saveDialog(page);
    await expectSuccess(page, 'Saved successfully.');
  }

  step('loan product SL-DEP (secured, loan against deposits)');
  dlg = await openNew(page, '/loans/products', 'New loan product', 'SL-DEP');
  if (dlg) {
    await fillForm(dlg, {
      code: 'SL-DEP', name: 'Loan against Deposit', nameGu: 'થાપણ સામે લોન', category: 'SECURED', description: 'Up to 90% of FD/RD balance; deposit rate + 2%.',
      'terms.minAmount': '5000', 'terms.maxAmount': '1000000', 'terms.minRatePercent': '9', 'terms.maxRatePercent': '10',
      'terms.minInstallments': '3', 'terms.maxInstallments': '36',
      'terms.repaymentFrequency': 'MONTHLY', 'terms.method': 'REDUCING_BALANCE_EMI', 'terms.interestComputation': 'PERIODIC_RATE',
      'terms.roundingMode': 'HALF_UP', 'terms.roundingUnit': '1', 'terms.emiRoundingMode': 'UP', 'terms.emiRoundingUnit': '1',
      'terms.processingFeePercent': '0', 'terms.processingFeeFlat': '100', 'terms.graceDays': '7', 'terms.penalType': 'RATE_ON_OVERDUE_INSTALLMENT',
      'terms.penalRatePercent': '2', 'terms.minAgeYears': '18', 'terms.minMembershipDays': '0', 'terms.minGuarantors': '0', 'terms.maxGuarantors': '0',
      'terms.maxLoanToValuePercent': '90',
    });
    await saveDialog(page);
    await expectSuccess(page, 'Saved successfully.');
  }
  await page.getByRole('row').filter({ hasText: 'SL-DEP' }).waitFor();
  await shot('loan-products');
  saveState({ stage2: true });
});
