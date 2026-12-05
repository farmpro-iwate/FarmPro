import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';

const url = 'http://127.0.0.1:4173';
const out = 'test-artifacts/pregnancy-list-browser';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const stores = [
  'settings','masters','cattle','calves','breedings','calvings','treatments',
  'vaccines','blvTests','schedules','activityRecords','feedings','feedingGuide',
  'feedingAlertActions','feedInventory','supplyInventory','fatteningTransitions',
  'sales','expenses','photos','metadata',
];

function assert(value, message) {
  if (!value) throw new Error(message);
}

try {
  // Never contact the deployed service; all testing stays on local Vite preview.
  await page.route('**/api/auth/me', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({
      user: { id: 'synthetic-user', farmId: 'isolated-browser-smoke',
        farmName: 'テスト農場', name: 'テスト担当', role: 'owner', active: true, plan: 'free' },
    }),
  }));
  await page.route('**/api/**', route => route.fulfill({
    status: 404, contentType: 'application/json', body: '{}',
  }));
  await page.goto(url + '/login', { waitUntil: 'domcontentloaded' });
  const before = await page.evaluate(async (names) => {
    const farmId = 'isolated-browser-smoke';
    localStorage.setItem('farmpro.authToken', 'offline-fixture-only');
    localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'synthetic-user', farmId, farmName: 'テスト農場', name: 'テスト担当',
      role: 'owner', active: true, plan: 'free',
    }));
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('farmpro-local-farm-' + encodeURIComponent(farmId), 5);
      req.onupgradeneeded = () => {
        for (const name of names) if (!req.result.objectStoreNames.contains(name))
          req.result.createObjectStore(name, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const breedings = Array.from({ length: 11 }, (_, i) => ({
      id: 'smoke-cycle-' + (i + 1),
      recordKind: 'standard',
      cowEarTag: String(i + 1).padStart(4, '0'),
      cowName: '模擬牛' + (i + 1),
      breedingMethod: '種付',
      breedingStatus: '受胎',
      pregnancyCheckDate: '2026-01-01',
      pregnancyResult: '受胎',
    }));
    const calvings = [{ id: 'smoke-calving', breedingId: 'smoke-cycle-1',
      cowName: '模擬牛1', actualCalvingDate: '2026-11-11' }];
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['breedings', 'calvings'], 'readwrite');
      for (const row of breedings) tx.objectStore('breedings').put(row);
      for (const row of calvings) tx.objectStore('calvings').put(row);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { breedings, calvings };
  }, stores);
  await page.goto(url + '/pregnancy-checks', { waitUntil: 'domcontentloaded' });
  try {
    await page.getByRole('heading', { name: '妊娠鑑定一覧' }).waitFor({ timeout: 15000 });
  } catch (error) {
    console.error('Navigation check:', { url: page.url(), body: (await page.locator('body').innerText()).slice(0, 1200) });
    throw error;
  }
  await page.getByRole('link', { name: '見る・修正' }).first().waitFor({ timeout: 15000 });
  const links = page.getByRole('link', { name: '見る・修正' });
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('a')).filter(
      a => a.textContent?.trim() === '見る・修正');
    return rows.length === 10;
  }, { timeout: 15000 });
  assert(await links.count() === 10, 'Expected exactly 10 editable entries');
  assert(await page.getByText(/模擬牛1(?:$|\s)/).count() === 0,
    'Calved cycle is still shown');
  assert(await page.getByText(/模擬牛2(?:$|\s)/).count() > 0,
    'Unrelated cycle is missing');
  await page.screenshot({ path: out + '/pregnancy-list.png', fullPage: true });
  const after = await page.evaluate(async () => {
    const farmId = 'isolated-browser-smoke';
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('farmpro-local-farm-' + encodeURIComponent(farmId), 5);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(['breedings', 'calvings'], 'readonly');
      const result = {};
      for (const name of ['breedings', 'calvings']) {
        const req = tx.objectStore(name).getAll();
        req.onsuccess = () => {
          result[name] = req.result;
          if (Object.keys(result).length === 2) resolve(result);
        };
        req.onerror = () => reject(req.error);
      }
    });
    db.close();
    return rows;
  });
  const byId = (a, b) => JSON.stringify([...a].sort((x, y) => String(x.id).localeCompare(String(y.id))))
    === JSON.stringify([...b].sort((x, y) => String(x.id).localeCompare(String(y.id))));
  assert(byId(before.breedings, after.breedings), 'Breeding data mutated while viewing');
  assert(byId(before.calvings, after.calvings), 'Calving data mutated while viewing');
  console.log('PASS: real Chromium rendered 10 of 11 synthetic cycles; records unchanged');
} catch (error) {
  await page.screenshot({ path: out + '/failure.png', fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
