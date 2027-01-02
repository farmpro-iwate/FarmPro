import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {previewOfflineUidPackage,prepareOfflineUidPackage,verifyPreparedOfflineUidPackage} from './animalUidOfflinePackage';

const hash=(x:string|Buffer)=>crypto.createHash('sha256').update(x).digest('hex');
const farmId='fixture-farm-offline',ownerId='fixture-owner',operationId='offline-test';
const revision='2026-01-01T00:00:00.000Z',uid='11111111-1111-4111-8111-111111111111';
const storeNames=['settings','masters','cattle','calves','breedings','calvings','treatments','vaccines','blvTests','schedules','activityRecords','feedings','feedingGuide','feedingAlertActions','feedInventory','supplyInventory','fatteningTransitions','sales','expenses','photos','metadata'];
function stable(v:any):any{return Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;}
async function fixture(run:(f:any)=>Promise<void>){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'uid-offline-test-'));
  const out=await fs.mkdtemp('/dev/shm/uid-offline-test-');
  try{
    const source=path.join(root,farmId);await fs.mkdir(source,{mode:0o700});
    const row={id:'idn:0000000002',identificationNumber:'0000000002',birthday:'2020-01-01',name:'Fixture',cloudUpdatedAt:revision};
    const original:Record<string,string>={'calves-sync.json':'[]','cattle-record-sync.json':JSON.stringify([row]),
      'sales-sync.json':'[{"id":"fixture-sale","salePrice":500000}]','feed-inventory-sync.json':'[{"id":"fixture-stock","quantity":8}]'};
    for(let i=0;i<27;i++)original['fixture-'+i+'.json']='[]';
    for(const [n,b] of Object.entries(original))await fs.writeFile(path.join(source,n),b);
    const makeDevice=(id:number)=>{
      const stores=Object.fromEntries(storeNames.map(k=>[k,[]])) as Record<string,any[]>;
      stores.cattle=[{...row,id,syncId:row.id}];
      return {format:'farmpro-backup',schemaVersion:5,farm:{id:farmId},stores};
    };
    const pc=makeDevice(10),phone=makeDevice(50);
    const deviceExports={pc:JSON.stringify(pc),phone:JSON.stringify(phone)};
    const review=JSON.stringify({format:'farmpro-uid-related-history-review-v1',farmId,ownerId,operationId,result:'eligible',findings:['fixture only']});
    const key=crypto.generateKeyPairSync('ed25519');
    const now=Date.now();
    const a={format:'farmpro-uid-offline-package-approval-v1',purpose:'prepare-only',farmId,ownerId,operationId,
      issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+600000).toISOString(),
      deviceRawSha256:{pc:hash(deviceExports.pc),phone:hash(deviceExports.phone)},
      reviewedRelatedHistorySha256:hash(review),ownerVerified:true,relatedHistoryVerified:true,
      approval:{format:'farmpro-uid-execution-approval-v1',farmId,ownerId,operationId,
        sourceSha256:{pc:hash(JSON.stringify(stable(pc.stores))),phone:hash(JSON.stringify(stable(phone.stores)))},
        cloudManifest:Object.fromEntries(Object.entries(original).map(([n,b])=>[n,hash(b)])),
        selections:[{ledger:'cattle-record-sync.json',syncId:row.id,expectedRevision:revision,animalUid:uid}]}};
    const request=()=>{const approvalRaw=JSON.stringify(a);return {sourceDir:source,outputRoot:out,approvalRaw,reviewedHistoryRaw:review,
      signature:crypto.sign(null,Buffer.from(approvalRaw),key.privateKey).toString('base64'),
      reviewPublicKey:key.publicKey.export({type:'spki',format:'pem'}).toString(),trustedKeySha256:hash(key.publicKey.export({type:'spki',format:'der'})),
      approvedSha256:hash(approvalRaw),deviceExports};};
    await run({a,request,source,out,original,pc,phone,deviceExports});
  }finally{await fs.rm(root,{recursive:true,force:true});await fs.rm(out,{recursive:true,force:true});}
}
test('real-shaped farm identifier, 31 files: preview read-only and approved preparation preserves every original byte',()=>fixture(async f=>{
  const q=f.request(),p=await previewOfflineUidPackage(q);assert.equal(p.changes.length,1);
  assert.deepEqual(await fs.readdir(f.out),[]);
  const r=await prepareOfflineUidPackage(q);assert.equal(r.status,'prepared-not-installed');
  const dest=path.join(f.out,'uid-package-'+operationId);
  const manifest=await fs.readFile(path.join(dest,'manifest.json'),'utf8');assert.equal(hash(manifest),r.manifestSha256);
  assert.equal(await fs.readFile(path.join(dest,'COMPLETE'),'utf8'),hash(manifest));
  for(const [n,b] of Object.entries(f.original)){
    assert.equal(await fs.readFile(path.join(f.source,n),'utf8'),b);
    assert.equal(await fs.readFile(path.join(dest,'original',n),'utf8'),b);
    if(n!=='cattle-record-sync.json')assert.equal(await fs.readFile(path.join(dest,'migrated',n),'utf8'),b);
  }
  const migrated=JSON.parse(await fs.readFile(path.join(dest,'migrated','cattle-record-sync.json'),'utf8'))[0];
  assert.equal(migrated.animalUid,uid);assert.equal(migrated.cloudUpdatedAt,'2026-01-01T00:00:00.001Z');
  await assert.rejects(prepareOfflineUidPackage(q),/EEXIST/);
}));
test('rejects unsigned changes, wrong independent key, wrong digest, and missing review bytes before write',()=>fixture(async f=>{
  const q=f.request();
  for(const patch of [{signature:'A'.repeat(86)+'=='},{trustedKeySha256:'a'.repeat(64)},{approvedSha256:'a'.repeat(64)},{reviewedHistoryRaw:'{}'}])
    await assert.rejects(prepareOfflineUidPackage({...q,...patch}));
  assert.deepEqual(await fs.readdir(f.out),[]);
}));
test('rejects expired, future, excessive-duration and non-preparation permission even with valid signature',()=>fixture(async f=>{
  const now=Date.now();
  f.a.expiresAt=new Date(now-1).toISOString();await assert.rejects(prepareOfflineUidPackage(f.request()));
  f.a.issuedAt=new Date(now+10000).toISOString();f.a.expiresAt=new Date(now+20000).toISOString();await assert.rejects(prepareOfflineUidPackage(f.request()));
  f.a.issuedAt=new Date(now-1000).toISOString();f.a.expiresAt=new Date(now+3600000).toISOString();await assert.rejects(prepareOfflineUidPackage(f.request()));
  f.a.expiresAt=new Date(now+600000).toISOString();f.a.purpose='install';await assert.rejects(prepareOfflineUidPackage(f.request()));
  assert.deepEqual(await fs.readdir(f.out),[]);
}));
test('validly signed approval cannot override owner/history rejection or mismatched candidate revision',()=>fixture(async f=>{
  f.a.ownerVerified=false;await assert.rejects(prepareOfflineUidPackage(f.request()));f.a.ownerVerified=true;
  f.a.relatedHistoryVerified=false;await assert.rejects(prepareOfflineUidPackage(f.request()));f.a.relatedHistoryVerified=true;
  f.a.approval.selections[0].expectedRevision='2026-01-02T00:00:00.000Z';
  await assert.rejects(prepareOfflineUidPackage(f.request()));assert.deepEqual(await fs.readdir(f.out),[]);
}));
test('raw and canonical device proof both required, pending or conflicting devices rejected',()=>fixture(async f=>{
  const q=f.request();f.phone.stores.cattle[0].cloudSyncPending=true;f.deviceExports.phone=JSON.stringify(f.phone);
  await assert.rejects(prepareOfflineUidPackage(q));
  f.a.deviceRawSha256.phone=hash(f.deviceExports.phone);f.a.approval.sourceSha256.phone=hash(JSON.stringify(stable(f.phone.stores)));
  await assert.rejects(prepareOfflineUidPackage(f.request()));assert.deepEqual(await fs.readdir(f.out),[]);
}));
test('changed unrelated file, extra file, hard link, symbolic link, and same-volume output refused',()=>fixture(async f=>{
  const q=f.request(),p=path.join(f.source,'sales-sync.json');
  await fs.writeFile(p,'[]');await assert.rejects(prepareOfflineUidPackage(q));await fs.writeFile(p,f.original['sales-sync.json']);
  const extra=path.join(f.source,'extra.json');await fs.writeFile(extra,'[]');await assert.rejects(prepareOfflineUidPackage(q));await fs.unlink(extra);
  await fs.link(p,extra);await assert.rejects(prepareOfflineUidPackage(q));await fs.unlink(extra);
  await fs.symlink(p,extra);await assert.rejects(prepareOfflineUidPackage(q));await fs.unlink(extra);
  await assert.rejects(prepareOfflineUidPackage({...q,outputRoot:path.dirname(f.source)}));
  assert.deepEqual(await fs.readdir(f.out),[]);
}));
test('interrupted preparation never creates COMPLETE, source stays unchanged, same operation cannot be overwritten',t=>fixture(async f=>{
  const q=f.request(),open=fs.open;
  const mock=t.mock.method(fs,'open',async (...args:Parameters<typeof fs.open>)=>{
    if(String(args[0]).includes('/migrated/')&&args[1]==='wx')throw Error('test interruption');
    return open(...args);
  });
  try{await assert.rejects(prepareOfflineUidPackage(q),/test interruption/);}finally{mock.mock.restore();}
  const dest=path.join(f.out,'uid-package-'+operationId);
  await assert.rejects(fs.lstat(path.join(dest,'COMPLETE')),/ENOENT/);
  for(const [n,b] of Object.entries(f.original))assert.equal(await fs.readFile(path.join(f.source,n),'utf8'),b);
  await assert.rejects(prepareOfflineUidPackage(q),/EEXIST/);
}));

test('independently pinned package manifest verifies original and migrated bytes and rejects tampering',()=>fixture(async f=>{
  const r=await prepareOfflineUidPackage(f.request()),dest=path.join(f.out,'uid-package-'+operationId);
  assert.equal((await verifyPreparedOfflineUidPackage(dest,r.manifestSha256)).status,'verified-not-installed');
  await assert.rejects(verifyPreparedOfflineUidPackage(dest,'0'.repeat(64)));
  await fs.writeFile(path.join(dest,'migrated','sales-sync.json'),'[]');
  await assert.rejects(verifyPreparedOfflineUidPackage(dest,r.manifestSha256));
}));
