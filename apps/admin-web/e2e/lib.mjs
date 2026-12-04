/**
 * Shared helpers for the full end-to-end UI scripts (e2e/full-*.e2e.mjs). Everything is driven through the
 * admin web UI the way a society user would do it; nothing is written to the database directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

export const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
export const OUT = process.env.OUT ?? './e2e-out/full';
export const PASSWORD = process.env.E2E_PASSWORD ?? 'Admin@1234';
export const STATE_FILE = path.join(OUT, 'state.json');
fs.mkdirSync(OUT, { recursive: true });

export function loadState() {
  return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
}
export function saveState(patch) {
  const next = { ...loadState(), ...patch };
  fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2));
  return next;
}

export const today = () => new Date().toISOString().slice(0, 10);

export async function start() {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: process.env.HEADED ? false : true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  const issues = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().includes('/api/v1/') && r.status() >= 500) issues.push(`${r.status()} ${r.request().method()} ${r.url()}`);
  });
  let n = 0;
  const shot = (name) => page.screenshot({ path: path.join(OUT, `${path.basename(process.argv[1]).split('.')[0]}-${String(++n).padStart(2, '0')}-${name}.png`), fullPage: true });
  return { browser, ctx, page, errors, issues, shot };
}

export const step = (s) => console.log(`• ${s}`);

/** Sign in; when the account must change its password (first login / temporary password), change it to `next`. */
export async function login(page, user, pw, next = PASSWORD) {
  await page.goto(`${BASE}/login`);
  await page.locator('input[name="username"]').fill(user);
  await page.locator('input[name="password"]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const change = page.locator('input[name="newPassword"]');
  const shell = page.locator('header');
  const setup = page.getByRole('heading', { name: 'Set up your society' });
  const bad = page.getByRole('alert');
  await Promise.any([change.waitFor(), shell.waitFor(), setup.waitFor(), bad.waitFor()]);
  if (await change.isVisible()) {
    await page.locator('input[name="currentPassword"]').fill(pw);
    await change.fill(next);
    await page.locator('input[name="confirmPassword"]').fill(next);
    await page.getByRole('button', { name: 'Change password' }).click();
    await Promise.any([shell.waitFor(), setup.waitFor()]);
    return 'changed';
  }
  if (!(await shell.isVisible()) && !(await setup.isVisible())) throw new Error(`login failed for ${user}: ${await bad.innerText()}`);
  return 'ok';
}

export async function logout(page, ctx) {
  const direct = page.getByRole('button', { name: 'Sign out' });
  if (!(await direct.isVisible().catch(() => false))) await page.locator('header div.relative > button').last().click().catch(() => undefined);
  await direct.click().catch(() => undefined);
  await page.locator('input[name="username"]').waitFor().catch(() => undefined);
  await ctx.clearCookies();
}

/** Wait for the toast / alert text and fail fast if an error alert appears instead. */
export async function expectSuccess(page, text) {
  const ok = page.getByText(text).first();
  const err = page.locator('[role="alert"]').filter({ hasNotText: text }).first();
  await Promise.race([ok.waitFor(), err.waitFor({ state: 'visible' }).then(async () => { throw new Error(`error alert: ${await err.innerText()}`); })]);
}

export async function finish(ctxs, name) {
  const { browser, errors, issues, shot } = ctxs;
  const missing = errors.filter((e) => e.includes('[i18n] Missing') || e.includes('missingKey'));
  if (issues.length) console.log(`API 5xx responses:\n${issues.join('\n')}`);
  if (missing.length) console.log(`Missing translations:\n${missing.join('\n')}`);
  await browser.close();
  console.log(`${name}: done`);
}

export async function run(name, fn) {
  const c = await start();
  try {
    await fn(c);
    await finish(c, name);
    console.log(`${name} PASSED`);
  } catch (e) {
    await c.shot('failure').catch(() => undefined);
    console.error(`${name} FAILED:`, e);
    console.error(c.errors.slice(-10).join('\n'));
    if (c.issues.length) console.error(c.issues.join('\n'));
    await c.browser.close();
    process.exitCode = 1;
  }
}

/** Fill named fields inside `scope` in insertion order: checkboxes take booleans, selects take a value or {label}. */
export async function fillForm(scope, values) {
  for (const [name, value] of Object.entries(values)) {
    const el = scope.locator(`[name="${name}"]`).first();
    await el.waitFor({ state: 'attached' });
    const tag = await el.evaluate((e) => e.tagName.toLowerCase());
    const type = await el.getAttribute('type');
    if (type === 'checkbox') await el.setChecked(!!value);
    else if (tag === 'select') await el.selectOption(typeof value === 'object' ? value : String(value));
    else await el.fill(String(value));
  }
}

/** Submit a modal form and wait for it to close; throw the form's error text if it stays open. */
export async function saveDialog(page, button = 'Save') {
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: button, exact: true }).click();
  try {
    await dlg.waitFor({ state: 'detached', timeout: 15000 });
  } catch {
    const msgs = await dlg.locator('[role="alert"], p.text-red-600, .text-red-600').allInnerTexts();
    throw new Error(`dialog did not close: ${msgs.filter((m) => m.trim() && m.trim() !== '*').join(' | ')}`);
  }
}

/** As the signed-in checker, approve every pending request in the inbox; returns the action labels approved. */
export async function approveAll(page, shot, remarks = 'Verified documents and amounts; approved.') {
  const done = [];
  for (let i = 0; i < 30; i++) {
    await page.goto(`${BASE}/approvals`);
    await page.waitForLoadState('networkidle');
    const rows = page.locator('tbody tr').filter({ hasNot: page.locator('td[colspan]') });
    if (!(await rows.count())) break;
    const label = (await rows.first().innerText()).replace(/\s+/g, ' ').trim();
    await rows.first().click();
    await page.getByRole('button', { name: 'Approve', exact: true }).waitFor();
    await page.locator('textarea').last().fill(remarks);
    if (shot && i === 0) await shot('approval-detail');
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    const ok = page.getByText('Approved and executed.');
    const err = page.locator('[role="alert"]').filter({ hasNotText: 'Approved and executed.' });
    await Promise.any([ok.waitFor(), err.first().waitFor()]);
    if (!(await ok.isVisible())) throw new Error(`approval failed for "${label}": ${await err.first().innerText()}`);
    done.push(label);
    console.log(`    approved: ${label.slice(0, 110)}`);
  }
  return done;
}
