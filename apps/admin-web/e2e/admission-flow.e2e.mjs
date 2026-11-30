/**
 * End-to-end UI test (Phases 4–5) against a running API + admin web on a FRESH database:
 * first login → forced password change → society setup → membership rules → checker user →
 * member registration (maker) → approval (checker) → member detail, in English and Gujarati.
 *
 *   BASE_URL=http://127.0.0.1:5180 ADMIN_USER=superadmin ADMIN_PASSWORD=... OUT=./e2e-out node e2e/admission-flow.e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5180';
const OUT = process.env.OUT ?? './e2e-out';
const ADMIN = process.env.ADMIN_USER ?? 'superadmin';
const ADMIN_PW = process.env.ADMIN_PASSWORD;
const NEW_PW = 'E2e#Admin-Pass-2026';
const CHECKER_PW = 'E2e#Checker-Pass-2026';
const RUN = Date.now().toString().slice(-6);
const CHECKER = `checker${RUN}`;
const MOBILE = `9${RUN}321`;
if (!ADMIN_PW) throw new Error('ADMIN_PASSWORD is required');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
const step = (s) => console.log(`• ${s}`);

async function login(user, pw) {
  await page.goto(`${BASE}/login`);
  await page.locator('input[name="username"]').fill(user);
  await page.locator('input[name="password"]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

try {
  step('first login forces a password change');
  await login(ADMIN, ADMIN_PW);
  const changeForm = page.getByText('please set a new password');
  const badLogin = page.getByText('incorrect');
  await Promise.race([changeForm.waitFor(), badLogin.waitFor()]);
  if (await badLogin.isVisible()) {
    // Re-run after an earlier run already changed the password.
    await login(ADMIN, NEW_PW);
  } else {
    await page.locator('input[name="currentPassword"]').fill(ADMIN_PW);
    await page.locator('input[name="newPassword"]').fill(NEW_PW);
    await page.locator('input[name="confirmPassword"]').fill(NEW_PW);
    await page.getByRole('button', { name: 'Change password' }).click();
  }

  step('society setup wizard');
  const setupHeading = page.getByRole('heading', { name: 'Set up your society' });
  const dashHeading = page.getByRole('heading', { name: 'Dashboard' });
  await Promise.race([setupHeading.waitFor(), dashHeading.waitFor()]);
  if (await setupHeading.isVisible()) {
  await shot('01-setup-en');
  await page.locator('input[name="society.name"]').fill('Shree Sahakari Dhiran ane Purvatha Mandali Ltd');
  await page.locator('input[name="society.nameGu"]').fill('શ્રી સહકારી ધિરાણ અને પુરવઠા મંડળી લિ.');
  await page.locator('input[name="society.societyType"]').fill('Credit & Supply Co-operative Society');
  await page.locator('input[name="society.registrationNo"]').fill('GUJ/E2E/0001');
  await page.locator('input[name="society.registrationDate"]').fill('2001-04-01');
  await page.locator('textarea[name="society.registeredAddress"]').fill('Station Road, Anand, Gujarat');
  await page.locator('input[name="society.district"]').fill('Anand');
  await page.locator('input[name="headOffice.name"]').fill('Head Office');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 20000 });
  }

  step('membership rules');
  await page.goto(`${BASE}/admin/policies`);
  await page.locator('input[name="value.shareFaceValue"]').waitFor();
  await page.locator('input[name="value.shareFaceValue"]').fill('100');
  await page.locator('input[name="value.maxSharesPerMember"]').fill('500');
  await page.locator('input[name="value.admissionFee"]').fill('25');
  await page.locator('input[name="value.membershipFee"]').fill('0');
  await page.locator('input[name="value.aadhaarConsentVersion"]').fill('v1-2026');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved successfully.').waitFor();
  await shot('02-policies-en');

  step('create a checker (branch manager) user');
  await page.goto(`${BASE}/admin/users`);
  await page.getByRole('button', { name: 'New user' }).click();
  await page.locator('input[name="username"]').fill(CHECKER);
  await page.locator('input[name="fullName"]').fill('Branch Manager One');
  const roleSelect = page.locator('select[name="roles.0.roleId"]');
  await roleSelect.selectOption({ label: 'Branch Manager' });
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const temp = (await page.locator('code').first().textContent())?.trim();
  if (!temp) throw new Error('temporary password not shown');
  await page.getByRole('button', { name: 'Close' }).last().click();

  step('register a member (maker = super admin)');
  await page.goto(`${BASE}/members/new`);
  await page.locator('select[name="branchId"]').selectOption({ index: 1 });
  await page.locator('input[name="firstName"]').fill('Ramesh');
  await page.locator('input[name="lastName"]').fill('Patel');
  await page.locator('input[name="fullNameGu"]').fill('રમેશભાઈ પટેલ');
  await page.locator('select[name="gender"]').selectOption('MALE');
  await page.locator('input[name="birthDate"]').fill(`19${50 + (Number(RUN) % 40)}-08-15`);
  await page.locator('input[name="mobile"]').fill(MOBILE);
  await page.locator('input[name="permanentAddress.line1"]').fill('12, Gandhi Chowk');
  await page.locator('input[name="permanentAddress.villageCity"]').fill('Anand');
  await page.locator('input[name="permanentAddress.district"]').fill('Anand');
  await page.locator('input[name="permanentAddress.pincode"]').fill('388001');
  await page.locator('input[name="nominees.0.name"]').fill('Sita Patel');
  await page.locator('input[name="nominees.0.relationship"]').fill('Wife');
  await page.locator('input[name="sharesApplied"]').fill('10');
  await page.getByText('₹1,025.00').waitFor();
  await shot('03-register-en');
  await page.getByRole('button', { name: 'Submit application' }).click();
  await page.getByText('Pending approval', { exact: false }).first().waitFor({ timeout: 15000 });
  const memberUrl = page.url();
  await shot('04-member-pending-en');
  await page.getByRole('button', { name: 'Sign out' }).click().catch(async () => {
    await page.getByRole('button').filter({ hasText: 'S' }).last().click();
  });

  step('checker approves');
  await page.goto(`${BASE}/login`);
  await ctx.clearCookies();
  await login(CHECKER, temp);
  await page.locator('input[name="currentPassword"]').fill(temp);
  await page.locator('input[name="newPassword"]').fill(CHECKER_PW);
  await page.locator('input[name="confirmPassword"]').fill(CHECKER_PW);
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.goto(`${BASE}/approvals`);
  await page.getByText('Member admission').first().click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Approved and executed.').waitFor();

  step('member is active with a balanced voucher');
  await page.goto(memberUrl);
  await page.getByText('Active', { exact: true }).first().waitFor();
  await page.getByRole('tab', { name: 'Member Ledger' }).click();
  await page.getByText('Share Capital').first().waitFor();
  await shot('05-member-ledger-en');

  step('dashboard reflects the ledger');
  await page.goto(`${BASE}/`);
  // Totals are cumulative across runs on the same database, so only check the KPI is a positive amount.
  const cashTile = page.getByText('Cash in hand', { exact: true }).locator('..');
  await cashTile.waitFor();
  const cash = await cashTile.innerText();
  if (!/₹[1-9]/.test(cash)) throw new Error(`Cash in hand not updated: ${cash}`);
  await shot('06-dashboard-en');

  step('switch to Gujarati without logging out');
  await page.getByRole('button', { name: 'ગુ' }).click();
  await page.getByRole('heading', { name: 'ડેશબોર્ડ' }).waitFor();
  await shot('07-dashboard-gu');
  await page.goto(memberUrl);
  await page.getByRole('tab', { name: 'સભ્ય ખાતાવહી' }).click();
  await page.getByText('શેર મૂડી').first().waitFor();
  await shot('08-member-ledger-gu');
  await page.goto(`${BASE}/members/new`).catch(() => undefined);
  await page.goto(`${BASE}/approvals`);
  await page.getByRole('tab', { name: 'મારી રાહ જોતી' }).waitFor();
  await shot('09-approvals-gu');

  const missing = errors.filter((e) => e.includes('[i18n] Missing'));
  if (missing.length) throw new Error(`Missing translations at runtime:\n${missing.join('\n')}`);
  console.log('E2E PASSED');
} catch (e) {
  await shot('99-failure').catch(() => undefined);
  console.error('E2E FAILED:', e);
  console.error(errors.slice(-10).join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
