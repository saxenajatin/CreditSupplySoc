/**
 * Full E2E, stage 3: field agent set-up (area, commission plan, agent master for agent@test.com) and admission of the
 * customer member (customer@test.com, mobile 9876543210): admin@test.com is the maker, manager@test.com approves.
 */
import { BASE, PASSWORD, approveAll, expectSuccess, fillForm, login, logout, run, saveDialog, saveState, step, today } from './lib.mjs';

export const CUSTOMER_MOBILE = '9876543210';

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

await run('stage 3 agent + member', async ({ page, ctx, shot }) => {
  await login(page, 'admin@test.com', PASSWORD);

  step('agent area AND-STN');
  let dlg = await openNew(page, '/agents/areas', 'New area', 'AND-STN');
  if (dlg) {
    await fillForm(dlg, { branchId: { index: 1 }, code: 'AND-STN', name: 'Anand Station Area', nameGu: 'આણંદ સ્ટેશન વિસ્તાર', description: 'Station Road, Gamdi and Bakrol' });
    await saveDialog(page);
  }

  step('commission plan STD-2 (2% of collection)');
  dlg = await openNew(page, '/agents/plans', 'New plan', 'STD-2');
  if (dlg) {
    await fillForm(dlg, { code: 'STD-2', name: 'Standard 2% of collection', nameGu: 'સ્ટાન્ડર્ડ ૨% વસૂલાત' });
    await dlg.locator('select').filter({ has: page.locator('option[value="PERCENT_OF_COLLECTION"]') }).first().selectOption('PERCENT_OF_COLLECTION');
    await fillForm(dlg, { 'rule.ratePercent': '2', 'rule.max': '5000' });
    await shot('commission-plan');
    await saveDialog(page);
  }

  step('agent master for agent@test.com');
  await page.goto(`${BASE}/agents`);
  await page.getByRole('button', { name: 'New agent' }).waitFor();
  await page.waitForLoadState('networkidle');
  if (!(await page.getByRole('row').filter({ hasText: 'Arvind' }).count())) {
    await page.getByRole('button', { name: 'New agent' }).click();
    dlg = page.getByRole('dialog');
    await fillForm(dlg, { branchId: { index: 1 } });
    await dlg.locator('select[name="userId"] option', { hasText: 'Arvind' }).first().waitFor({ state: 'attached' });
    const userOpt = await dlg.locator('select[name="userId"] option', { hasText: 'Arvind' }).first().getAttribute('value');
    await fillForm(dlg, { userId: userOpt, areaId: { index: 1 }, commissionPlanId: { index: 1 }, cashLimit: '50000', joiningDate: today(), remarks: 'Daily deposit and RD collection, Anand station area' });
    await shot('agent-form');
    await saveDialog(page);
  }
  await page.getByRole('row').filter({ hasText: 'Arvind' }).waitFor();
  await shot('agents');

  step('register customer member (maker: admin)');
  await page.goto(`${BASE}/members?q=${CUSTOMER_MOBILE}`);
  await page.waitForLoadState('networkidle');
  let memberUrl;
  const existing = page.getByRole('row').filter({ hasText: 'Kiran' });
  if (await existing.count()) {
    await existing.first().click();
    await page.waitForURL(/\/members\/[0-9a-f-]{36}/);
    memberUrl = page.url();
  } else {
    await page.goto(`${BASE}/members/new`);
    await fillForm(page, {
      branchId: { index: 1 }, firstName: 'Kiran', middleName: 'Rameshbhai', lastName: 'Patel', fullNameGu: 'કિરણ રમેશભાઈ પટેલ', relativeName: 'Rameshbhai Patel',
      gender: 'MALE', birthDate: '1985-06-15', mobile: CUSTOMER_MOBILE, email: 'customer@test.com', pan: 'ABCPP1234K', occupation: 'Business (grocery shop)',
      monthlyIncome: '45000', preferredLanguage: 'gu',
      'permanentAddress.line1': '14, Patel Faliyu, Near Ram Mandir', 'permanentAddress.villageCity': 'Anand', 'permanentAddress.district': 'Anand', 'permanentAddress.pincode': '388001',
      'nominees.0.name': 'Meena Kiran Patel', 'nominees.0.relationship': 'Wife', sharesApplied: '20',
    });
    await page.getByText('₹2,050.00').waitFor();
    await shot('member-register');
    await page.getByRole('button', { name: 'Submit application' }).click();
    await page.getByText('Pending approval', { exact: false }).first().waitFor({ timeout: 20000 });
    memberUrl = page.url();
    await shot('member-pending');
  }
  saveState({ memberUrl, customerMobile: CUSTOMER_MOBILE });
  await logout(page, ctx);

  step('manager approves the admission');
  await login(page, 'manager@test.com', PASSWORD);
  await approveAll(page, shot);
  await page.goto(memberUrl);
  await page.getByText('Active', { exact: true }).first().waitFor();
  await shot('member-active');
  await logout(page, ctx);
  saveState({ stage3: true });
});
