import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const farmId = 'browser-sync-fixture';
const email = 'browser-sync@example.invalid';
const initialName = '自動試験の牛・初回';
const mobileName = '自動試験の牛・スマホ変更';
const pendingName = '自動試験の牛・PC未同期変更';
const newestName = '自動試験の牛・最新スマホ変更';
const identificationNumber = '1234567890';
const earTag = 'TEST-001';

function fixturePath(sandbox) {
  return join(sandbox, 'farms', farmId, 'cattle-record-sync.json');
}

// Only called with the new private temporary directory created by release-smoke.
export function seedBrowserFixture(sandbox) {
  const password = randomBytes(24).toString('hex');
  const passwordSalt = randomBytes(16).toString('hex');
  const passwordHash = scryptSync(password, passwordSalt, 64).toString('hex');
  const user = {
    id: 'browser-sync-owner', farmId, farmName: '架空の試験農場',
    name: '自動試験', email, plan: 'standard', role: 'owner',
    active: true, passwordSalt, passwordHash,
  };
  writeFileSync(join(sandbox, 'users.json'), JSON.stringify([user]), { flag: 'wx' });
  mkdirSync(join(sandbox, 'farms', farmId), { recursive: true });
  writeFileSync(fixturePath(sandbox), '[]', { flag: 'wx' });
  return { email, password };
}

function readCloud(sandbox) {
  const rows = JSON.parse(readFileSync(fixturePath(sandbox), 'utf8'));
  assert.ok(Array.isArray(rows), 'cattle sync store must be an array');
  return rows;
}

async function waitForCloud(sandbox, name) {
  for (let i = 0; i < 80; i++) {
    const rows = readCloud(sandbox);
    if (rows.length === 1 && rows[0].name === name) return rows[0];
    await delay(250);
  }
  throw new Error('Cloud did not converge to exactly one expected cattle record: ' + name);
}

async function routeLocalOnly(context, origin) {
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    return route.abort('blockedbyclient');
  });
}

async function signIn(page, origin, account) {
  await page.goto(origin + '/login');
  await page.getByLabel('メールアドレス', { exact: false }).fill(account.email);
  await page.getByLabel('パスワード', { exact: false }).fill(account.password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await page.waitForURL(origin + '/', { timeout: 30_000 });
}

async function showOneCattle(page, name) {
  const visible = page.getByText(name, { exact: true }).filter({ visible: true });
  await visible.waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await visible.count(), 1, 'one visible cattle, not a duplicate');
  await page.getByText('表示：1件 / 全1件', { exact: true }).waitFor({ state: 'visible' });
}

async function newCattle(page, name) {
  await page.getByRole('link', { name: '新規登録', exact: true }).click();
  await page.getByLabel('耳標番号').fill(earTag);
  await page.getByLabel('個体識別番号').fill(identificationNumber);
  await page.getByLabel('名号').fill(name);
  await page.getByLabel('生年月日（西暦）').fill('2024-01-01');
}

async function openEdit(page, name, mobile) {
  if (mobile) {
    await page.getByRole('link', { name: '編集', exact: true }).click();
  } else {
    await page.getByRole('button', { name: name + 'の操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '編集', exact: true }).click();
  }
  await page.getByLabel('名号').waitFor({ state: 'visible' });
  assert.equal(await page.getByLabel('名号').inputValue(), name);
}

async function save(page) {
  await page.getByRole('button', { name: '保存', exact: true }).click();
}

async function verifyHomeAnnouncement(page, origin, label) {
  const announcement = page.getByRole('region', { name: 'お知らせ', exact: true });
  await announcement.waitFor({ state: 'visible' });
  assert.equal(await announcement.count(), 1, label + ': one announcement region');
  const notices = [
    {
      title: '任意の利用状況集計について', publishedOn: '2026-12-24',
      copy: ['Free版の使いやすさやStandard版の案内を改善するため、利用状況を集計します。Free登録数は既存アカウント情報から集計し、その他の計測は初期状態OFFで、本人の同意がある場合だけ行います。',
        '牛の登録有無・繁殖雌牛10頭上限の到達有無・記録保存日・Standard案内の閲覧・確認できた移行日を計測します。牛の個体情報、農場の経営情報、記録内容は収集しません。',
        '設定画面の「利用状況の集計」で詳細を確認でき、同意・取消は任意です。同意しなくても機能・料金・利用条件は変わりません。'],
    },
    {
      title: '飼料在庫管理が使いやすくなりました', publishedOn: '2026-12-27',
      copy: ['在庫状況の各カードから入庫・出庫・記録の修正・棚卸ができます。QRの発行や読み取りは不要です。',
        '月末棚卸も各飼料カードから行えます。これまでの飼料記録と発行済みQRは保持されます。'],
    },
    {
      title: 'QR管理を開始しました', publishedOn: '2026-12-21',
      copy: ['牛房のQRをスマホで読み取ると、牛房の一覧から牛を選んでカルテを開けます。',
        'Standard・Pro向けの有料オプション', '880円', '銀行振込：年額9,680円（税込）'],
    },
  ];
  const fits = () => announcement.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.scrollWidth <= element.clientWidth + 1 && rect.left >= -1 && rect.right <= innerWidth + 1;
  });
  const headers = notices.map(n => announcement.getByRole('button', { name: new RegExp(n.title) }));
  assert.equal(await announcement.getByRole('button').count(), 3, label + ': three headlines');
  assert.equal(await announcement.getByRole('link').count(), 0, label + ': no links initially');
  const now = await page.evaluate(() => Date.now());
  for (let i = 0; i < notices.length; i++) {
    const button = headers[i];
    assert.equal(await button.getAttribute('aria-expanded'), 'false', label + ': initially collapsed');
    assert.ok((await button.boundingBox()).height >= 44, label + ': accessible headline touch area');
    const published = Date.parse(notices[i].publishedOn + 'T00:00:00+09:00');
    const expectedNew = now >= published && now < published + 7 * 24 * 60 * 60 * 1000;
    assert.equal(await button.getByText('NEW', { exact: true }).count(), Number(expectedNew), label + ': NEW only for recent announcements');
    for (const copy of notices[i].copy) {
      assert.equal(await announcement.getByText(copy, { exact: true }).isVisible(), false, label + ': detail hidden initially');
    }
  }
  assert.ok(await fits(), label + ': collapsed announcement fits viewport');
  const previewDir = process.env.FARMPRO_HOME_PREVIEW_DIR;
  if (previewDir) {
    mkdirSync(previewDir, { recursive: true });
    await page.getByRole('region', { name: '利用者サポート', exact: true }).screenshot({ path: join(previewDir, label + '.png'), animations: 'disabled' });
  }
  const collapsedHeight = (await announcement.boundingBox()).height;
  for (let i = 0; i < notices.length; i++) {
    await headers[i].click();
    assert.equal(await headers[i].getAttribute('aria-expanded'), 'true', label + ': opens inline');
    for (const copy of notices[i].copy) {
      assert.ok(await announcement.getByText(copy, { exact: true }).isVisible(), label + ': visible expanded copy: ' + copy);
    }
    assert.ok(await fits(), label + ': expanded announcement fits viewport');
    assert.equal(page.url(), origin + '/', label + ': expansion remains on home');
  }
  assert.ok((await announcement.boundingBox()).height > collapsedHeight, label + ': details expand');
  const link = announcement.getByRole('link', { name: '4コマを見る', exact: true });
  const settings = announcement.getByRole('link', { name: '利用状況の集計（設定画面）へ', exact: true });
  assert.equal(await announcement.getByRole('link').count(), 2, label + ': only comic and settings links');
  assert.equal(await link.getAttribute('href'), 'https://farmpro-app.jp/#qr-comic');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(await settings.getAttribute('href'), '/settings');
  assert.ok((await link.boundingBox()).height >= 44, label + ': accessible comic touch area');
  assert.ok((await settings.boundingBox()).height >= 44, label + ': accessible settings touch area');
  assert.equal(await announcement.getByRole('img').count(), 0, label + ': no embedded comic');
  assert.equal(await page.getByRole('link', { name: '新機能・改善のお知らせ', exact: true }).count(), 0);
  if (previewDir) {
    await page.getByRole('region', { name: '利用者サポート', exact: true }).screenshot({ path: join(previewDir, label + '-expanded.png'), animations: 'disabled' });
  }
  for (const button of headers) {
    await button.click();
    assert.equal(await button.getAttribute('aria-expanded'), 'false', label + ': closes inline');
  }
  assert.equal(await announcement.getByRole('link').count(), 0, label + ': links hidden again');
  assert.ok(Math.abs((await announcement.boundingBox()).height - collapsedHeight) < 2, label + ': restores compact layout');
  assert.ok(await fits(), label + ': re-collapsed announcement fits viewport');
  // Navigate only via explicit link; never change consent or collection flags.
  await headers[0].click();
  await settings.click();
  await page.waitForURL(origin + '/settings');
  await page.getByText('利用状況の集計への協力（任意）', { exact: true }).waitFor({ state: 'visible' });
  await page.goto(origin + '/');
  await announcement.waitFor({ state: 'visible' });
  for (const button of headers) {
    assert.equal(await button.getAttribute('aria-expanded'), 'false', label + ': returning home resets to headlines');
  }
  console.log('Home announcement: ' + label + ' ' + page.viewportSize().width + 'px passed');
}

// Reproduce the no-response startup failure without using production or
// changing the signed-in fixture. Hold the request until the cattle UI is
// actually available; an artificial response cannot make the test pass.
async function openCattleWithStalledAuth(page, origin) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let intercepted = false;
  const handler = async route => {
    intercepted = true;
    await held;
    await route.continue().catch(() => undefined);
  };
  await page.route('**/api/auth/me', handler, { times: 1 });
  try {
    await page.goto(origin + '/cattle');
    await page.waitForURL(origin + '/cattle');
    await page.getByText('表示：0件 / 全0件', { exact: true }).waitFor({ state: 'visible' });
    assert.ok(intercepted, 'startup auth request must actually have been held');
    assert.equal(await page.evaluate(() => Boolean(localStorage.getItem('farmpro.authToken'))), true);
    await page.getByText('読み込み中...', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await page.getByText('表示：0件 / 全0件', { exact: true }).count(), 1);
    console.log('Browser sync: cattle list opens while startup auth response is stalled');
  } finally {
    release();
    await page.unroute('**/api/auth/me', handler);
  }
}

function observeStartup(page) {
  const events = [];
  const record = (entry) => { events.push(entry); if (events.length > 20) events.shift(); };
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/me' || request.isNavigationRequest()) record({ path, event: 'request' });
  });
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path === '/api/auth/me' || response.request().isNavigationRequest()) record({ path, status: response.status() });
  });
  page.on('requestfailed', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/me' || request.isNavigationRequest()) record({ path, event: 'failed' });
  });
  return async () => {
    const state = await page.evaluate(() => ({
      path: location.pathname,
      headings: [...document.querySelectorAll('h1,h2')].map(element => element.textContent),
      ready: document.readyState,
    })).catch(() => ({ unavailable: true }));
    console.log('Browser startup diagnostic:', JSON.stringify({ state, events }));
  };
}

export async function runBrowserSyncSmoke({ origin, sandbox, account, playwrightModule }) {
  const local = new URL(origin);
  assert.equal(local.hostname, '127.0.0.1', 'browser verification must never target production');
  assert.equal(local.protocol, 'http:');
  assert.ok(playwrightModule && isAbsolute(playwrightModule), 'pinned Playwright module required');
  const { chromium, webkit, devices } = await import(pathToFileURL(playwrightModule).href);
  let desktop, mobileBrowser, pcStartupDiagnostic, phoneStartupDiagnostic;
  try {
    desktop = await chromium.launch({ headless: true });
    mobileBrowser = await webkit.launch({ headless: true });
    const pcContext = await desktop.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const phoneContext = await mobileBrowser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block' });
    await routeLocalOnly(pcContext, origin);
    await routeLocalOnly(phoneContext, origin);
    const pc = await pcContext.newPage();
    const phone = await phoneContext.newPage();
    pcStartupDiagnostic = observeStartup(pc);
    phoneStartupDiagnostic = observeStartup(phone);
    pc.setDefaultTimeout(20_000);
    phone.setDefaultTimeout(20_000);
    const pageErrors = [];
    pc.on('pageerror', error => pageErrors.push('PC: ' + error.message));
    phone.on('pageerror', error => pageErrors.push('phone: ' + error.message));

    // Both browsers authenticate independently through the real login form.
    await signIn(pc, origin, account);
    await signIn(phone, origin, account);
    await verifyHomeAnnouncement(phone, origin, 'iphone-home');
    await verifyHomeAnnouncement(pc, origin, 'desktop-home');
    const androidContext = await desktop.newContext({ ...devices['Pixel 5'], serviceWorkers: 'block' });
    try {
      await routeLocalOnly(androidContext, origin);
      const android = await androidContext.newPage();
      await signIn(android, origin, account);
      await verifyHomeAnnouncement(android, origin, 'android-home');
      await android.setViewportSize({ width: 360, height: 800 });
      await verifyHomeAnnouncement(android, origin, 'narrow-home');
    } finally {
      await androidContext.close();
    }
    await openCattleWithStalledAuth(pc, origin);
    await newCattle(pc, initialName);

    // Real disconnected Chromium context: locally save first, never report cloud success.
    await pcContext.setOffline(true);
    assert.equal(await pc.evaluate(() => navigator.onLine), false);
    await save(pc);
    await pc.getByText('この端末には登録しました', { exact: true }).waitFor({ state: 'visible' });
    assert.deepEqual(readCloud(sandbox), [], 'offline save must not reach cloud');
    await pcContext.setOffline(false);
    await pc.getByRole('link', { name: '戻る', exact: true }).click();
    await pc.waitForURL(origin + '/cattle');
    const first = await waitForCloud(sandbox, initialName);
    assert.match(first.animalUid, /^[0-9a-f-]{36}$/i);
    assert.equal(first.identificationNumber, identificationNumber);
    await showOneCattle(pc, initialName);
    await pc.getByText(/クラウド同期が完了していない牛が/).waitFor({ state: 'hidden' });
    console.log('Browser sync: offline form save, reconnect, exactly one acknowledged cloud record passed');

    // Independent mobile WebKit/IndexedDB receives it and changes it through the UI.
    await phone.goto(origin + '/cattle');
    await showOneCattle(phone, initialName);
    await openEdit(phone, initialName, true);
    await phone.getByLabel('名号').fill(mobileName);
    await save(phone);
    await phone.waitForURL(origin + '/cattle', { timeout: 30_000 });
    const edited = await waitForCloud(sandbox, mobileName);
    assert.equal(edited.id, first.id);
    assert.equal(edited.animalUid, first.animalUid);
    await pc.reload();
    await showOneCattle(pc, mobileName);
    console.log('Browser sync: mobile receives, edits, desktop reload receives same identity passed');

    // PC's offline edit and the phone's later online edit conflict.
    await openEdit(pc, mobileName, false);
    await pcContext.setOffline(true);
    await pc.getByLabel('名号').fill(pendingName);
    await save(pc);
    await pc.getByText('この端末のデータは更新しました', { exact: true }).waitFor({ state: 'visible' });
    assert.equal(readCloud(sandbox)[0].name, mobileName);

    await showOneCattle(phone, mobileName);
    await openEdit(phone, mobileName, true);
    await phone.getByLabel('名号').fill(newestName);
    await save(phone);
    await phone.waitForURL(origin + '/cattle', { timeout: 30_000 });
    const newest = await waitForCloud(sandbox, newestName);
    assert.equal(newest.id, first.id);
    assert.equal(newest.animalUid, first.animalUid);

    await pcContext.setOffline(false);
    await pc.getByRole('link', { name: '戻る', exact: true }).click();
    await pc.waitForURL(origin + '/cattle');
    // Must actually attempt a retry and report the *conflict*, not just a network error.
    await pc.getByText(/未確認の違いがあります/).waitFor({ state: 'visible', timeout: 30_000 });
    await showOneCattle(pc, pendingName);
    await pc.reload();
    await showOneCattle(pc, pendingName);
    await pc.getByText(/クラウド同期が完了していない牛が1頭/).waitFor({ state: 'visible' });
    await phone.reload();
    await showOneCattle(phone, newestName);
    assert.deepEqual(readCloud(sandbox), [newest], 'stale PC edit must never overwrite or duplicate cloud record');
    assert.deepEqual(pageErrors, [], 'no uncaught browser errors during the workflows');
    console.log('Browser sync: stale edit retained on PC, latest phone revision protected, no duplicate passed');
  } catch (error) {
    await pcStartupDiagnostic?.();
    await phoneStartupDiagnostic?.();
    throw error;
  } finally {
    await Promise.allSettled([desktop?.close(), mobileBrowser?.close()].filter(Boolean));
  }
}
