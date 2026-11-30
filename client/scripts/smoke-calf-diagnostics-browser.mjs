import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const fakeUser = { id: 'audit-browser-user', farmId: 'audit-browser-fixture', farmName: '検証専用農場', name: 'Test', role: 'owner', active: true, plan: 'free' };
    localStorage.setItem('farmpro.authUser', JSON.stringify(fakeUser));
    localStorage.setItem('farmpro.authToken', 'local-browser-fixture-not-real');
    localStorage.setItem('farmpro.plan', 'free');
  });
  await context.route('**/api/**', async (route) => {
    // Never connect to an external backend during this browser-only smoke test.
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: { id: 'audit-browser-user', farmId: 'audit-browser-fixture', farmName: '検証専用農場', name: 'Test', role: 'owner', active: true, plan: 'free' } }) });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:4173/calves', { waitUntil: 'domcontentloaded' });
  const localButton = page.getByRole('button', { name: '端末内の子牛記録を確認（読み取りのみ）' });
  await localButton.waitFor({ state: 'visible', timeout: 20000 });
  await localButton.click();
  await page.getByText('端末内データ確認（保存・同期しません）').waitFor({ state: 'visible', timeout: 12000 });
  await page.getByRole('button', { name: '端末内の子牛記録を閉じる' }).click();
  await page.getByText('端末内データ確認（保存・同期しません）').waitFor({ state: 'hidden' });
  assert.equal(errors.length, 0, 'Browser errors: ' + errors.join('; '));
  console.log('Calf audit browser smoke passed: readonly diagnostic opens and closes on isolated fixture.');
  await context.close();
} finally {
  await browser.close();
}
