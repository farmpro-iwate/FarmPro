import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const root = new URL('../test-artifacts/', import.meta.url);
await mkdir(root, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  let apiRequests = 0;
  await page.route('**/api/**', route => { apiRequests += 1; return route.abort(); });
  page.on('pageerror', error => { console.error('Browser page error:', error.message); });
  await page.goto('http://127.0.0.1:5173/browser-expense-smoke.html', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.smokeReady || window.smokeError, { timeout: 30000 });
  const error = await page.evaluate(() => window.smokeError);
  if (error) throw new Error(error);
  await page.getByRole('heading', { name: '経費管理' }).waitFor();

  const month = page.getByLabel('対象月');
  await month.fill('2026-11');
  await page.getByText('架空の飼料購入').filter({ visible: true }).first().waitFor();
  assert.equal(await page.getByText('妊娠鑑定（診療費）').filter({ visible: true }).count(), 0);
  assert.match(await page.getByText('経費合計：').filter({ visible: true }).first().locator('..').innerText(), /5,000円/);
  await page.screenshot({ path: new URL('expenses-2026-11.png', root).pathname, fullPage: true });

  await month.fill('2026-12');
  await page.getByText('妊娠鑑定（診療費）').filter({ visible: true }).first().waitFor();
  assert.equal(await page.getByText('架空の飼料購入').filter({ visible: true }).count(), 0);
  await page.getByText('金額未確定：1件').filter({ visible: true }).first().waitFor();
  await page.evaluate(() => window.smokeChangeCost('2700'));
  await page.getByText('金額未確定：0件').filter({ visible: true }).first().waitFor();
  await page.getByText('2,700円').filter({ visible: true }).first().waitFor();
  await page.screenshot({ path: new URL('expenses-2026-12.png', root).pathname, fullPage: true });

  await page.getByRole('button', { name: '全期間' }).click();
  await page.getByText('架空の飼料購入').filter({ visible: true }).first().waitFor();
  await page.getByText('妊娠鑑定（診療費）').filter({ visible: true }).first().waitFor();
  assert.match(await page.getByText('経費合計：').filter({ visible: true }).first().locator('..').innerText(), /7,700円/);
  // Mobile-sized Chromium viewport: the expense list switches to cards, not the desktop table.
  await page.setViewportSize({ width: 390, height: 844 });
  await month.fill('2026-12');
  await page.getByText('妊娠鑑定（診療費）').filter({ visible: true }).first().waitFor();
  await page.getByText('2,700円').filter({ visible: true }).first().waitFor();
  await page.getByRole('link', { name: '編集' }).filter({ visible: true }).first().waitFor();
  await page.getByRole('button', { name: '前月' }).waitFor();
  await page.screenshot({ path: new URL('expenses-2026-12-mobile.png', root).pathname, fullPage: true });
  await page.getByRole('button', { name: '前月' }).click();
  await page.getByText('架空の飼料購入').filter({ visible: true }).first().waitFor();
  assert.equal(await page.getByText('妊娠鑑定（診療費）').filter({ visible: true }).count(), 0);
  await page.screenshot({ path: new URL('expenses-2026-11-mobile.png', root).pathname, fullPage: true });
  assert.equal(apiRequests, 0, 'Free browser smoke must never request cloud APIs');
  console.log('PASS: isolated desktop/mobile Chromium verified month changes, pregnancy expense edit, totals, zero cloud API requests.');
} finally {
  await browser.close();
}
