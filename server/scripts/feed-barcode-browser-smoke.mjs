import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const masterFile = 'master-record-sync.json';
const inventoryFile = 'feed-inventory-sync.json';
function rows(sandbox, file) {
  const path = join(sandbox, 'farms', 'browser-sync-fixture', file);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
}
async function waitForMaster(sandbox, code, name) {
  for (let i=0; i<80; i++) {
    const found = rows(sandbox, masterFile).filter(r => !r.deletedAt && r.category === 'feed' && r.barcode === code);
    if (found.length === 1 && found[0].name === name) return found[0];
    assert.ok(found.length <= 1, 'duplicate cloud JAN');
    await delay(250);
  }
  throw Error('JAN master did not synchronize');
}
async function openBarcode(page, origin) {
  await page.goto(origin + '/feed-inventory/new');
  await page.getByRole('button', {name:'バーコード読み取り', exact:true}).click();
  return page.getByRole('dialog', {name:'飼料バーコード読み取り'});
}
async function signIn(page, origin, account) {
  await page.goto(origin + '/login');
  await page.getByLabel('メールアドレス', {exact:false}).fill(account.email);
  await page.getByLabel('パスワード', {exact:false}).fill(account.password);
  await page.getByRole('button', {name:'ログイン',exact:true}).click();
  await page.waitForURL(origin + '/', {timeout:30000});
}
async function restrict(context, origin) {
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
}
// Independent EAN module generator. Only a synthetic label and local media stream.
function eanBits(value) {
  const L=['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
  const G=['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
  const parity=['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
  return '0000000000'+'101'+[...value.slice(1,7)].map((d,i)=>(parity[Number(value[0])][i]==='G'?G:L)[Number(d)]).join('')+
    '01010'+[...value.slice(7)].map(d=>L[Number(d)].replace(/[01]/g,b=>b==='0'?'1':'0')).join('')+'101'+'0000000000';
}
// Synthetic boxed manufacturer label: *322248*. Independent standard patterns.
function code39Bits() {
  const widths={'*':'nwnnwnwnn','3':'wnwwnnnnn','2':'nnwwnnnnw','4':'nnnwwnnnw','8':'wnnwnnwnn'};
  return '1110000000000'+[...'*322248*'].map(ch=>[...widths[ch]].map((w,i)=>(i%2===0?'1':'0').repeat(w==='w'?3:1)).join('')).join('0')+'0000000000111';
}
export async function runFeedBarcodeBrowserSmoke(options) {
  await runScenario(options,{
    code:'4901234567894',name:'自動受入試験の配合飼料',bits:eanBits('4901234567894'),
    display:'4901234567894',format:'JAN',field:'JANコード（8桁・13桁）',createField:'JANコード',manual:'4901234567894',internal:'BARCODE-PROOF-001'
  });
  await runScenario(options,{
    code:'CODE39:322248',name:'自動受入試験のメーカー配合飼料',bits:code39Bits(),
    display:'*322248*',format:'Code39',field:'メーカー商品コード（Code 39）',createField:'メーカー商品コード（Code 39）',manual:'322248',internal:'BARCODE-PROOF-039'
  });
}
async function runScenario({ origin, sandbox, account, playwrightModule }, scenario) {
  const {code,name,bits,display,format,field,createField,manual,internal}=scenario;
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  assert.ok(playwrightModule && isAbsolute(playwrightModule));
  const { chromium, webkit, devices }=await import(pathToFileURL(playwrightModule).href);
  let desktop, mobile;
  try {
    desktop=await chromium.launch({headless:true});
    mobile=await webkit.launch({headless:true});
    const pcContext=await desktop.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
    const phoneContext=await mobile.newContext({...devices['iPhone 13'],serviceWorkers:'block'});
    await restrict(pcContext, origin);
    await restrict(phoneContext, origin);
    await pcContext.addInitScript(bits=>{
      window.testBarcodeCamera = { opened:0, stopped:0 };
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {configurable:true,value:async ()=>{
        window.testBarcodeCamera.opened++;
        const canvas=document.createElement('canvas');
        canvas.width=bits.length*5; canvas.height=300;
        const ctx=canvas.getContext('2d');
        const draw=()=>{
          ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.fillStyle='#000'; [...bits].forEach((bit,i)=>{if(bit==='1')ctx.fillRect(i*5,20,5,260);});
        };
        draw();
        const stream=canvas.captureStream(30);
        const timer=setInterval(draw,33);
        const track=stream.getVideoTracks()[0];
        const stop=track.stop.bind(track);
        track.stop=()=>{clearInterval(timer);window.testBarcodeCamera.stopped++;stop();};
        return stream;
      }});
    }, bits);
    const pc=await pcContext.newPage(), phone=await phoneContext.newPage();
    pc.setDefaultTimeout(20000); phone.setDefaultTimeout(20000);
    await signIn(pc,origin,account); await signIn(phone,origin,account);
    const errors=[];
    pc.on('pageerror',e=>errors.push('PC '+e.message)); phone.on('pageerror',e=>errors.push('phone '+e.message));
    assert.equal(rows(sandbox,inventoryFile).length,0);
    const initial=await openBarcode(pc,origin);
    assert.deepEqual(await pc.evaluate(()=>window.testBarcodeCamera),{opened:0,stopped:0},'camera is opt-in');
    await initial.getByRole('button',{name:'カメラでバーコードを読む',exact:true}).click();
    await initial.getByText(format==='JAN'?/未登録のJANコードです/:/未登録のメーカー商品コードです/).waitFor({state:'visible',timeout:30000});
    assert.equal(await initial.getByLabel(field,{exact:true}).inputValue(),display);
    assert.deepEqual(await pc.evaluate(()=>window.testBarcodeCamera),{opened:1,stopped:1},'camera stopped after matching');
    assert.equal(rows(sandbox,masterFile).filter(r=>r.barcode===code).length,0,'scan alone must not register');
    assert.equal(rows(sandbox,inventoryFile).length,0,'scan alone must not write stock');
    await initial.getByRole('button',{name:'飼料を新規登録',exact:true}).click();
    const create=pc.getByRole('dialog',{name:'飼料を新規登録'});
    await create.getByLabel(/飼料名/).fill(name);
    await create.getByLabel(/コード（任意）/).fill(internal);
    assert.equal(await create.getByLabel(createField,{exact:true}).inputValue(),display);
    await create.getByRole('button',{name:'登録',exact:true}).click();
    const master=await waitForMaster(sandbox,code,name);
    assert.equal(master.code,internal,'internal code preserved');
    await pc.getByText('✓ '+name,{exact:true}).waitFor({state:'visible'});
    assert.equal(rows(sandbox,inventoryFile).length,0,'master registration must not write stock');
    console.log('BARCODE_BROWSER '+format+': real Chromium video/canvas decoding, opt-in, stop and initial master cloud save PASS');
    const mobileDialog=await openBarcode(phone,origin);
    const input=mobileDialog.getByLabel(/JANコード（8桁・13桁）/);
    await input.fill('4901234567890');
    await mobileDialog.getByRole('button',{name:'照合する'}).click();
    await mobileDialog.getByText(/正しい8桁または13桁/).waitFor({state:'visible'});
    if(format==='Code39') {
      await mobileDialog.getByRole('combobox',{name:'コード形式（手入力）'}).click();
      await phone.getByRole('option',{name:'メーカー独自コード（Code 39）'}).click();
      await mobileDialog.getByLabel(field,{exact:true}).fill(manual);
    } else await input.fill(manual);
    await mobileDialog.getByRole('button',{name:'照合する'}).click();
    await mobileDialog.getByText('登録済み：'+name+'。商品を確認して選択してください。',{exact:true}).waitFor({state:'visible'});
    await mobileDialog.getByRole('button',{name:'この飼料を選択',exact:true}).click();
    await phone.getByText('✓ '+name,{exact:true}).waitFor({state:'visible'});
    assert.equal(rows(sandbox,masterFile).filter(r=>!r.deletedAt&&r.barcode===code).length,1);
    assert.equal(rows(sandbox,inventoryFile).length,0,'repeated read must not change stock');
    console.log('BARCODE_BROWSER '+format+': independent iPhone-size WebKit receives real cloud barcode, invalid input rejected, repeated read no duplicate PASS');
    // A captured still image reaches the real client decoder in mobile WebKit.
    // Use only a synthetic local PNG, not device/user photographs.
    const photoDialog=await openBarcode(phone,origin);
    const png=await phone.evaluate(({bits,format})=>{
      const canvas=document.createElement('canvas'), size=5;
      canvas.width=bits.length*size+160;canvas.height=360;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#eee';ctx.fillRect(0,0,canvas.width,canvas.height);
      const slope=format==='Code39'?0.14:0;
      ctx.save();ctx.transform(1,slope,0,1,80,180-slope*(bits.length*size/2)-48);
      ctx.fillStyle='#eee';ctx.fillRect(0,0,bits.length*size,96);
      ctx.fillStyle='#111';[...bits].forEach((bit,i)=>{if(bit==='1')ctx.fillRect(i*size,0,size,96);});
      ctx.restore();
      if(format==='Code39'){
        const shade=ctx.createLinearGradient(0,0,canvas.width,0);
        shade.addColorStop(0,'rgba(0,0,0,0)');shade.addColorStop(0.5,'rgba(0,0,0,0.55)');shade.addColorStop(1,'rgba(0,0,0,0)');
        ctx.fillStyle=shade;ctx.fillRect(0,0,canvas.width,canvas.height);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    },{bits,format});
    await photoDialog.locator('input[type=file][aria-label="バーコード写真"]').setInputFiles({
      name:'synthetic-feed-label.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')
    });
    await photoDialog.getByText('登録済み：'+name+'。商品を確認して選択してください。',{exact:true}).waitFor({state:'visible',timeout:30000});
    assert.equal(await photoDialog.getByLabel(field,{exact:true}).inputValue(),display);
    await photoDialog.getByRole('button',{name:'この飼料を選択',exact:true}).click();
    await phone.getByText('✓ '+name,{exact:true}).waitFor({state:'visible'});
    assert.equal(rows(sandbox,masterFile).filter(r=>!r.deletedAt&&r.barcode===code).length,1);
    assert.equal(rows(sandbox,inventoryFile).length,0);
    console.log('BARCODE_BROWSER '+format+': mobile WebKit captured photo selection and actual decoder PASS');
    await pc.getByRole('button',{name:'バーコード読み取り',exact:true}).click();
    const repeated=pc.getByRole('dialog',{name:'飼料バーコード読み取り'});
    await repeated.getByRole('button',{name:'カメラでバーコードを読む',exact:true}).click();
    await repeated.getByText(/登録済み：/).waitFor({state:'visible',timeout:30000});
    await repeated.getByRole('button',{name:'キャンセル',exact:true}).click();
    assert.deepEqual(await pc.evaluate(()=>window.testBarcodeCamera),{opened:2,stopped:2});
    assert.equal(rows(sandbox,masterFile).filter(r=>!r.deletedAt&&r.barcode===code).length,1);
    assert.equal(rows(sandbox,inventoryFile).length,0);
    assert.deepEqual(errors,[]);
    console.log('BARCODE_BROWSER '+format+': repeated camera lookup, cancel, camera stopped, no duplicate master/stock PASS');
  } finally { await Promise.allSettled([desktop?.close(),mobile?.close()].filter(Boolean)); }
}

