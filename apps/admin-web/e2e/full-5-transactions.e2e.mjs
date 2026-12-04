/**
 * Full E2E, stage 5: day-to-day transactions and the loan life cycle, all through the admin web.
 *  - savings deposit and withdrawal, RD installment collection (admin@test.com)
 *  - personal loan: application → credit assessment → document upload + verification → recommendation →
 *    sanction (manager) → agreement → disbursement request → disbursement approval (manager) → first EMI collected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { OUT, PASSWORD, approveAll, expectSuccess, fillForm, loadState, login, logout, run, saveState, step, today } from './lib.mjs';

const s = loadState();
if (!s.stage4) throw new Error('run stage 4 first');

/** A minimal one-page PDF standing in for the signed application form. */
function samplePdf() {
  const file = path.join(OUT, 'loan-application-form.pdf');
  const body = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    '4 0 obj << /Length 60 >> stream\nBT /F1 18 Tf 72 760 Td (Loan application form - Kiran Patel) Tj ET\nendstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  fs.writeFileSync(file, body);
  return file;
}

/** Click the dialog's submit button and wait for the dialog to close (errors are reported). */
async function submitDialog(page, name) {
  const dlg = page.getByRole('dialog');
  await dlg.locator('button[type="submit"]').click();
  try {
    await dlg.waitFor({ state: 'detached', timeout: 20000 });
  } catch {
    const msgs = (await dlg.locator('[role="alert"], p.text-red-600').allInnerTexts()).filter((m) => m.trim() && m.trim() !== '*');
    throw new Error(`${name}: dialog did not close: ${msgs.join(' | ')}`);
  }
}

async function action(page, button) {
  const b = page.getByRole('button', { name: button, exact: true });
  await b.waitFor();
  if (await b.isDisabled()) throw new Error(`"${button}" is disabled`);
  await b.click();
  await page.getByRole('dialog').waitFor();
  return page.getByRole('dialog');
}

await run('stage 5 transactions + loan', async ({ page, ctx, shot }) => {
  const st = loadState();
  await login(page, 'admin@test.com', PASSWORD);

  if (!st.savingsTxns) {
    step('savings: deposit ₹10,000 and withdraw ₹2,000');
    await page.goto(st.accounts.savings);
    let dlg = await action(page, 'Deposit');
    await fillForm(dlg, { amount: '10000', valueDate: today(), remarks: 'Cash deposit at counter' });
    await submitDialog(page, 'deposit');
    dlg = await action(page, 'Withdraw');
    await fillForm(dlg, { amount: '2000', valueDate: today(), remarks: 'Cash withdrawal' });
    await submitDialog(page, 'withdraw');
    await page.getByText('₹13,000.00').first().waitFor();
    await shot('savings-after-txns');
    saveState({ savingsTxns: true });
  }

  if (!st.rdTxns) {
    step('RD: collect the next installment ₹1,000 (advance)');
    await page.goto(st.accounts.rd);
    const dlg = await action(page, 'Collect installment');
    await fillForm(dlg, { amount: '1000', valueDate: today(), remarks: 'December installment' });
    await submitDialog(page, 'rd collect');
    await page.getByText('₹2,000.00').first().waitFor();
    await shot('rd-after-collect');
    saveState({ rdTxns: true });
  }

  let loanUrl = st.loanUrl;
  if (!loanUrl) {
    step('loan application PL-01 ₹50,000 × 12');
    await page.goto(st.memberUrl);
    await page.getByRole('tab', { name: 'Loans' }).click();
    const dlg = await action(page, 'New loan application');
    const v = await dlg.locator('select[name="productId"] option', { hasText: 'PL-01' }).getAttribute('value');
    await fillForm(dlg, { productId: v, applicationDate: today(), requestedAmount: '50000', requestedInstallments: '12', purpose: 'Working capital for grocery shop stock', remarks: 'Existing member with savings, RD and FD' });
    await shot('loan-application');
    await dlg.locator('button[type="submit"]').click();
    await page.waitForURL(/\/loans\/[0-9a-f-]{36}/);
    loanUrl = page.url();
    saveState({ loanUrl });
  }

  await page.goto(loanUrl);
  await page.getByText('Loan details').waitFor();
  await page.waitForLoadState('networkidle');
  if (await page.getByRole('button', { name: 'Credit assessment', exact: true }).isVisible().catch(() => false)) {
    step('credit assessment');
    const dlg = await action(page, 'Credit assessment');
    await fillForm(dlg, {
      monthlyIncome: '45000', otherMonthlyObligations: '3000', riskGrade: 'LOW', recommendedAmount: '50000', recommendedRatePercent: '12',
      recommendedInstallments: '12', remarks: 'Steady shop income; good deposit history with the society; EMI well within 50% of income.',
    });
    await dlg.getByText(/EMI|installment/i).first().waitFor();
    await shot('loan-assessment');
    await submitDialog(page, 'assessment');

    step('upload the signed application form');
    const docCard = page.locator('div').filter({ has: page.getByRole('button', { name: 'Upload document' }) }).last();
    await page.getByRole('combobox', { name: 'Document type' }).selectOption('APPLICATION_FORM');
    await page.locator('input[type="file"]').first().setInputFiles(samplePdf());
    await page.getByText('Pending', { exact: false }).first().waitFor().catch(() => undefined);
    await page.getByRole('row').filter({ hasText: 'Application form' }).first().waitFor();
    await shot('loan-document-uploaded');
    void docCard;
  }
  await logout(page, ctx);

  step('manager verifies the document');
  await login(page, 'manager@test.com', PASSWORD);
  await page.goto(loanUrl);
  await page.getByText('Loan details').waitFor();
  await page.waitForLoadState('networkidle');
  const verify = page.getByRole('button', { name: 'Verify', exact: true });
  if (await verify.first().isVisible().catch(() => false)) {
    await verify.first().click();
    await page.getByRole('row').filter({ hasText: 'Verified' }).first().waitFor();
  }
  await logout(page, ctx);

  await login(page, 'admin@test.com', PASSWORD);
  await page.goto(loanUrl);
  await page.getByText('Loan details').waitFor();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Recommend for sanction' }).or(page.getByRole('button', { name: 'Loan agreement' })).first().waitFor();
  if (await page.getByRole('button', { name: 'Recommend for sanction' }).isVisible().catch(() => false)) {
    step('recommend for sanction');
    await shot('loan-eligible');
    const dlg = await action(page, 'Recommend for sanction');
    await fillForm(dlg, { remarks: 'Eligible on all checks; recommended for sanction at 12% for 12 months.' });
    await submitDialog(page, 'recommend');
    await logout(page, ctx);
    step('manager sanctions');
    await login(page, 'manager@test.com', PASSWORD);
    await approveAll(page, shot);
    await logout(page, ctx);
    await login(page, 'admin@test.com', PASSWORD);
    await page.goto(loanUrl);
    await page.getByText('Loan details').waitFor();
    await page.waitForLoadState('networkidle');
  }

  const sanctioned = async () => (await page.getByText('Sanctioned', { exact: true }).count()) > 0;
  if ((await sanctioned()) && !(await page.getByRole('button', { name: 'Request disbursement' }).isEnabled().catch(() => false))) {
    step('record loan agreement');
    const dlg = await action(page, 'Loan agreement');
    await fillForm(dlg, { agreementDate: today(), agreementNo: 'AGR/2026-27/0001', remarks: 'Signed by borrower in branch' });
    await submitDialog(page, 'agreement');
  }

  if (await page.getByRole('button', { name: 'Request disbursement' }).isVisible().catch(() => false)) {
    step('request disbursement');
    const dlg = await action(page, 'Request disbursement');
    await fillForm(dlg, { disbursementDate: today(), remarks: 'Disbursed in cash at counter' });
    await dlg.getByText(/EMI|installment/i).first().waitFor();
    await shot('loan-disbursement');
    await submitDialog(page, 'disbursement');
    await logout(page, ctx);
    step('manager approves the disbursement');
    await login(page, 'manager@test.com', PASSWORD);
    await approveAll(page, shot);
    await logout(page, ctx);
    await login(page, 'admin@test.com', PASSWORD);
    await page.goto(loanUrl);
    await page.getByText('Loan details').waitFor();
    await page.waitForLoadState('networkidle');
  }

  await page.getByText('Active', { exact: true }).first().waitFor();
  if (!loadState().loanRepaid) {
    step('collect the first EMI');
    const nextDue = await page.getByText('Next installment', { exact: true }).locator('..').innerText();
    const emi = (nextDue.match(/₹([\d,]+\.\d\d)/g) ?? []).pop()?.replace(/[₹,]/g, '');
    if (!emi) throw new Error(`EMI not shown: ${nextDue}`);
    const dlg = await action(page, 'Collect repayment');
    await fillForm(dlg, { amount: emi, valueDate: today(), remarks: 'First EMI paid in advance' });
    await submitDialog(page, 'repay');
    saveState({ loanRepaid: true, emi });
  }
  await page.waitForLoadState('networkidle');
  await shot('loan-active');
  await logout(page, ctx);
  saveState({ stage5: true });
});
