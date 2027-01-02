import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runWithFarm } from './farmContext';
import { captureIsolatedUidRecoverySnapshot, restoreIsolatedUidRecoverySnapshotToNewDirectory } from './animalUidRecoverySnapshot';
import { executeIsolatedAnimalUidMigration } from './animalUidExecution';
import { withFarmRequest } from './farmRequestGate';

const farmId='synthetic-uid-execution-snapshot-test',operationId='snapshot-op',ownerId='fixture-owner';
const sha=(s:Buffer|string)=>crypto.createHash('sha256').update(s).digest('hex');
const t='2026-01-01T00:00:00.000Z';
const calf='calves-sync.json',cow='cattle-record-sync.json',settlement='settlement-sync.json';
const names=[calf,cow,settlement,'sales-sync.json','expenses-sync.json','feed-inventory-sync.json','master-record-sync.json',
  'breedings.json','calvings.json','treatments-sync.json','vaccines-sync.json','activity-records-sync.json',
  'schedules.json','feeding-sync.json','feeding-guide-sync.json','feeding-alert-actions-sync.json','blv-sync.json',
  'supply-inventory-sync.json','fattening-transitions-sync.json','settings.json','photos.json','qr-roster.json',
  ...Array.from({length:9},(_,i)=>'fixture-protected-'+i+'.json')];
type Fixture={root:string;dir:string;input:{farmId:string;operationId:string;expectedManifest:Record<string,string>};original:Map<string,Buffer>};
async function fixture(run:(x:Fixture)=>Promise<void>){
  assert.equal(names.length,31);
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'farmpro-uid-execution-'));
  const env=['FARMPRO_DATA_DIR','FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED','FARMPRO_ANIMAL_UID_EXECUTION_FARM'] as const;
  const prev=env.map(k=>process.env[k]);
  process.env[env[0]]=root;process.env[env[1]]='true';process.env[env[2]]=farmId;
  try{
    const dir=path.join(root,'farms',farmId);await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(root,'farmpro-uid-execution-isolated.json'),JSON.stringify({format:'farmpro-uid-execution-isolated-v1',farmId}));
    const data:Record<string,unknown>={
      [calf]:[{id:'manual-calf:fixture',identificationNumber:'0000000001',birthday:'2025-01-01',cloudUpdatedAt:t,updatedAt:t}],
      [cow]:[{id:'idn:0000000002',identificationNumber:'0000000002',birthday:'2020-01-01',cloudUpdatedAt:t,updatedAt:t}],
      [settlement]:[{settlement:{saleId:'sale:fixture',createdAt:t},expenses:[{id:'fee:fixture',amount:'12345'}]}],
    };
    const original=new Map(names.map((n,i)=>[n,Buffer.from(JSON.stringify(data[n]??[{id:'fixture-'+i,quantity:i,record:'架空データ'}],null,i%2?2:0)+'\n')]));
    for(const [n,b] of original)await fs.writeFile(path.join(dir,n),b);
    const input={farmId,operationId,expectedManifest:Object.fromEntries([...original].map(([n,b])=>[n,sha(b)]))};
    await runWithFarm(farmId,()=>run({root,dir,input,original}));
  }finally{for(const [i,k] of env.entries()){if(prev[i]===undefined)delete process.env[k];else process.env[k]=prev[i];}await fs.rm(root,{recursive:true,force:true});}
}
async function verify(dir:string,expected:Map<string,Buffer>){
  assert.deepEqual((await fs.readdir(dir)).sort(),[...expected.keys()].sort());
  for(const [n,b] of expected)assert.deepEqual(await fs.readFile(path.join(dir,n)),b);
}
async function activateApproval(x:Fixture){
  const raw=JSON.stringify({format:'farmpro-uid-execution-approval-v1',farmId,ownerId,operationId,sourceSha256:{pc:'a'.repeat(64),phone:'b'.repeat(64)},cloudManifest:x.input.expectedManifest,selections:[
    {ledger:calf,syncId:'manual-calf:fixture',expectedRevision:t,animalUid:'11111111-1111-4111-8111-111111111111'},
    {ledger:cow,syncId:'idn:0000000002',expectedRevision:t,animalUid:'22222222-2222-4222-8222-222222222222'}]});
  await fs.writeFile(path.join(x.dir,'animal-uid-execution-approval.json'),raw);
  return ()=>executeIsolatedAnimalUidMigration({farmId,ownerId,operationId,approvalSha256:sha(raw),action:'commit'});
}
test('31 isolated raw files are captured, real isolated migration changes only two ledgers, and independent restore is byte-exact without touching post-migration edits',async()=>fixture(async x=>{
  const snap=await captureIsolatedUidRecoverySnapshot(x.input);
  await verify(path.join(snap,'data'),x.original);
  const execute=await activateApproval(x);
  const receipt=await execute();assert.equal(receipt.phase,'committed');assert.equal(receipt.changes.length,2);
  for(const [n,b] of x.original)if(n!==calf&&n!==cow)assert.deepEqual(await fs.readFile(path.join(x.dir,n)),b);
  // An unrelated legitimate edit after migration is conserved, not rolled back.
  const later=Buffer.from('[{"id":"sale:fixture","salePrice":456789}]');
  await fs.writeFile(path.join(x.dir,'sales-sync.json'),later);
  const after=new Map(await Promise.all(names.map(async n=>[n,await fs.readFile(path.join(x.dir,n))] as const)));
  const recovered=await restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input);
  await verify(path.join(recovered,'data'),x.original);
  for(const [n,b] of after)assert.deepEqual(await fs.readFile(path.join(x.dir,n)),b);
  await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input),{code:'EEXIST'});
  await verify(path.join(recovered,'data'),x.original);
}));
test('changed or extra original and a hard-linked source cannot create an approved snapshot',async()=>fixture(async x=>{
  const n=names[5],p=path.join(x.dir,n);
  await fs.writeFile(p,'[]');await assert.rejects(captureIsolatedUidRecoverySnapshot(x.input),/CONFLICT/);
  await fs.writeFile(p,x.original.get(n)!);
  const extra=path.join(x.dir,'unexpected.json');await fs.writeFile(extra,'[]');
  await assert.rejects(captureIsolatedUidRecoverySnapshot(x.input),/CONFLICT/);await fs.unlink(extra);
  const alias=path.join(x.root,'hardlink');await fs.link(p,alias);
  await assert.rejects(captureIsolatedUidRecoverySnapshot(x.input),/CONFLICT/);await fs.unlink(alias);
  await assert.rejects(fs.stat(path.join(x.root,'uid-recovery-snapshots')),{code:'ENOENT'});
}));
test('corrupted, missing, extra, and symlink snapshot data or changed approved manifest cannot restore',async()=>fixture(async x=>{
  const snap=await captureIsolatedUidRecoverySnapshot(x.input),data=path.join(snap,'data'),p=path.join(data,settlement);
  await fs.writeFile(p,'{}');await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input),/CONFLICT/);
  await fs.writeFile(p,x.original.get(settlement)!);
  await fs.unlink(p);await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input),/CONFLICT/);
  await fs.symlink(path.join(x.dir,settlement),p);await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input));await fs.unlink(p);
  await fs.writeFile(p,x.original.get(settlement)!);
  const extra=path.join(data,'extra.json');await fs.writeFile(extra,'[]');
  await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input),/CONFLICT/);await fs.unlink(extra);
  await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory({...x.input,expectedManifest:{...x.input.expectedManifest,[settlement]:'0'.repeat(64)}}),/CONFLICT/);
  await assert.rejects(fs.stat(path.join(x.root,'uid-recovery-restores')),{code:'ENOENT'});
}));
test('interrupted snapshot cannot be restored or overwritten; ordinary farm gate serializes capture',async(tctx:TestContext)=>fixture(async x=>{
  const originalOpen=fs.open;
  const mock=tctx.mock.method(fs,'open',async (...args:Parameters<typeof fs.open>)=>{
    if(String(args[0]).includes('uid-recovery-snapshots')&&String(args[0]).endsWith(settlement)&&args[1]==='wx')throw Error('injected interruption');
    return originalOpen(...args);
  });
  try{await assert.rejects(captureIsolatedUidRecoverySnapshot(x.input),/injected interruption/);}finally{mock.mock.restore();}
  const snap=path.join(x.root,'uid-recovery-snapshots',operationId);
  await assert.rejects(fs.stat(path.join(snap,'COMPLETE')),{code:'ENOENT'});
  await assert.rejects(restoreIsolatedUidRecoverySnapshotToNewDirectory(x.input),/CONFLICT/);
  await assert.rejects(captureIsolatedUidRecoverySnapshot(x.input),{code:'EEXIST'});
  let release!:()=>void;const waiting=new Promise<void>(r=>{release=r;});let started!:()=>void;const entry=new Promise<void>(r=>{started=r;});
  const lease=withFarmRequest(farmId,async()=>{started();await waiting;});await entry;
  let captured=false;
  const next=captureIsolatedUidRecoverySnapshot({...x.input,operationId:'new-reviewed-operation'}).then(()=>{captured=true;});
  await new Promise(r=>setTimeout(r,30));assert.equal(captured,false);release();await lease;await next;assert.equal(captured,true);
  for(const [n,b] of x.original)assert.deepEqual(await fs.readFile(path.join(x.dir,n)),b);
}));
test('non-isolated real farm and a disabled execution flag are rejected before copying',async()=>fixture(async x=>{
  await assert.rejects(captureIsolatedUidRecoverySnapshot({...x.input,farmId:'real-farm'}),/DISABLED/);
  process.env.FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED='false';
  await assert.rejects(captureIsolatedUidRecoverySnapshot(x.input),/DISABLED/);
  await assert.rejects(fs.stat(path.join(x.root,'uid-recovery-snapshots')),{code:'ENOENT'});
}));
