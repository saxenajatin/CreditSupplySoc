/**
 * Full E2E, stage 1 (fresh database): bootstrap admin first login → password Admin@1234 → society setup wizard →
 * society policies → staff users manager@test.com (Branch Manager, checker) and agent@test.com (Field Agent).
 *
 *   BASE_URL=http://localhost:5173 BOOTSTRAP_PASSWORD=... node e2e/full-1-setup.e2e.mjs
 */
import { BASE, PASSWORD, expectSuccess, login, logout, run, saveState, step } from './lib.mjs';

const ADMIN = 'admin@test.com';
const BOOT = process.env.BOOTSTRAP_PASSWORD;

await run('stage 1 setup', async ({ page, ctx, shot }) => {
  step('admin first login (forced password change)');
  const first = BOOT ? await login(page, ADMIN, BOOT).catch(() => null) : null;
  if (!first) await login(page, ADMIN, PASSWORD);

  const setup = page.getByRole('heading', { name: 'Set up your society' });
  await Promise.race([setup.waitFor(), page.getByRole('heading', { name: 'Dashboard' }).waitFor()]);
  if (await setup.isVisible().catch(() => false)) {
    step('society setup wizard');
    await shot('setup-wizard');
    await page.locator('input[name="society.name"]').fill('Shree Sahyog Credit & Supply Co-operative Society Ltd');
    await page.locator('input[name="society.nameGu"]').fill('શ્રી સહયોગ ધિરાણ અને પુરવઠા સહકારી મંડળી લિ.');
    await page.locator('input[name="society.societyType"]').fill('Credit & Supply Co-operative Society');
    await page.locator('input[name="society.registrationNo"]').fill('GUJ/AND/CR/2001/0425');
    await page.locator('input[name="society.registrationDate"]').fill('2001-04-01');
    await page.locator('textarea[name="society.registeredAddress"]').fill('Station Road, Anand, Gujarat 388001');
    await page.locator('input[name="society.district"]').fill('Anand');
    await page.locator('input[name="headOffice.code"]').fill('HO');
    await page.locator('input[name="headOffice.name"]').fill('Head Office');
    await page.locator('input[name="headOffice.nameGu"]').fill('મુખ્ય કચેરી');
    await page.locator('input[name="firstFinancialYearStart"]').fill('2026-04-01');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });
  }
  await shot('dashboard-empty');

  step('membership rules');
  await page.goto(`${BASE}/admin/policies`);
  await page.locator('input[name="value.shareFaceValue"]').waitFor();
  await page.locator('input[name="value.shareFaceValue"]').fill('100');
  await page.locator('input[name="value.maxSharesPerMember"]').fill('1000');
  await page.locator('input[name="value.admissionFee"]').fill('50');
  await page.locator('input[name="value.membershipFee"]').fill('0');
  await page.locator('input[name="value.aadhaarConsentVersion"]').fill('v1-2026');
  await page.getByRole('button', { name: 'Save' }).click();
  await expectSuccess(page, 'Saved successfully.');
  await shot('policy-membership');

  step('customer app policy');
  await page.getByRole('tab', { name: 'Customer app' }).click();
  await page.locator('input[name="value.sessionIdleDays"]').waitFor();
  await page.locator('input[name="value.sessionIdleDays"]').fill('30');
  await page.locator('input[name="value.sessionMaxDays"]').fill('90');
  await page.locator('input[name="value.nomineeSelfService"]').check();
  await page.locator('input[name="value.photoSelfService"]').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expectSuccess(page, 'Saved successfully.');
  await shot('policy-customer-app');

  for (const tab of ['Approval (maker-checker) policies', 'Security policy', 'TDS on deposit interest', 'Loan features', 'Agent features']) {
    await page.getByRole('tab', { name: tab }).click();
    await page.waitForTimeout(400);
    await shot(`policy-${tab.split(' ')[0].toLowerCase()}`);
  }

  const temps = {};
  for (const [username, fullName, role, mobile] of [
    ['manager@test.com', 'Mahesh Desai', 'Branch Manager', '9824000001'],
    ['agent@test.com', 'Arvind Solanki', 'Field Agent', '9824000002'],
  ]) {
    step(`create staff user ${username} (${role})`);
    await page.goto(`${BASE}/admin/users`);
    await page.getByRole('button', { name: 'New user' }).waitFor();
    await page.waitForLoadState('networkidle');
    const existing = page.getByRole('row').filter({ hasText: username });
    if (await existing.count()) {
      // Re-run: the user exists already, so issue a fresh temporary password the way an administrator would.
      await existing.getByRole('button', { name: 'Reset password' }).click();
      const code = page.locator('code').first();
      await code.waitFor();
      temps[username] = (await code.textContent()).trim();
      await page.getByRole('button', { name: 'Close' }).last().click();
      continue;
    }
    await page.getByRole('button', { name: 'New user' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.locator('input[name="username"]').fill(username);
    await dlg.locator('input[name="fullName"]').fill(fullName);
    await dlg.locator('input[name="mobile"]').fill(mobile);
    await dlg.locator('input[name="email"]').fill(username);
    await dlg.locator('select[name="homeBranchId"]').selectOption({ index: 1 });
    await dlg.locator('select[name="roles.0.roleId"]').selectOption({ label: role });
    await dlg.getByRole('button', { name: 'Save' }).click();
    const code = page.locator('code').first();
    const err = dlg.locator('[role="alert"], p.text-red-600').first();
    await Promise.race([code.waitFor(), err.waitFor()]);
    if (!(await code.isVisible())) throw new Error(`user ${username}: ${await err.innerText()}`);
    temps[username] = (await code.textContent()).trim();
    await shot(`user-${username.split('@')[0]}`);
    await page.getByRole('button', { name: 'Close' }).last().click();
  }
  await page.getByText('agent@test.com').first().waitFor();
  await shot('users-list');
  saveState({ temps });
  await logout(page, ctx);

  for (const u of Object.keys(temps)) {
    step(`${u}: first login with temporary password → ${PASSWORD}`);
    const r = await login(page, u, temps[u]);
    if (r !== 'changed') throw new Error(`${u} was not asked to change the temporary password`);
    await shot(`first-login-${u.split('@')[0]}`);
    await logout(page, ctx);
    await login(page, u, PASSWORD);
    await logout(page, ctx);
  }
  saveState({ stage1: true });
});
