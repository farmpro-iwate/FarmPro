import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes,scryptSync} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,join,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {isolatedEnvironment} from './run-tests.mjs';

const serverRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const clientRoot=join(serverRoot,'../client');
async function freePort(){
  const probe=createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const port=probe.address().port;await new Promise((resolve,reject)=>probe.close(e=>e?reject(e):resolve()));return port;
}
async function eventually(predicate,message){
  for(let i=0;i<150;i++){if(predicate())return;await delay(200);}
  throw Error(message);
}
export async function runUsageAnalyticsBrowserSmoke({playwrightModule}){
  assert.ok(playwrightModule&&isAbsolute(playwrightModule));
  const {chromium,webkit,devices}=await import(pathToFileURL(playwrightModule).href);
  const sandbox=mkdtempSync(join(tmpdir(),'farmpro-usage-browser-'));
  const dist=join(sandbox,'client-dist');
  const userId='usage-browser-fixture';
  const email='usage-browser@example.invalid';
  const operatorEmail='usage-browser-operator@example.invalid';
  const managedId='usage-browser-managed';
  const password=randomBytes(24).toString('hex'),salt=randomBytes(16).toString('hex');
  const user={id:userId,farmId:'farm-usage-browser-fixture',farmName:'架空試験農場',name:'架空試験',
    email,plan:'free',role:'owner',active:true,passwordSalt:salt,passwordHash:scryptSync(password,salt,64).toString('hex')};
  const ledger=join(sandbox,'usage-analytics','usage-v1.json');
  const state=()=>existsSync(ledger)?Object.values(JSON.parse(readFileSync(ledger,'utf8')).states)[0]:undefined;
  const previous=process.env.VITE_FARMPRO_USAGE_ANALYTICS_ENABLED;
  let backend,preview,pcBrowser,phoneBrowser;
  try{
    const operator={...user,id:'usage-browser-operator',farmId:'farm-usage-browser-operator',email:operatorEmail};
    const managed={...user,id:managedId,farmId:'farm-usage-browser-managed',email:'usage-browser-managed@example.invalid'};
    writeFileSync(join(sandbox,'users.json'),JSON.stringify([user,operator,managed]),{flag:'wx',mode:0o600});
    const backendPort=await freePort(),backendOrigin='http://127.0.0.1:'+backendPort;
    const env={...isolatedEnvironment(process.env,sandbox),NODE_ENV:'production',PORT:String(backendPort),
      FARMPRO_ALLOWED_ORIGIN:backendOrigin,FARMPRO_AUTH_SECRET:randomBytes(32).toString('hex'),
      FARMPRO_USAGE_ANALYTICS_SECRET:randomBytes(32).toString('hex'),FARMPRO_USAGE_ANALYTICS_ENABLED:'true',
      FARMPRO_USAGE_NOTICE_VERSION:'1',FARMPRO_USAGE_REVIEWED_IDS:userId,FARMPRO_USAGE_EXCLUDED_IDS:'',FARMPRO_OPERATOR_EMAILS:operatorEmail};
    backend=spawn(process.execPath,['--import','tsx','src/app.ts'],{cwd:serverRoot,env,stdio:'inherit'});
    let backendError;backend.once('error',e=>{backendError=e;});
    let ready=false;
    for(let attempt=0;attempt<45;attempt++){
      if(backendError)throw backendError;
      if(backend.exitCode!==null)throw Error('analytics fixture backend exited');
      try{if((await fetch(backendOrigin+'/api/health',{signal:AbortSignal.timeout(1000)})).ok){ready=true;break;}}catch{}
      await delay(1000);
    }
    assert.ok(ready,'fixture backend ready');
    // Separate ON build and same-origin preview proxy; never overwrite client/dist.
    const vite=await import(pathToFileURL(join(clientRoot,'node_modules/vite/dist/node/index.js')).href);
    process.env.VITE_FARMPRO_USAGE_ANALYTICS_ENABLED='true';
    await vite.build({root:clientRoot,logLevel:'error',build:{outDir:dist,emptyOutDir:true}});
    preview=await vite.preview({root:clientRoot,logLevel:'error',build:{outDir:dist},
      preview:{host:'127.0.0.1',port:await freePort(),strictPort:true,proxy:{'/api':{target:backendOrigin,changeOrigin:true}}}});
    const origin='http://127.0.0.1:'+preview.httpServer.address().port;
    pcBrowser=await chromium.launch({headless:true});phoneBrowser=await webkit.launch({headless:true});
    const pcContext=await pcBrowser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
    const phoneContext=await phoneBrowser.newContext({...devices['iPhone 13'],serviceWorkers:'block'});
    const payloads=[];
    const wire=async context=>{
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort('blockedbyclient');
        if(url.pathname==='/api/usage-analytics/event'&&route.request().method()==='POST')
          payloads.push(route.request().postDataJSON());
        return route.continue();
      });
    };
    await wire(pcContext);await wire(phoneContext);
    const pc=await pcContext.newPage(),phone=await phoneContext.newPage();
    const signIn=async (page,loginEmail=email)=>{
      page.setDefaultTimeout(30000);
      await page.goto(origin+'/login');
      await page.getByLabel('メールアドレス',{exact:false}).fill(loginEmail);
      await page.getByLabel('パスワード',{exact:false}).fill(password);
      await page.getByRole('button',{name:'ログイン',exact:true}).click();
      await page.waitForURL(origin+'/');
    };
    await signIn(pc);
    await pc.goto(origin+'/paid-plan?plan=standard');
    await delay(500);
    assert.equal(payloads.length,0,'no event before opt-in');
    assert.equal(existsSync(ledger),false,'no pre-consent ledger');
    await pc.goto(origin+'/settings');
    const consentButton=pc.getByRole('button',{name:'同意して協力する'});
    await consentButton.waitFor();
    assert.equal(await consentButton.isEnabled(),false);
    await pc.getByRole('checkbox',{name:'説明を確認し、任意の利用状況集計に協力します'}).check();
    await consentButton.click();
    await pc.getByText('現在の同意：同意済み',{exact:true}).waitFor();
    await pc.goto(origin+'/');
    await eventually(()=>state()?.snapshot!==undefined,'home snapshot missing');
    assert.equal(state().snapshot.hasCattle,false);
    await pc.goto(origin+'/activities/new?type=farm');
    await pc.getByLabel('作業内容').fill('fixture-private-record-never-send');
    await pc.getByRole('button',{name:'農場作業を保存'}).click();
    await pc.waitForURL(url=>url.pathname==='/activities');
    await eventually(()=>typeof state()?.recordDay==='number','successful save marker missing');
    await signIn(phone);
    await phone.goto(origin+'/paid-plan?plan=standard');
    await eventually(()=>state()?.views?.length===1,'Standard guide view missing');
    for(const body of payloads){
      assert.deepEqual(Object.keys(body).sort(),['event','generation']);
      const keys=Object.keys(body.event).sort();
      assert.deepEqual(keys,body.event.kind==='snapshot'?['atLimit','hasCattle','kind']:
        body.event.kind==='record'?['kind']:['id','kind']);
      assert.equal(JSON.stringify(body).includes('fixture-private-record'),false);
      assert.equal(JSON.stringify(body).includes(email),false);
    }
    assert.ok(!readFileSync(ledger,'utf8').includes(userId));
    assert.ok(!readFileSync(ledger,'utf8').includes('fixture-private-record'));
    await phone.goto(origin+'/settings');
    await phone.getByRole('button',{name:'同意を取り消す'}).click();
    await phone.getByText('現在の同意：未同意',{exact:true}).waitFor();
    await eventually(()=>!state(),'revocation must delete observations');
    const count=payloads.length;
    await pc.goto(origin+'/paid-plan?plan=standard');
    await delay(1000);
    assert.equal(payloads.length,count,'other device must respect revocation');
    assert.equal(state(),undefined);
    const beforeRoster=JSON.parse(readFileSync(ledger,'utf8'));
    const opContext=await pcBrowser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
    await wire(opContext);
    const op=await opContext.newPage();
    await signIn(op,operatorEmail);
    await op.goto(origin+'/operator/users');
    await op.getByRole('button',{name:'集計区分を確認'}).click();
    await op.getByLabel('区分を変更する利用者').selectOption(managedId);
    await op.getByLabel('変更後の集計区分').selectOption('general');
    await op.getByRole('button',{name:'集計区分を保存'}).click();
    await op.getByText('集計区分を変更しました。集計を更新してください。',{exact:true}).waitFor();
    const rosterFile=join(sandbox,'usage-analytics','roster-v1.json');
    assert.deepEqual(Object.values(JSON.parse(readFileSync(rosterFile,'utf8')).entries),['general']);
    assert.ok(!readFileSync(rosterFile,'utf8').includes(managedId));
    await op.getByLabel('区分を変更する利用者').selectOption(managedId);
    await op.getByLabel('変更後の集計区分').selectOption('test');
    await op.getByRole('button',{name:'集計区分を保存'}).click();
    await op.getByText('集計区分を変更しました。集計を更新してください。',{exact:true}).waitFor();
    assert.deepEqual(Object.values(JSON.parse(readFileSync(rosterFile,'utf8')).entries),['test']);
    assert.deepEqual(JSON.parse(readFileSync(ledger,'utf8')),beforeRoster,'classification must not reset measured window or silently grant consent');
    assert.ok(backend.exitCode===null);
    await opContext.close();
    console.log('USAGE_ROSTER_BROWSER: managed general/excluded classification, no restart, no new consent PASS');
    console.log('USAGE_ANALYTICS_BROWSER: PC and iPhone-size WebKit opt-in, home/save/view, allowed fields, revocation and default OFF pre-consent PASS');
  }finally{
    if(previous===undefined)delete process.env.VITE_FARMPRO_USAGE_ANALYTICS_ENABLED;else process.env.VITE_FARMPRO_USAGE_ANALYTICS_ENABLED=previous;
    await Promise.allSettled([pcBrowser?.close(),phoneBrowser?.close()]);
    if(preview)await new Promise(resolve=>preview.httpServer.close(resolve));
    if(backend&&backend.exitCode===null&&backend.signalCode===null){
      const closed=new Promise(resolve=>backend.once('close',resolve));backend.kill('SIGTERM');
      await Promise.race([closed,delay(3000)]);
      if(backend.exitCode===null&&backend.signalCode===null){backend.kill('SIGKILL');await closed;}
    }
    rmSync(sandbox,{recursive:true,force:true});
  }
}
