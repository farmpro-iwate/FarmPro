import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export function seedFeedQrDeniedFixture(sandbox) {
  const password=randomBytes(24).toString('hex'), salt=randomBytes(16).toString('hex');
  const email='feed-qr-denied@example.invalid';
  const file=join(sandbox,'users.json'), users=JSON.parse(readFileSync(file,'utf8'));
  users.push({id:'feed-qr-denied-owner',farmId:'feed-qr-denied-farm',farmName:'架空の対象外農場',
    name:'QR対象外試験',email,plan:'standard',role:'owner',active:true,passwordSalt:salt,
    passwordHash:scryptSync(password,salt,64).toString('hex')});
  writeFileSync(file,JSON.stringify(users));
  return {email,password};
}
const feedName='自動受入試験の配合飼料';
function stocks(sandbox) {
  const path=join(sandbox,'farms','browser-sync-fixture','feed-inventory-sync.json');
  return existsSync(path)?JSON.parse(readFileSync(path,'utf8')).filter(r=>!r.deletedAt):[];
}
async function signIn(page,account) {
  await page.getByLabel('メールアドレス',{exact:false}).fill(account.email);
  await page.getByLabel('パスワード',{exact:false}).fill(account.password);
  await page.getByRole('button',{name:'ログイン',exact:true}).click();
}
async function waitStock(sandbox,count) {
  for(let i=0;i<80;i++){
    const rows=stocks(sandbox);
    if(rows.length===count)return rows;
    assert.ok(rows.length<=count,'duplicate stock');
    await delay(250);
  }
  throw Error('QR feed stock did not synchronize');
}

export async function runFeedQrBrowserSmoke({origin,sandbox,account,deniedAccount,playwrightModule}) {
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  assert.ok(isAbsolute(playwrightModule));
  const {chromium,webkit,devices}=await import(pathToFileURL(playwrightModule).href);
  let desktop,mobile;
  try{
    desktop=await chromium.launch({headless:true});
    mobile=await webkit.launch({headless:true});
    const pcContext=await desktop.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
    const phoneContext=await mobile.newContext({...devices['iPhone 13'],serviceWorkers:'block'});
    const deniedContext=await desktop.newContext({serviceWorkers:'block'});
    for(const ctx of [pcContext,phoneContext,deniedContext])
      await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort('blockedbyclient'));
    const pc=await pcContext.newPage(), phone=await phoneContext.newPage(), denied=await deniedContext.newPage();
    for(const page of [pc,phone,denied])page.setDefaultTimeout(30000);
    const errors=[];pc.on('pageerror',e=>errors.push(e.message));phone.on('pageerror',e=>errors.push(e.message));
    await pc.goto(origin+'/login');await signIn(pc,account);await pc.waitForURL(origin+'/');
    await pc.goto(origin+'/feed-inventory/qr-labels');
    await pc.getByRole('combobox',{name:'発行対象の飼料'}).click();
    await pc.getByRole('option',{name:feedName,exact:true}).click();
    const issue=pc.waitForResponse(r=>r.url().endsWith('/api/feed-qr/labels/print')&&r.status()===200);
    await pc.getByRole('button',{name:'QRを発行する',exact:true}).click();
    const {token}=await (await issue).json();
    assert.match(token,/^fpfeed1_[A-Za-z0-9_-]{43}$/);
    await pc.getByRole('img',{name:'飼料QRコード'}).waitFor({state:'visible'});
    assert.ok((await pc.getByRole('img',{name:'飼料QRコード'}).locator('path').getAttribute('d')).length>100);
    assert.equal(stocks(sandbox).length,0,'issue alone does not write inventory');
    // Reopen and reprint the same QR instead of invalidating existing labels.
    await pc.goto(origin+'/feed-inventory/qr-labels');
    await pc.getByRole('combobox',{name:'発行対象の飼料'}).click();
    await pc.getByRole('option',{name:feedName,exact:true}).click();
    const reprint=pc.waitForResponse(r=>r.url().endsWith('/api/feed-qr/labels/print')&&r.status()===200);
    await pc.getByRole('button',{name:'QRを再表示する',exact:true}).click();
    assert.equal((await (await reprint).json()).token,token);
    await pc.getByRole('img',{name:'飼料QRコード'}).waitFor({state:'visible'});
    const url=origin+'/qr-management/scan?token='+token;

    // The external QR landing must survive login in independent mobile WebKit.
    await phone.goto(url);
    await phone.waitForURL(origin+'/login');
    await signIn(phone,account);
    await phone.getByRole('heading',{name:feedName,exact:true}).waitFor({state:'visible'});
    await phone.getByText('在庫記録はありません',{exact:true}).waitFor({state:'visible'});
    assert.equal(stocks(sandbox).length,0,'scan alone does not write inventory');
    await phone.getByRole('button',{name:'入庫する',exact:true}).click();
    assert.equal(await phone.getByLabel('飼料名',{exact:true}).inputValue(),feedName);
    assert.ok(await phone.getByLabel('飼料名',{exact:true}).isDisabled());
    await phone.getByLabel(/数量/).fill('10');
    await phone.getByLabel(/単価（税込）/).fill('100');
    await phone.getByRole('checkbox',{name:'経費にも登録する'}).uncheck();
    await phone.getByRole('button',{name:'入庫のみ登録',exact:true}).click();
    await phone.waitForURL(origin+'/feed-inventory',{timeout:30000});
    const inbound=(await waitStock(sandbox,1))[0];
    assert.equal(inbound.feedName,feedName);assert.equal(inbound.transactionType,'入庫');assert.equal(String(inbound.quantity),'10');
    await phone.goto(url);
    await phone.getByText('10kg',{exact:true}).waitFor({state:'visible'});
    await phone.getByRole('button',{name:'使用・出庫する',exact:true}).click();
    assert.ok(await phone.getByLabel('飼料名',{exact:true}).isDisabled());
    await phone.getByLabel(/数量/).fill('2');
    await phone.getByRole('button',{name:'使用を記録',exact:true}).click();
    await phone.waitForURL(origin+'/feed-inventory',{timeout:30000});
    const outbound=(await waitStock(sandbox,2)).find(r=>r.transactionType==='出庫');
    assert.equal(outbound?.feedName,feedName);assert.equal(String(outbound?.quantity),'2');
    await phone.goto(url);
    await phone.getByText('8kg',{exact:true}).waitFor({state:'visible'});
    await phone.getByRole('button',{name:'入庫する',exact:true}).click();
    await phone.getByRole('button',{name:'一覧へ戻る',exact:true}).click();
    assert.equal(stocks(sandbox).length,2,'cancel does not write inventory');
    console.log('FEED_QR_BROWSER: stable issuance, signed-out mobile link, scoped master, stock 10→8kg, real inbound/outbound sync and cancel PASS');

    // A Standard owner without the QR add-on cannot resolve or issue.
    await denied.goto(origin+'/login');await signIn(denied,deniedAccount);await denied.waitForURL(origin+'/');
    await denied.goto(url);
    await denied.getByText('QR管理オプションの利用対象外です。',{exact:true}).waitFor({state:'visible'});
    assert.equal(await denied.getByRole('button',{name:'入庫する',exact:true}).count(),0);
    await denied.goto(origin+'/feed-inventory/qr-labels');
    await denied.getByText('QR管理オプションの利用対象外です。',{exact:true}).waitFor({state:'visible'});
    assert.equal(await denied.getByRole('button',{name:'QRを発行する',exact:true}).count(),0);

    // Revoke while the phone already has the selected QR draft. Save must fail.
    await phone.goto(url);await phone.getByRole('button',{name:'入庫する',exact:true}).click();
    await phone.getByLabel(/数量/).fill('1');
    await phone.getByRole('checkbox',{name:'経費にも登録する'}).uncheck();
    await pc.getByRole('button',{name:'QRを無効にする',exact:true}).click();
    await pc.getByRole('dialog').getByRole('button',{name:'無効にする',exact:true}).click();
    await pc.getByText('QRを無効にしました。古いラベルは破棄してください。',{exact:true}).waitFor({state:'visible'});
    await phone.getByRole('button',{name:'入庫のみ登録',exact:true}).click();
    await phone.getByText('この飼料QRは無効か、現在の農場では使用できません。',{exact:true}).waitFor({state:'visible'});
    assert.equal(stocks(sandbox).length,2,'revocation blocks even a pending stock form');
    await phone.goto(url);
    await phone.getByText('この飼料QRは無効か、現在の農場では使用できません。',{exact:true}).waitFor({state:'visible'});
    assert.deepEqual(errors,[]);
    console.log('FEED_QR_BROWSER: non-entitled farm denied, revoke and stale form blocked; no unintended writes PASS');
  }finally{await Promise.allSettled([desktop?.close(),mobile?.close()].filter(Boolean));}
}
