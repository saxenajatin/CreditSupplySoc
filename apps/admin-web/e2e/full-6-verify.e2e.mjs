/**
 * Full E2E, stage 6: verification. Dashboard cash agrees with every cash transaction made in stages 3–5, the books balance
 * (trial balance, balance sheet, cash flow), registers and reports open, Gujarati works, and the agent and manager see
 * only what their roles allow.
 */
import { BASE, PASSWORD, loadState, login, logout, run, step } from './lib.mjs';

const st = loadState();
if (!st.stage5) throw new Error('run stage 5 first');
// Admission 2,050 + savings 5,000 + 10,000 − 2,000 + RD 1,000 + 1,000 + Pigmy 100 + FD 50,000 + 25,000
// − loan paid out 49,410 (50,000 less 500 fee and 90 GST) + EMI 4,443.
const EXPECTED_CASH = '₹47,183.00';

await run('stage 6 verify', async ({ page, ctx, shot }) => {
  await login(page, 'admin@test.com', PASSWORD);

  step(`dashboard cash in hand = ${EXPECTED_CASH}`);
  await page.goto(`${BASE}/`);
  const cash = page.getByText('Cash in hand', { exact: true }).locator('..');
  await cash.waitFor();
  await page.waitForLoadState('networkidle');
  const text = await cash.innerText();
  if (!text.includes(EXPECTED_CASH)) throw new Error(`cash in hand: expected ${EXPECTED_CASH}, got ${text.replace(/\s+/g, ' ')}`);
  await shot('dashboard');

  step('financial statements');
  await page.goto(`${BASE}/accounting/statements`);
  await page.getByText('Debits equal credits').waitFor();
  await shot('trial-balance');
  await page.getByRole('tab', { name: 'Balance sheet' }).click();
  await page.getByText('Total assets').first().waitFor();
  await shot('balance-sheet');
  await page.getByRole('tab', { name: 'Profit and loss' }).click();
  await page.getByText('Total income').first().waitFor();
  await shot('profit-loss');
  await page.getByRole('tab', { name: 'Cash flow' }).click();
  await page.getByText('Agrees with the cash and bank balances').waitFor();
  await shot('cash-flow');

  step('vouchers and books');
  await page.goto(`${BASE}/accounting/vouchers`);
  await page.waitForLoadState('networkidle');
  const vouchers = await page.locator('tbody tr').count();
  console.log(`    vouchers listed: ${vouchers}`);
  await shot('vouchers');
  await page.goto(`${BASE}/accounting/books`);
  await page.waitForLoadState('networkidle');
  await shot('books');

  step('member ledger');
  await page.goto(st.memberUrl);
  await page.getByRole('tab', { name: 'Member Ledger' }).click();
  await page.waitForLoadState('networkidle');
  await shot('member-ledger');

  for (const p of ['/savings/accounts', '/rd/accounts', '/fd/accounts', '/loans', '/fd/reports', '/loans/reports', '/agents/reports', '/members']) {
    await page.goto(`${BASE}${p}`);
    await page.waitForLoadState('networkidle');
    await page.getByText('Something went wrong').waitFor({ timeout: 1500 }).then(() => { throw new Error(`${p} crashed`); }, () => undefined);
    await shot(p.slice(1).replace(/\//g, '-'));
  }

  step('Gujarati');
  await page.getByRole('button', { name: 'ગુ' }).click();
  await page.goto(st.accounts.fd1);
  await page.waitForLoadState('networkidle');
  await shot('fd-gu');
  await page.goto(`${BASE}/`);
  await page.getByRole('heading', { name: 'ડેશબોર્ડ' }).waitFor();
  await shot('dashboard-gu');
  await page.getByRole('button', { name: 'EN' }).click();
  await logout(page, ctx);

  step('manager: approvals inbox is empty');
  await login(page, 'manager@test.com', PASSWORD);
  await page.goto(`${BASE}/approvals`);
  await page.waitForLoadState('networkidle');
  if (await page.locator('tbody tr').filter({ hasNot: page.locator('td[colspan]') }).count()) throw new Error('approvals left pending');
  await shot('manager-approvals');
  await logout(page, ctx);

  step('agent: what a field agent sees on the web');
  await login(page, 'agent@test.com', PASSWORD);
  await page.goto(`${BASE}/`);
  await page.waitForURL(/\/members$/);
  await page.getByText('Kiran Rameshbhai Patel').first().waitFor();
  await shot('agent-home');
  const nav = (await page.locator('nav').innerText()).replace(/\n+/g, ' | ');
  console.log(`    agent menu: ${nav}`);
  await page.goto(`${BASE}/admin/users`);
  await page.getByText('No access').waitFor();
  await shot('agent-admin-users');
  await logout(page, ctx);
});
