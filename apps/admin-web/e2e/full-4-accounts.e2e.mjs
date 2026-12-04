/**
 * Full E2E, stage 4: open the customer's deposit accounts from the member page (maker: admin@test.com) and approve them
 * (checker: manager@test.com): savings SB-GEN, monthly RD, daily deposit (Pigmy) collected by the agent, two FDs.
 */
import { PASSWORD, approveAll, expectSuccess, fillForm, loadState, login, logout, run, saveState, step, today } from './lib.mjs';

const { memberUrl } = loadState();
if (!memberUrl) throw new Error('run stage 3 first');

async function openFrom(page, tab, button) {
  await page.goto(memberUrl);
  await page.getByRole('tab', { name: tab }).click();
  await page.waitForLoadState('networkidle');
  const btn = page.getByRole('button', { name: button });
  await btn.waitFor();
  return btn;
}

/** Submit an opening form; the app navigates to the new account. */
async function submitOpening(page, shot, name) {
  const dlg = page.getByRole('dialog');
  await shot(name);
  await dlg.getByRole('button', { name: 'Submit', exact: true }).click();
  const ok = page.getByText(/Submitted for approval|Completed\. No approval/).first();
  const bad = dlg.locator('[role="alert"], p.text-red-600');
  await Promise.any([ok.waitFor(), bad.first().waitFor()]);
  if (!(await ok.isVisible())) throw new Error(`${name}: ${(await bad.allInnerTexts()).join(' | ')}`);
  await page.waitForURL(/\/accounts\/[0-9a-f-]{36}/);
  return page.url();
}

await run('stage 4 accounts', async ({ page, ctx, shot }) => {
  const s = loadState();
  const urls = s.accounts ?? {};
  await login(page, 'admin@test.com', PASSWORD);

  if (!urls.savings) {
    step('open savings account (SB-GEN, ₹5,000 cash)');
    await (await openFrom(page, 'Savings Account', 'Open savings account')).click();
    const dlg = page.getByRole('dialog');
    await dlg.locator('select[name="schemeId"] option', { hasText: 'SB-GEN' }).waitFor({ state: 'attached' });
    const v = await dlg.locator('select[name="schemeId"] option', { hasText: 'SB-GEN' }).getAttribute('value');
    await fillForm(dlg, { schemeId: v, openingDate: today(), openingDeposit: '5000', remarks: 'Opened at counter with cash' });
    urls.savings = await submitOpening(page, shot, 'open-savings');
    saveState({ accounts: urls });
  }

  if (!urls.rd) {
    step('open monthly RD (₹1,000 × 24, first installment paid)');
    await (await openFrom(page, 'Recurring Deposit', 'Open RD account')).click();
    const dlg = page.getByRole('dialog');
    const v = await dlg.locator('select[name="schemeId"] option', { hasText: 'RD-MON' }).getAttribute('value');
    await fillForm(dlg, { schemeId: v, openingDate: today(), installmentAmount: '1000', installmentCount: '24', initialDeposit: '1000', remarks: 'Monthly RD for 2 years' });
    await dlg.getByText(/Matures on/).first().waitFor();
    urls.rd = await submitOpening(page, shot, 'open-rd');
    saveState({ accounts: urls });
  }

  if (!urls.pigmy) {
    step('open daily deposit (Pigmy ₹100 × 365, agent Arvind)');
    await (await openFrom(page, 'Recurring Deposit', 'Open RD account')).click();
    const dlg = page.getByRole('dialog');
    const v = await dlg.locator('select[name="schemeId"] option', { hasText: 'DD-PIGMY' }).getAttribute('value');
    await fillForm(dlg, { schemeId: v, openingDate: today() });
    const agentOpt = dlg.locator('select[name="agentUserId"] option', { hasText: 'Arvind' });
    await agentOpt.first().waitFor({ state: 'attached' });
    await fillForm(dlg, { agentUserId: await agentOpt.first().getAttribute('value'), installmentAmount: '100', installmentCount: '365', initialDeposit: '100', remarks: 'Daily collection by agent' });
    urls.pigmy = await submitOpening(page, shot, 'open-pigmy');
    saveState({ accounts: urls });
  }

  for (const [key, principal, months, type, freq] of [['fd1', '50000', '12', 'CUMULATIVE', ''], ['fd2', '25000', '24', 'NON_CUMULATIVE', 'QUARTERLY']]) {
    if (urls[key]) continue;
    step(`open FD ${key} (₹${principal}, ${months} months, ${type})`);
    await (await openFrom(page, 'Fixed Deposit', 'Open fixed deposit')).click();
    const dlg = page.getByRole('dialog');
    const v = await dlg.locator('select[name="schemeId"] option', { hasText: 'FD-REG' }).getAttribute('value');
    await fillForm(dlg, { schemeId: v, tenureMonths: months, tenureDays: '0', interestType: type });
    if (freq) await fillForm(dlg, { payoutFrequency: freq });
    await fillForm(dlg, { principal, openingDate: today(), remarks: `FD ${months} months` });
    await dlg.getByText(/Matures on/).first().waitFor();
    urls[key] = await submitOpening(page, shot, `open-${key}`);
    saveState({ accounts: urls });
  }
  await logout(page, ctx);

  step('manager approves the account openings');
  await login(page, 'manager@test.com', PASSWORD);
  await approveAll(page, shot);
  for (const [k, u] of Object.entries(urls)) {
    await page.goto(u);
    await page.getByText('Active', { exact: true }).first().waitFor();
    await shot(`account-${k}`);
  }
  await logout(page, ctx);
  saveState({ stage4: true });
});
