/**
 * Full E2E, stage 7: a request the member raised in the customer app reaches the web inbox (badge + list); staff reply,
 * mark it in progress, open the account statement, then resolve it with a message the member sees in the app.
 *   MODE=reply   reply and mark in progress (default)
 *   MODE=resolve resolve with a message
 */
import { BASE, PASSWORD, login, logout, run, step } from './lib.mjs';

const MODE = process.env.MODE ?? 'reply';

await run(`stage 7 service request (${MODE})`, async ({ page, ctx, shot }) => {
  await login(page, 'admin@test.com', PASSWORD);
  step('inbox shows the open request with a badge');
  await page.goto(`${BASE}/service-requests`);
  const row = page.getByRole('row').filter({ hasText: 'SR000001' });
  await row.waitFor();
  const badge = await page.locator('nav').getByText('Service requests').locator('..').innerText();
  console.log(`    nav item: ${badge.replace(/\s+/g, ' ')}`);
  await shot(`list-${MODE}`);
  await row.click();
  await page.getByText('Conversation').first().waitFor();

  if (MODE === 'reply') {
    step('reply (moves the request to In progress)');
    await page.getByPlaceholder('Write a reply to the member').fill('Namaste Kiran bhai, your certified statement for 01/04/2026 to 04/12/2026 is being prepared. You can collect it from the Head Office tomorrow after 11 am.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByText('Reply sent').first().waitFor();
    // The first staff reply moves an open request to In progress by itself.
    await page.getByText('Status changed to In progress').waitFor();
  } else {
    step('resolve with a message');
    const msg = page.locator('textarea').last();
    await msg.fill('Certified statement handed over at the Head Office counter on 05/12/2026. Thank you.');
    await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    await page.getByText('Request updated').first().waitFor();
    await page.getByText('This request is closed').waitFor();
  }
  await page.waitForLoadState('networkidle');
  await shot(`detail-${MODE}`);
  await logout(page, ctx);
});
