import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { runWithFarm } from './farmContext';
import { createToken, type AuthUser } from './authStore';
import { executeIsolatedAnimalUidMigration, executeAuthorizedIsolatedUidMigration, issueAuthorizedIsolatedUidApproval } from './animalUidExecution';
import { withFarmRequest, withIsolatedUidRecoveryRequest } from './farmRequestGate';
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

async function pauseChild(dir:string,where:'after-first'|'before-second'){
  const approvalSha256=hash(await bytes(dir,'animal-uid-execution-approval.json'));
  const script=`
    import fs from 'node:fs/promises';
    import {runWithFarm} from ${JSON.stringify(new URL('./farmContext.ts',import.meta.url).href)};
    import {executeIsolatedAnimalUidMigration} from ${JSON.stringify(new URL('./animalUidExecution.ts',import.meta.url).href)};
    const input=${JSON.stringify({farmId,ownerId,operationId,approvalSha256,action:'commit'})};
    const where=${JSON.stringify(where)},rename=fs.rename;
    fs.rename=async (from,to)=>{
      if(where==='before-second'&&String(to).endsWith('/cattle-record-sync.json')){
        process.stdout.write('PAUSED\\n');process.kill(process.pid,'SIGSTOP');
      }
      await rename(from,to);
      if(where==='after-first'&&String(to).endsWith('/calves-sync.json')){
        process.stdout.write('PAUSED\\n');process.kill(process.pid,'SIGSTOP');
      }
    };
    await runWithFarm(input.farmId,()=>executeIsolatedAnimalUidMigration(input));
  `;
  const child=spawn(process.execPath,['--import',fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs',import.meta.url)),
    '--input-type=module','-e',script],{env:process.env,stdio:['ignore','pipe','pipe']});
  const done=once(child,'exit');
  try{
    await new Promise<void>((resolve,reject)=>{
      let out='',err='';
      const timer=setTimeout(()=>reject(Error('child pause timeout: '+err)),15000);
      child.stderr.on('data',x=>err+=String(x));
      child.stdout.on('data',x=>{out+=String(x);if(out.includes('PAUSED')){clearTimeout(timer);resolve();}});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('child exited before pause: '+err));});
      child.once('error',e=>{clearTimeout(timer);reject(e);});
    });
    return {child,done};
  }catch(e){child.kill('SIGKILL');await done;throw e;}
}
test('separate process holds the farm lock through partial write; SIGKILL releases it and restart commits exact bytes',async()=>fixture(async x=>{
  const {child,done}=await pauseChild(x.dir,'after-first');
  try{
    await assert.rejects(x.execute(),/EXECUTION_BUSY/);
    await assert.rejects(readJson('calves-sync.json',[]),/EXECUTION_BUSY/);
    await assert.rejects(writeJson('sales-sync.json',[{id:'wrong'}]),/EXECUTION_BUSY/);
    assert.equal(JSON.parse(await bytes(x.dir,'calves-sync.json'))[0].animalUid,uid1);
  }finally{child.kill('SIGKILL');const [,signal]=await done;assert.equal(signal,'SIGKILL');}
  await assert.rejects(readJson('calves-sync.json',[]),/EXECUTION_PENDING/);
  const r=await x.execute();assert.equal(r.phase,'committed');
  assert.equal(JSON.parse(await bytes(x.dir,'cattle-record-sync.json'))[0].animalUid,uid2);
  assert.deepEqual(await x.execute(),r);
}));
test('SIGKILL before second rename leaves only reserved scratch; approved rollback restores exact originals',async()=>fixture(async x=>{
  const {child,done}=await pauseChild(x.dir,'before-second');
  try{assert.equal((await fs.lstat(path.join(x.dir,'cattle-record-sync.json.uid-execution.tmp'))).isFile(),true);}
  finally{child.kill('SIGKILL');const [,signal]=await done;assert.equal(signal,'SIGKILL');}
  const r=await x.execute('rollback');assert.equal(r.phase,'rolled-back');
  await unchanged(x.dir,x.original);
  await assert.rejects(fs.stat(path.join(x.dir,'cattle-record-sync.json.uid-execution.tmp')),{code:'ENOENT'});
}));
test('reserved scratch symlink is never removed or followed during recovery',async()=>fixture(async x=>{
  const source=path.join(x.root,'unrelated.json'),scratch=path.join(x.dir,'calves-sync.json.uid-execution.tmp');
  await fs.writeFile(source,'protected');await fs.symlink(source,scratch);
  await assert.rejects(x.execute(),/CONFLICT/);await unchanged(x.dir,x.original);
  assert.equal(await fs.readFile(source,'utf8'),'protected');assert.equal((await fs.lstat(scratch)).isSymbolicLink(),true);
}));

const storeNames=['settings','masters','cattle','calves','breedings','calvings','treatments','vaccines','blvTests','schedules','activityRecords','feedings','feedingGuide','feedingAlertActions','feedInventory','supplyInventory','fatteningTransitions','sales','expenses','photos','metadata'];
function stable(value:any):any{
  return Array.isArray(value)?value.map(stable):value&&typeof value==='object'
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
}
function deviceExport(original:Record<string,string>,id:number){
  const stores:Record<string,any[]>=Object.fromEntries(storeNames.map(name=>[name,[]]));
  stores.calves=JSON.parse(original['calves-sync.json']).map((r:any)=>({...r,id,syncRecordId:r.id}));
  stores.cattle=JSON.parse(original['cattle-record-sync.json']).map((r:any)=>({...r,id:id+1,syncId:r.id}));
  stores.sales=[{id:id+2,amount:500000}];
  return {format:'farmpro-backup',schemaVersion:5,farm:{id:farmId},stores};
}
const owner:AuthUser={id:ownerId,farmId,farmName:'Fixture',name:'Fixture Owner',email:'owner@example.invalid',role:'owner',active:true,plan:'standard'};
async function authorizeFixture(x:Parameters<Parameters<typeof fixture>[0]>[0]){
  const pc=deviceExport(x.original,10),phone=deviceExport(x.original,50);
  const source=(v:typeof pc)=>hash(JSON.stringify(stable(v.stores)));
  x.approval.sourceSha256={pc:source(pc),phone:source(phone)};
  const approvalSha256=await x.approve();
  const users=path.join(x.root,'users.json');
  await fs.writeFile(users,JSON.stringify([owner]));
  const command={token:createToken(owner),farmId,operationId,approvalSha256,action:'commit' as const,
    confirmed:true,deviceExports:{pc:JSON.stringify(pc),phone:JSON.stringify(phone)}};
  return {pc,phone,source,users,command};
}
test('authenticated owner and distinct exact PC/phone exports match the operator-approved manifest',async()=>fixture(async x=>{
  const {command,pc,phone}=await authorizeFixture(x);
  assert.notEqual(pc.stores.calves[0].id,phone.stores.calves[0].id);
  const r=await executeAuthorizedIsolatedUidMigration(command);
  assert.equal(r.ownerId,ownerId);assert.equal(r.phase,'committed');assert.deepEqual(r.sourceSha256,x.approval.sourceSha256);
  assert.deepEqual(await executeAuthorizedIsolatedUidMigration(command),r);
}));
test('forged token, revoked owner, member, Free plan and unconfirmed action cannot write',async()=>fixture(async x=>{
  const {command,users}=await authorizeFixture(x);
  await assert.rejects(executeAuthorizedIsolatedUidMigration({...command,token:command.token+'x'}),/FORBIDDEN/);
  await assert.rejects(executeAuthorizedIsolatedUidMigration({...command,confirmed:false}),/INVALID/);
  for(const patch of [{active:false},{role:'member'},{plan:'free'},{farmId:'different-farm'}]){
    await fs.writeFile(users,JSON.stringify([{...owner,...patch}]));
    await assert.rejects(executeAuthorizedIsolatedUidMigration(command),/FORBIDDEN/);
  }
  await unchanged(x.dir,x.original);
}));
test('changed export or mismatching business content with freshly approved hash is refused before writes',async()=>fixture(async x=>{
  const {command,phone,source}=await authorizeFixture(x);
  phone.stores.sales[0].amount=1;
  await assert.rejects(executeAuthorizedIsolatedUidMigration({...command,deviceExports:{...command.deviceExports,phone:JSON.stringify(phone)}}),/CONFLICT/);
  phone.stores.calves[0].name='different business data';
  x.approval.sourceSha256.phone=source(phone);
  const approvalSha256=await x.approve();
  await assert.rejects(executeAuthorizedIsolatedUidMigration({...command,approvalSha256,deviceExports:{...command.deviceExports,phone:JSON.stringify(phone)}}),/CONFLICT/);
  await unchanged(x.dir,x.original);
}));

test('portable activity reference is not a pending animal mutation; actual queue still blocks',async()=>fixture(async x=>{
  const {command,pc,phone,source}=await authorizeFixture(x);
  pc.stores.activityRecords=[{id:'activity-pc',animalSyncId:'manual-calf:fixture'}];
  phone.stores.activityRecords=[{id:'activity-phone',animalSyncId:'manual-calf:fixture'}];
  // A genuine outstanding queue is still rejected even when freshly approved.
  phone.stores.activityRecords[0].cloudSyncPending=true;
  x.approval.sourceSha256={pc:source(pc),phone:source(phone)};
  let approvalSha256=await x.approve();
  const execute=()=>executeAuthorizedIsolatedUidMigration({...command,approvalSha256,deviceExports:{pc:JSON.stringify(pc),phone:JSON.stringify(phone)}});
  await assert.rejects(execute(),/CONFLICT/);await unchanged(x.dir,x.original);
  delete phone.stores.activityRecords[0].cloudSyncPending;
  x.approval.sourceSha256.phone=source(phone);approvalSha256=await x.approve();
  assert.equal((await execute()).phase,'committed');
}));

test('operator issuance binds exact reviewed bytes to both exports and full current cloud manifest; creates only approval',async()=>fixture(async x=>{
  const {command}=await authorizeFixture(x);
  const p=path.join(x.dir,'animal-uid-execution-approval.json'),raw=await fs.readFile(p,'utf8');
  await fs.unlink(p);
  const issue={...command,reviewedApprovalRaw:raw};
  assert.deepEqual(await issueAuthorizedIsolatedUidApproval(issue),{status:'issued',operationId,approvalSha256:hash(raw)});
  assert.equal(await fs.readFile(p,'utf8'),raw);
  await unchanged(x.dir,x.original);
  await assert.rejects(fs.stat(path.join(x.dir,'animal-uid-execution-journal.json')), {code:'ENOENT'});
  await assert.rejects(issueAuthorizedIsolatedUidApproval(issue),/CONFLICT/);
  assert.equal(await fs.readFile(p,'utf8'),raw);
  assert.equal((await executeAuthorizedIsolatedUidMigration(command)).phase,'committed');
}));
test('operator issuance rejects wrong digest, changed source, stale unrelated cloud file and unconfirmed or unauthorized operation without issuing',async()=>fixture(async x=>{
  const {command,phone}=await authorizeFixture(x);
  const p=path.join(x.dir,'animal-uid-execution-approval.json'),raw=await fs.readFile(p,'utf8');
  await fs.unlink(p);
  const issue={...command,reviewedApprovalRaw:raw};
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...issue,approvalSha256:'0'.repeat(64)}),/INVALID/);
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...issue,confirmed:false}),/INVALID/);
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...issue,token:issue.token+'x'}),/FORBIDDEN/);
  phone.stores.sales[0].amount=1;
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...issue,deviceExports:{...issue.deviceExports,phone:JSON.stringify(phone)}}),/CONFLICT/);
  const file=path.join(x.dir,'sales-sync.json');
  await fs.writeFile(file,'[{"id":"unreviewed"}]');
  await assert.rejects(issueAuthorizedIsolatedUidApproval(issue),/CONFLICT/);
  await assert.rejects(fs.stat(p),{code:'ENOENT'});
  assert.equal(await fs.readFile(file,'utf8'),'[{"id":"unreviewed"}]');
  await fs.writeFile(file,x.original['sales-sync.json']);
  await unchanged(x.dir,x.original);
}));

test('cloud cattle legacy numeric hint is preserved but is not identity or business evidence',async()=>fixture(async x=>{
  const f='cattle-record-sync.json',rows=JSON.parse(x.original[f]);
  rows[0].legacyId=999;
  x.original[f]=JSON.stringify(rows);
  x.approval.cloudManifest[f]=hash(x.original[f]);
  await fs.writeFile(path.join(x.dir,f),x.original[f]);
  const {pc,phone,source,command}=await authorizeFixture(x);
  delete pc.stores.cattle[0].legacyId;
  delete phone.stores.cattle[0].legacyId;
  x.approval.sourceSha256={pc:source(pc),phone:source(phone)};
  const sha=await x.approve(),p=path.join(x.dir,'animal-uid-execution-approval.json'),raw=await fs.readFile(p,'utf8');
  await fs.unlink(p);
  const input={...command,approvalSha256:sha,deviceExports:{pc:JSON.stringify(pc),phone:JSON.stringify(phone)}};
  // Unknown cloud business fields are still blockers, even with fresh digest.
  rows[0].unknownBusinessField='new';
  const other=JSON.stringify(rows);
  await fs.writeFile(path.join(x.dir,f),other);
  x.approval.cloudManifest[f]=hash(other);
  const unknown=JSON.stringify(x.approval);
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...input,approvalSha256:hash(unknown),reviewedApprovalRaw:unknown}),/CONFLICT/);
  // Invalid legacy hint type is not accepted silently.
  delete rows[0].unknownBusinessField;rows[0].legacyId='999';
  const malformed=JSON.stringify(rows);
  await fs.writeFile(path.join(x.dir,f),malformed);
  x.approval.cloudManifest[f]=hash(malformed);
  const bad=JSON.stringify(x.approval);
  await assert.rejects(issueAuthorizedIsolatedUidApproval({...input,approvalSha256:hash(bad),reviewedApprovalRaw:bad}),/CONFLICT/);
  await assert.rejects(fs.stat(p),{code:'ENOENT'});
  await fs.writeFile(path.join(x.dir,f),x.original[f]);
  assert.equal((await issueAuthorizedIsolatedUidApproval({...input,reviewedApprovalRaw:raw})).status,'issued');
  const result=await executeAuthorizedIsolatedUidMigration(input);
  assert.equal(result.phase,'committed');
  assert.equal(JSON.parse(await bytes(x.dir,f))[0].legacyId,999);
  assert.notEqual(pc.stores.cattle[0].id,phone.stores.cattle[0].id);
}));

test('pending migration fences every ordinary farm request before its callback, including direct filesystem paths; recovery can resume',async tctx=>fixture(async x=>{
  const mock=interruptSecond(tctx);
  try{await assert.rejects(x.execute(),/injected interruption/);}finally{mock.mock.restore();}
  let entered=false;
  await assert.rejects(withFarmRequest(farmId,async()=>{
    entered=true;
    await fs.rm(x.dir,{recursive:true,force:true});
  }),/EXECUTION_PENDING/);
  assert.equal(entered,false);
  assert.equal(await bytes(x.dir,'cattle-record-sync.json'),x.original['cattle-record-sync.json']);
  assert.equal(await withFarmRequest('unrelated-gate-fixture',async()=>42),42);
  const r=await x.execute();assert.equal(r.phase,'committed');
  assert.equal(await withFarmRequest(farmId,async()=>42),42);
}));
test('ordinary farm lease cannot elevate into recovery, and recovery excludes normal farms',async()=>fixture(async x=>{
  await assert.rejects(withFarmRequest(farmId,()=>withIsolatedUidRecoveryRequest(farmId,async()=>42)),/FORBIDDEN/);
  await assert.rejects(withIsolatedUidRecoveryRequest('unrelated-gate-fixture',async()=>42),/DISABLED/);
  await unchanged(x.dir,x.original);
}));
