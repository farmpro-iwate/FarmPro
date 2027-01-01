import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runWithFarm } from './farmContext';
import { executeIsolatedAnimalUidMigration } from './animalUidExecution';
import { readJson, writeJson } from './jsonStore';
import { syncCalf, deleteSyncedCalf } from './calfSyncStore';
import { syncCattleRecord } from './cattleRecordSyncStore';

const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');
const farmId='synthetic-uid-execution-test',ownerId='fixture-owner',operationId='fixture-op';
const uid1='11111111-1111-4111-8111-111111111111',uid2='22222222-2222-4222-8222-222222222222';
const t='2026-01-01T00:00:00.000Z';
type Approval={format:string;farmId:string;ownerId:string;operationId:string;sourceSha256:{pc:string;phone:string};cloudManifest:Record<string,string>;selections:{ledger:string;syncId:string;expectedRevision:string;animalUid:string}[]};
async function fixture(run:(x:{dir:string;root:string;approval:Approval;approve:()=>Promise<string>;execute:(action?:'commit'|'rollback',override?:Record<string,unknown>)=>ReturnType<typeof executeIsolatedAnimalUidMigration>;original:Record<string,string>})=>Promise<void>){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'farmpro-uid-execution-'));
  const env=['FARMPRO_DATA_DIR','FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED','FARMPRO_ANIMAL_UID_EXECUTION_FARM'] as const;
  const previous=env.map(k=>process.env[k]);
  process.env[env[0]]=root;process.env[env[1]]='true';process.env[env[2]]=farmId;
  try{
    const dir=path.join(root,'farms',farmId);await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(root,'farmpro-uid-execution-isolated.json'),JSON.stringify({format:'farmpro-uid-execution-isolated-v1',farmId}));
    const original={
      'calves-sync.json':JSON.stringify([{id:'manual-calf:fixture',identificationNumber:'0000000001',birthday:'2025-01-01',calfNumber:'0001',name:'Calf',cloudUpdatedAt:t,updatedAt:t}]),
      'cattle-record-sync.json':JSON.stringify([{id:'idn:0000000002',identificationNumber:'0000000002',birthday:'2020-01-01',earTag:'0002',name:'Cow',cloudUpdatedAt:t,updatedAt:t}]),
      'sales-sync.json':JSON.stringify([{id:'sale:fixture',salePrice:500000}]),
      'feed-inventory-sync.json':JSON.stringify([{id:'feed:fixture',quantity:15,amount:3854}]),
    };
    for(const [p,s] of Object.entries(original))await fs.writeFile(path.join(dir,p),s);
    const approval:Approval={format:'farmpro-uid-execution-approval-v1',farmId,ownerId,operationId,sourceSha256:{pc:'a'.repeat(64),phone:'b'.repeat(64)},
      cloudManifest:Object.fromEntries(Object.entries(original).map(([p,s])=>[p,hash(s)])),
      selections:[{ledger:'calves-sync.json',syncId:'manual-calf:fixture',animalUid:uid1,expectedRevision:t},
        {ledger:'cattle-record-sync.json',syncId:'idn:0000000002',animalUid:uid2,expectedRevision:t}]};
    let approvalSha256='';
    const approve=async()=>{const raw=JSON.stringify(approval);await fs.writeFile(path.join(dir,'animal-uid-execution-approval.json'),raw,{mode:0o600});return approvalSha256=hash(raw);};
    await approve();
    await runWithFarm(farmId,()=>run({dir,root,approval,approve,original,
      execute:(action='commit',override={})=>executeIsolatedAnimalUidMigration({farmId,ownerId,operationId,approvalSha256,action,...override})}));
  }finally{for(const [i,k] of env.entries()){if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];}await fs.rm(root,{recursive:true,force:true});}
}
async function bytes(dir:string,p:string){return fs.readFile(path.join(dir,p),'utf8');}
async function unchanged(dir:string,original:Record<string,string>){for(const [p,s] of Object.entries(original))assert.equal(await bytes(dir,p),s);}
test('approved exact selection commits both real ledger files, preserves business rows and revision, replays without double write',async()=>fixture(async x=>{
  const result=await x.execute();assert.equal(result.phase,'committed');assert.equal(result.changes.length,2);
  for(const c of result.changes){
    const actual=JSON.parse(await bytes(x.dir,c.ledger))[0],before=JSON.parse(x.original[c.ledger])[0];
    assert.equal(actual.animalUid,c.animalUid);assert.ok(Date.parse(c.revision)>Date.parse(c.expectedRevision));
    assert.deepEqual(actual,{...before,animalUid:c.animalUid,cloudUpdatedAt:c.revision});
  }
  for(const p of Object.keys(x.original).filter(p=>!p.includes('calves-sync')&&!p.includes('cattle-record-sync')))assert.equal(await bytes(x.dir,p),x.original[p]);
  const snapshot=await bytes(x.dir,'animal-uid-execution-journal.json');
  assert.deepEqual(await x.execute(),result);assert.equal(await bytes(x.dir,'animal-uid-execution-journal.json'),snapshot);
  await assert.rejects(x.execute('rollback'),/CONFLICT/);
}));
test('no approval, wrong owner, operation or farm, disabled environment: no mutation',async()=>fixture(async x=>{
  await assert.rejects(x.execute('commit',{approvalSha256:'0'.repeat(64)}),/CONFLICT/);
  await assert.rejects(x.execute('commit',{ownerId:'other-owner'}),/INVALID/);
  await assert.rejects(x.execute('commit',{operationId:'other-op'}),/INVALID/);
  await assert.rejects(x.execute('commit',{farmId:'other-farm'}),/INVALID/);
  process.env.FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED='false';
  await assert.rejects(x.execute(),/DISABLED/);await unchanged(x.dir,x.original);
}));
test('full raw manifest conflict: an unrelated sale update aborts before journal/ledger mutation',async()=>fixture(async x=>{
  const p='sales-sync.json';await fs.writeFile(path.join(x.dir,p),'[{"id":"new-sale"}]');
  await assert.rejects(x.execute(),/CONFLICT/);assert.equal(await bytes(x.dir,'calves-sync.json'),x.original['calves-sync.json']);
  await assert.rejects(fs.stat(path.join(x.dir,'animal-uid-execution-journal.json')), {code:'ENOENT'});
}));
test('duplicate UID / official number across deleted and live ledgers is refused',async()=>fixture(async x=>{
  const p='cattle-record-sync.json', rows=JSON.parse(x.original[p]);
  rows.push({id:'idn:0000000001',identificationNumber:'0000000001',deletedAt:t,animalUid:uid1});
  const raw=JSON.stringify(rows);await fs.writeFile(path.join(x.dir,p),raw);x.approval.cloudManifest[p]=hash(raw);await x.approve();
  await assert.rejects(x.execute(),/CONFLICT/);assert.equal(await bytes(x.dir,p),raw);
}));
test('stale normal edits and deletes fail after migration, legitimate latest edit preserves UID',async()=>fixture(async x=>{
  const r=await x.execute();
  const calf=JSON.parse(await bytes(x.dir,'calves-sync.json'))[0];
  await assert.rejects(syncCalf(calf.id,{...calf,name:'stale'},{ifMatch:t}),/PRECONDITION_FAILED/);
  await assert.rejects(deleteSyncedCalf(calf.id,{ifMatch:t}),/PRECONDITION_FAILED/);
  const c=JSON.parse(await bytes(x.dir,'cattle-record-sync.json'))[0];
  await assert.rejects(syncCattleRecord(c.id,{...c,name:'stale'},{ifMatch:t}),/PRECONDITION_FAILED/);
  const after=await syncCattleRecord(c.id,{...c,name:'new'},{ifMatch:r.changes[1].revision});assert.equal(after.animalUid,uid2);
  // New business edits must never be undone by replaying the migration.
  await assert.rejects(x.execute(),/CONFLICT/);
}));
function interruptSecond(tctx:TestContext){
  const open=fs.open;
  return tctx.mock.method(fs,'open',async (...args:Parameters<typeof fs.open>)=>{
    if(String(args[0]).includes('cattle-record-sync.json.')&&String(args[0]).endsWith('.tmp'))throw Error('injected interruption before second ledger');
    return open(...args);
  });
}
test('partial commit blocks real ordinary reads/writes and resumes idempotently using persisted intent',async tctx=>fixture(async x=>{
  const mock=interruptSecond(tctx);
  try{await assert.rejects(x.execute(),/injected interruption/);}finally{mock.mock.restore();}
  assert.equal(JSON.parse(await bytes(x.dir,'calves-sync.json'))[0].animalUid,uid1);
  assert.equal(await bytes(x.dir,'cattle-record-sync.json'),x.original['cattle-record-sync.json']);
  await assert.rejects(readJson('calves-sync.json',[]),/EXECUTION_PENDING/);
  await assert.rejects(writeJson('sales-sync.json',[{id:'wrong'}]),/EXECUTION_PENDING/);
  const r=await x.execute();assert.equal(r.phase,'committed');assert.equal((await readJson<any>('calves-sync.json'))[0].animalUid,uid1);
  assert.equal((await readJson<any>('cattle-record-sync.json'))[0].animalUid,uid2);
}));
test('partial commit can roll back exactly before terminal commit, retry is safe',async tctx=>fixture(async x=>{
  const mock=interruptSecond(tctx);
  try{await assert.rejects(x.execute(),/injected interruption/);}finally{mock.mock.restore();}
  const r=await x.execute('rollback');assert.equal(r.phase,'rolled-back');assert.deepEqual(r.changes,[]);
  await unchanged(x.dir,x.original);assert.deepEqual(await x.execute('rollback'),r);
  await assert.rejects(x.execute(),/CONFLICT/);
}));
test('partial recovery refuses intervening edit or unknown file, does not overwrite',async tctx=>fixture(async x=>{
  const mock=interruptSecond(tctx);
  try{await assert.rejects(x.execute(),/injected interruption/);}finally{mock.mock.restore();}
  const p=path.join(x.dir,'sales-sync.json'),changed='[{"id":"unreviewed"}]';await fs.writeFile(p,changed);
  const before=await bytes(x.dir,'calves-sync.json');
  await assert.rejects(x.execute(),/CONFLICT/);await assert.rejects(x.execute('rollback'),/CONFLICT/);
  assert.equal(await fs.readFile(p,'utf8'),changed);assert.equal(await bytes(x.dir,'calves-sync.json'),before);
}));
test('exclusive lock left by another process, and symlinked source, fail closed',async()=>fixture(async x=>{
  const lock=path.join(x.dir,'animal-uid-execution.lock');await fs.writeFile(lock,'held');
  await assert.rejects(x.execute(),{code:'EEXIST'});await unchanged(x.dir,x.original);
  await fs.unlink(lock);
  const p=path.join(x.dir,'sales-sync.json'),other=path.join(x.root,'unrelated.json');await fs.rename(p,other);await fs.symlink(other,p);
  await assert.rejects(x.execute(),/INVALID/);
  assert.equal(await fs.readFile(other,'utf8'),x.original['sales-sync.json']);
}));
