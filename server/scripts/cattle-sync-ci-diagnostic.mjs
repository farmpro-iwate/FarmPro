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
  await page.getByRole('region', {name: 'お知らせ', exact:true}).getByRole('button',{name:/任意の利用状況集計について/}).click();
  await page.getByRole('link', {name:'利用状況の集計（設定画面）へ',exact:true}).click();
  await page.waitForURL(origin+'/settings');
  await page.getByText('利用状況の集計への協力（任意）',{exact:true}).waitFor({state:'visible'});
  await page.goto(origin+'/');
  await page.getByRole('region',{name:'お知らせ',exact:true}).waitFor({state:'visible'});
}
function observe(page, label) {
 const events=[];
 const add=(kind, entry)=>{events.push({kind,...entry});if(events.length>150)events.shift();};
 page.on('pageerror', e=>add('pageerror',{message:e.message.slice(0,300)}));
 page.on('console', m=>{if(['error','warning'].includes(m.type()))add('console',{type:m.type(),message:m.text().slice(0,300)});});
 page.on('response', r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/')||r.request().isNavigationRequest())add('response',{path:u.pathname,status:r.status()});});
 page.on('requestfailed', r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/')||r.isNavigationRequest())add('failed',{path:u.pathname,error:r.failure()?.errorText});});
 return async()=>{
  let state;
  try{state=await page.evaluate(()=>({path:location.pathname,ready:document.readyState,tokenPresent:!!localStorage.getItem('farmpro.authToken'),fixture:JSON.parse(localStorage.getItem('farmpro.authUser')||'null')?.id==='browser-sync-owner',visibility:document.visibilityState,hiddenRoots:[...document.querySelectorAll('[aria-hidden=true]')].filter(e=>e.id==='root').length,headings:[...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(e=>e.textContent),body:document.body.innerText.slice(0,300)}));}
  catch(e){state={error:e.message};}
  console.log('DIAGNOSTIC '+label+' '+JSON.stringify({state,events:events.slice(-25)}));
 };
}

export async function runBrowserSyncSmoke({ origin, sandbox, account, playwrightModule }) {
  const local = new URL(origin);
  assert.equal(local.hostname, '127.0.0.1', 'browser verification must never target production');
  assert.equal(local.protocol, 'http:');
  assert.ok(playwrightModule && isAbsolute(playwrightModule), 'pinned Playwright module required');
  const { chromium, webkit, devices } = await import(pathToFileURL(playwrightModule).href);
  let desktop, mobileBrowser, dumpPc, dumpPhone;
  try {
    desktop = await chromium.launch({ headless: true });
    mobileBrowser = await webkit.launch({ headless: true });
    const pcContext = await desktop.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const phoneContext = await mobileBrowser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block' });
    await routeLocalOnly(pcContext, origin);
    await routeLocalOnly(phoneContext, origin);
    const pc = await pcContext.newPage();
    const phone = await phoneContext.newPage();
    dumpPc=observe(pc,'PC'); dumpPhone=observe(phone,'phone');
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
    console.log('Starting cattle route');
    await pc.goto(origin + '/cattle');
    console.log('Cattle navigation returned', new URL(pc.url()).pathname);
    await pc.getByText('表示：0件 / 全0件', { exact: true }).waitFor({ state: 'visible' });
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
  } catch (error) { await dumpPc?.(); await dumpPhone?.(); throw error; } finally {
    await Promise.allSettled([desktop?.close(), mobileBrowser?.close()].filter(Boolean));
  }
}
