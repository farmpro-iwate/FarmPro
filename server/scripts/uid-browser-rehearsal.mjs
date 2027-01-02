// CI-only loopback fixture. No application route, production connection, or actual farm data.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../client/node_modules/esbuild/lib/main.js';

const client = fileURLToPath(new URL('../../client/', import.meta.url));
const bundle = await build({
  stdin: { contents: `
    import { openFarmProDatabase, FARM_PRO_STORE_NAMES } from './src/storage/db';
    import { createFarmProBackup } from './src/storage/backup';
    import { exactRepairStores, repairSourceHash } from './src/services/reviewedDeviceRepairPlan';
    import { executeIsolatedDeviceUidMigration } from './src/services/animalUidDeviceExecution';
    window.uidFixture = {
      async seed({ owner, token, calf, cow, related }) {
        localStorage.setItem('farmpro.authUser', JSON.stringify(owner));
        localStorage.setItem('farmpro.authToken', token);
        const db = await openFarmProDatabase();
        await new Promise((resolve, reject) => {
          const tx = db.transaction(FARM_PRO_STORE_NAMES, 'readwrite');
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
          for (const [store, rows] of Object.entries({calves:[calf], cattle:[cow], ...related}))
            for (const row of rows) tx.objectStore(store).put(row);
        });
      },
      async snapshot() {
        const backup = await createFarmProBackup('browser-fixture');
        return { backup, canonical: exactRepairStores(backup.stores), sha: await repairSourceHash(backup.stores) };
      },
      async apply({ raw, sha, device, interrupt }) {
        const original = IDBObjectStore.prototype.put;
        if (interrupt) IDBObjectStore.prototype.put = function(...args) {
          if (this.name === 'cattle') throw new Error('fixture browser transaction interrupted');
          return original.apply(this, args);
        };
        try { return await executeIsolatedDeviceUidMigration(raw, sha, device, true); }
        finally { IDBObjectStore.prototype.put = original; }
      },
      async archive({ farmId, operationId, device }) {
        const raw = localStorage.getItem('farmpro.isolatedUidArchive.'+farmId+'.'+operationId+'.'+device);
        return raw && exactRepairStores(JSON.parse(raw).stores);
      }
    };
  `, resolveDir: client, sourcefile: 'uid-browser-fixture.ts', loader: 'ts' },
  bundle: true, platform: 'browser', format: 'iife', write: false,
  define: {'import.meta.env': '{}'},
});
if (process.argv.includes('--bundle-only')) {
  console.log('UID browser fixture bundle OK');
  process.exit(0);
}
assert.ok(process.env.FARMPRO_PLAYWRIGHT_MODULE, 'pinned Playwright module is required');
const { chromium, webkit } = await import(process.env.FARMPRO_PLAYWRIGHT_MODULE);
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'farmpro-uid-execution-'));
const farmId = 'synthetic-uid-execution-browser', operationId = 'browser-rehearsal';
const owner = { id:'fixture-owner', farmId, farmName:'Synthetic fixture', name:'Fixture', email:'fixture@example.invalid',
  role:'owner', active:true, plan:'standard' };
const revision = '2026-01-01T00:00:00.000Z';
const calf = { id:2, syncRecordId:'manual-calf:fixture', identificationNumber:'0000000001', birthday:'2025-01-01', cloudUpdatedAt:revision };
const cow = { id:3, syncId:'idn:0000000002', identificationNumber:'0000000002', birthday:'2020-01-01', cloudUpdatedAt:revision };
const hash = raw => createHash('sha256').update(raw).digest('hex');
const env = { FARMPRO_DATA_DIR:root, FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED:'true',
  FARMPRO_ANIMAL_UID_EXECUTION_FARM:farmId, FARMPRO_AUTH_SECRET:randomBytes(32).toString('hex') };
const old = Object.fromEntries(Object.keys(env).map(k=>[k, process.env[k]]));
Object.assign(process.env,env);
const server = createServer((req,res)=>{
  if(req.method!=='GET'){res.writeHead(405).end();return;}
  if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end('<!doctype html><meta charset="utf-8"><script src="/fixture.js"></script>');return;}
  if(req.url==='/fixture.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end(bundle.outputFiles[0].text);return;}
  res.writeHead(404).end();
});
const browsers=[];
try {
  const dir=path.join(root,'farms',farmId);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(root,'farmpro-uid-execution-isolated.json'),JSON.stringify({format:'farmpro-uid-execution-isolated-v1',farmId}));
  await fs.writeFile(path.join(root,'users.json'),JSON.stringify([owner]));
  const cloud = {
    'calves-sync.json':JSON.stringify([{...calf,id:calf.syncRecordId}]),
    'cattle-record-sync.json':JSON.stringify([{...cow,id:cow.syncId,legacyId:999}]),
    'sales-sync.json':JSON.stringify([{id:'sale',amount:500000}]),
    'feed-inventory-sync.json':JSON.stringify([{id:'feed',quantity:15,amount:3854}]),
  };
  for(const [name,raw] of Object.entries(cloud))await fs.writeFile(path.join(dir,name),raw);
  const {createToken}=await import('../src/authStore.ts');
  const {executeAuthorizedIsolatedUidMigration,issueAuthorizedIsolatedUidApproval}=await import('../src/animalUidExecution.ts');
  const token=createToken(owner);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const url='http://127.0.0.1:'+server.address().port;
  const related=(calfId,cowId)=>({sales:[{id:'sale',calfId,amount:500000}],calvings:[{id:'birth',cowId}],
    feedInventory:[{id:'feed',quantity:15,amount:3854}],expenses:[{id:'expense',amount:1200}]});
  const devices={};
  for(const [device,engine,localCalf,localCow] of [['pc',chromium,2,3],['phone',webkit,77,99]]){
    const browser=await engine.launch({headless:true});browsers.push(browser);
    const context=await browser.newContext(device==='phone'?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{viewport:{width:1280,height:900}});
    // Fail closed on any attempt to use a nonfixture URL.
    await context.route('**/*',route=>route.request().url().startsWith(url+'/')?route.continue():route.abort());
    const page=await context.newPage();
    await page.goto(url);
    await page.evaluate(x=>window.uidFixture.seed(x),{owner,token,calf:{...calf,id:localCalf},cow:{...cow,id:localCow},related:related(localCalf,localCow)});
    const before=await page.evaluate(()=>window.uidFixture.snapshot());
    assert.equal(Object.keys(before.backup.stores).length,21);
    devices[device]={page,before};
  }
  // Independent fixture operator creates an approval, never derived from a browser request.
  const approval=JSON.stringify({format:'farmpro-uid-execution-approval-v1',farmId,ownerId:owner.id,operationId,
    sourceSha256:{pc:devices.pc.before.sha,phone:devices.phone.before.sha},
    cloudManifest:Object.fromEntries(Object.entries(cloud).map(([name,raw])=>[name,hash(raw)])),
    selections:[
      {ledger:'calves-sync.json',syncId:calf.syncRecordId,expectedRevision:revision,animalUid:'11111111-1111-4111-8111-111111111111'},
      {ledger:'cattle-record-sync.json',syncId:cow.syncId,expectedRevision:revision,animalUid:'22222222-2222-4222-8222-222222222222'},
    ]});
  const command={token,confirmed:true,farmId,operationId,approvalSha256:hash(approval),action:'commit',
    deviceExports:Object.fromEntries(Object.entries(devices).map(([device,v])=>[device,JSON.stringify(v.before.backup)]))};
  // Independently reviewed proposal must be issued against the live fixture manifest and both browser exports.
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...command,reviewedApprovalRaw:approval,approvalSha256:'0'.repeat(64)}),/INVALID/);
  await assert.rejects(fs.stat(path.join(dir,'animal-uid-execution-approval.json')),{code:'ENOENT'});
  assert.deepEqual(await issueAuthorizedIsolatedUidApproval({...command,reviewedApprovalRaw:approval}),{status:'issued',operationId,approvalSha256:hash(approval)});
  for(const [name,raw] of Object.entries(cloud))assert.equal(await fs.readFile(path.join(dir,name),'utf8'),raw);
  // A wrong independently supplied approval must fail before any ledger write.
  await assert.rejects(executeAuthorizedIsolatedUidMigration({...command,approvalSha256:'0'.repeat(64)}),/CONFLICT/);
  for(const [name,raw] of Object.entries(cloud))assert.equal(await fs.readFile(path.join(dir,name),'utf8'),raw);
  const result=await executeAuthorizedIsolatedUidMigration(command);
  assert.equal(result.phase,'committed');
  const raw=JSON.stringify(result),sha=hash(raw);
  const apply=(device,interrupt=false,digest=sha)=>devices[device].page.evaluate(x=>window.uidFixture.apply(x),{raw,sha:digest,device,interrupt});
  await assert.rejects(apply('phone',false,'0'.repeat(64)),/CONFLICT/);
  await assert.rejects(apply('phone',true),/fixture browser transaction interrupted/);
  assert.equal((await devices.phone.page.evaluate(()=>window.uidFixture.snapshot())).canonical,devices.phone.before.canonical);
  assert.deepEqual(await apply('pc'),{status:'applied',changes:2});
  // Reload the failed mobile page so the retry depends on persistent storage, not JS state.
  await devices.phone.page.reload();
  assert.deepEqual(await apply('phone'),{status:'applied',changes:2});
  for(const [device,{page,before}] of Object.entries(devices)){
    await page.reload();
    const after=await page.evaluate(()=>window.uidFixture.snapshot());
    for(const store of Object.keys(before.backup.stores)){
      if(store==='metadata'){
        assert.deepEqual(after.backup.stores[store],[...before.backup.stores[store],{id:'isolated-uid-execution:'+operationId,receiptSha256:sha,device}]);
      }else if(store==='calves'||store==='cattle'){
        const change=result.changes.find(c=>c.ledger===(store==='calves'?'calves-sync.json':'cattle-record-sync.json'));
        assert.deepEqual(after.backup.stores[store],before.backup.stores[store].map(row=>({...row,animalUid:change.animalUid,cloudUpdatedAt:change.revision})));
      }else assert.deepEqual(after.backup.stores[store],before.backup.stores[store],device+': '+store);
    }
    assert.equal(await page.evaluate(x=>window.uidFixture.archive(x),{farmId,operationId,device}),before.canonical);
    assert.deepEqual(await apply(device),{status:'already-applied',changes:0});
    assert.equal((await page.evaluate(()=>window.uidFixture.snapshot())).canonical,after.canonical);
  }
  assert.deepEqual(await executeAuthorizedIsolatedUidMigration(command),result);
  for(const [name,original] of Object.entries(cloud)){
    const change=result.changes.find(c=>c.ledger===name);
    const actual=await fs.readFile(path.join(dir,name),'utf8');
    if(change)assert.deepEqual(JSON.parse(actual),JSON.parse(original).map(row=>({...row,animalUid:change.animalUid,cloudUpdatedAt:change.revision})));
    else assert.equal(actual,original);
  }
  console.log('UID browser rehearsal PASS: Chromium PC + WebKit phone; authenticated isolated server receipt; real IndexedDB abort/reload/retry; 21 stores; history/inventory/cost unchanged; replay safe');
} finally {
  await Promise.allSettled(browsers.map(browser=>browser.close()));
  server.close();
  for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await fs.rm(root,{recursive:true,force:true});
}
