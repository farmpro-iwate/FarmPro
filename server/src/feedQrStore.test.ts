import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { readJson, writeJson } from './jsonStore';
import { listFeedQrLabels, printFeedQrLabel, revokeFeedQrLabel, resolveFeedQrLabel, eligibleFeedQrMasters } from './feedQrStore';
import type { SyncedMasterRecord } from './masterRecordSyncStore';

const rootBefore = process.env.FARMPRO_DATA_DIR, secretBefore = process.env.FARMPRO_AUTH_SECRET;
let root: string;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-feed-qr-'));
  process.env.FARMPRO_DATA_DIR = root;
  process.env.FARMPRO_AUTH_SECRET = 'feed-qr-isolated-test-secret-not-production';
});
after(async () => {
  if (rootBefore === undefined) delete process.env.FARMPRO_DATA_DIR; else process.env.FARMPRO_DATA_DIR=rootBefore;
  if (secretBefore === undefined) delete process.env.FARMPRO_AUTH_SECRET; else process.env.FARMPRO_AUTH_SECRET=secretBefore;
  await fs.rm(root,{recursive:true,force:true});
});
const at='2026-12-01T10:00:00.000Z';
const master=(id='feed-one',name='試験牧草',extra:Partial<SyncedMasterRecord>={}) => ({
  id,name,category:'feed' as const,active:true,createdAt:at,updatedAt:at,cloudUpdatedAt:at,...extra,
});
test('only unique active acknowledged feed masters are eligible', () => {
  assert.equal(eligibleFeedQrMasters([master()]).length,1);
  for (const extra of [{active:false},{category:'medicine' as const},{deletedAt:at},{createdAt:''},{cloudUpdatedAt:undefined}])
    assert.equal(eligibleFeedQrMasters([master('feed-one','試験牧草',extra)]).length,0);
  assert.deepEqual(eligibleFeedQrMasters([master(),master('other','試験牧草')]),[]);
  assert.deepEqual(eligibleFeedQrMasters([master(),master('feed-one','別飼料')]),[]);
});
test('one label per incarnation; reprint is stable, farm-isolated, resolve never writes',async()=>{
  let token='';
  await runWithFarm('feed-qr-first',async()=>{
    await writeJson('master-record-sync.json',[master()]);
    const [candidate]=await listFeedQrLabels();
    assert.equal(candidate.issued,false);
    const attempts=await Promise.allSettled([
      printFeedQrLabel(candidate,candidate.issued,candidate.version),
      printFeedQrLabel(candidate,candidate.issued,candidate.version),
    ]);
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    const successful=attempts.find(x=>x.status==='fulfilled');
    assert.ok(successful?.status==='fulfilled');
    token=successful.value.token;
    assert.match(token,/^fpfeed1_[A-Za-z0-9_-]{43}$/);
    assert.ok(!token.includes(candidate.id));
    const [issued]=await listFeedQrLabels();
    assert.equal(issued.issued,true);
    assert.equal((await printFeedQrLabel(issued,true,issued.version)).token,token);
    const ledger=await readJson('feed-qr-labels.json'), before=await readJson('master-record-sync.json');
    assert.equal(JSON.stringify(ledger).includes(token),false);
    assert.deepEqual(await resolveFeedQrLabel(token),{id:master().id,name:master().name,createdAt:at});
    assert.equal(await resolveFeedQrLabel('fpqr1_'+'A'.repeat(43)),null);
    assert.deepEqual(await readJson('feed-qr-labels.json'),ledger);
    assert.deepEqual(await readJson('master-record-sync.json'),before);
    await assert.rejects(fs.stat(path.join(root,'farms','feed-qr-first','feed-inventory-sync.json')));
    // Invalid stale confirmation must not revoke this label.
    await assert.rejects(revokeFeedQrLabel(issued,candidate.version),/FEED_QR_STALE/);
  });
  await runWithFarm('feed-qr-second',async()=>{
    await writeJson('master-record-sync.json',[master()]);
    assert.equal(await resolveFeedQrLabel(token),null);
    const [other]=await listFeedQrLabels();
    assert.notEqual((await printFeedQrLabel(other,false,other.version)).token,token);
  });
  await runWithFarm('feed-qr-first',async()=>{
    const [issued]=await listFeedQrLabels();
    await revokeFeedQrLabel(issued,issued.version);
    assert.equal(await resolveFeedQrLabel(token),null);
    const [newCandidate]=await listFeedQrLabels();
    const newToken=(await printFeedQrLabel(newCandidate,false,newCandidate.version)).token;
    assert.notEqual(newToken,token);
    await assert.rejects(revokeFeedQrLabel(issued,issued.version),/FEED_QR_STALE/);
    assert.ok(await resolveFeedQrLabel(newToken));
  });
});
test('deletion, inactive master, competing rows and recreated identity fail closed',async()=>{
  await runWithFarm('feed-qr-recreate',async()=>{
    await writeJson('master-record-sync.json',[master()]);
    const [candidate]=await listFeedQrLabels();
    const {token}=await printFeedQrLabel(candidate,false,candidate.version);
    for (const rows of [[master('feed-one','試験牧草',{active:false})],[master('feed-one','試験牧草',{deletedAt:at})],
      [master(),master('other','試験牧草')],[master('feed-one','試験牧草',{createdAt:'2026-12-22T10:00:00Z'})]]) {
      await writeJson('master-record-sync.json',rows);
      assert.equal(await resolveFeedQrLabel(token),null);
    }
    // Do not silently redirect an old printed name to a new name.
    await writeJson('master-record-sync.json',[master('feed-one','改名した試験牧草')]);
    assert.equal(await resolveFeedQrLabel(token),null);
    const [renamed]=await listFeedQrLabels();
    const newToken=(await printFeedQrLabel(renamed,false,renamed.version)).token;
    assert.equal((await resolveFeedQrLabel(newToken))?.name,'改名した試験牧草');
    await writeJson('master-record-sync.json',[master()]);
    assert.equal(await resolveFeedQrLabel(token),null);
  });
});
test('secret rotation preserves existing label and allows a new reprint',async()=>{
  await runWithFarm('feed-qr-rotation',async()=>{
    await writeJson('master-record-sync.json',[master()]);
    const [candidate]=await listFeedQrLabels();
    const first=await printFeedQrLabel(candidate,false,candidate.version);
    const [issued]=await listFeedQrLabels();
    const originalSecret=process.env.FARMPRO_AUTH_SECRET;
    try {
      process.env.FARMPRO_AUTH_SECRET='fixture-new-auth-secret';
      const next=await printFeedQrLabel(issued,true,issued.version);
      assert.notEqual(next.token,first.token);
      assert.ok(await resolveFeedQrLabel(first.token));
      assert.ok(await resolveFeedQrLabel(next.token));
      const [updated]=await listFeedQrLabels();
      await revokeFeedQrLabel(updated,updated.version);
      assert.equal(await resolveFeedQrLabel(first.token),null);
      assert.equal(await resolveFeedQrLabel(next.token),null);
    } finally {process.env.FARMPRO_AUTH_SECRET=originalSecret;}
  });
});

test('snapshot recovery cutoff rejects restored revoked labels without changing stock or old cattle QR',async()=>{
  const key='FARMPRO_FEED_QR_RECOVERY_CUTOFF';
  const old=process.env[key];
  delete process.env[key];
  try {
    await runWithFarm('feed-qr-restore',async()=>{
      await writeJson('master-record-sync.json',[master()]);
      await writeJson('feed-inventory-sync.json',[{id:'stock-sentinel',quantity:8}]);
      await writeJson('qr-tokens.json',[{id:'cattle-sentinel'}]);
      const candidate=(await listFeedQrLabels())[0];
      const first=await printFeedQrLabel(candidate,false,candidate.version);
      const snapshot=await readJson<{issuedAt:string}>('feed-qr-labels.json');
      const issued=(await listFeedQrLabels())[0];
      await revokeFeedQrLabel(issued,issued.version);
      assert.equal(await resolveFeedQrLabel(first.token),null);
      // Simulate file snapshot rollback, including loss of the revoke tombstone.
      await writeJson('feed-qr-labels.json',snapshot);
      assert.ok(await resolveFeedQrLabel(first.token));
      process.env[key]=snapshot[0].issuedAt; // stored outside restored disk; equal boundary denied
      while(Date.now()<=Date.parse(process.env[key]!)) await new Promise(r=>setTimeout(r,2));
      assert.equal(await resolveFeedQrLabel(first.token),null);
      const recovered=(await listFeedQrLabels())[0];
      assert.equal(recovered.issued,false);
      assert.notEqual(recovered.version,candidate.version);
      await assert.rejects(printFeedQrLabel(issued,true,issued.version),/FEED_QR_STALE/);
      await assert.rejects(printFeedQrLabel(candidate,false,candidate.version),/FEED_QR_STALE/);
      const next=await printFeedQrLabel(recovered,false,recovered.version);
      assert.notEqual(next.token,first.token);
      assert.ok(await resolveFeedQrLabel(next.token));
      assert.equal(await resolveFeedQrLabel(first.token),null);
      assert.deepEqual(await readJson('feed-inventory-sync.json'),[{id:'stock-sentinel',quantity:8}]);
      assert.deepEqual(await readJson('qr-tokens.json'),[{id:'cattle-sentinel'}]);
      // Invalid operator configuration blocks all label operations, even new issuance.
      for(const value of ['', 'invalid', new Date(Date.now()+86400000).toISOString()]){
        process.env[key]=value;
        await assert.rejects(listFeedQrLabels(),/FEED_QR_RECOVERY_CUTOFF_INVALID/);
        await assert.rejects(resolveFeedQrLabel(next.token),/FEED_QR_RECOVERY_CUTOFF_INVALID/);
        await assert.rejects(printFeedQrLabel(recovered,false,recovered.version),/FEED_QR_RECOVERY_CUTOFF_INVALID/);
        await assert.rejects(revokeFeedQrLabel(recovered,recovered.version),/FEED_QR_RECOVERY_CUTOFF_INVALID/);
      }
    });
  } finally {if(old===undefined) delete process.env[key]; else process.env[key]=old;}
});
