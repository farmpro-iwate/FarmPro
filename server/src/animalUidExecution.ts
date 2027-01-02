/**
 * Explicitly isolated server-side UID executor. No route, no automatic startup,
 * no production switch. An operator supplies a separately approved manifest.
 * Only a disposable synthetic root under OS temp is accepted.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { lifecycleLock, runtimeRoot, withdrawalCompletions } from './accountLifecycle';
import { currentFarmId, runWithFarm } from './farmContext';
import { verifyToken } from './authStore';
import { withFarmRequest, withIsolatedUidRecoveryRequest } from './farmRequestGate';
import { withAnimalLedgerWriteLock } from './animalPromotionIdentity';
import { uidExecutionFarm, uidExecutionJournal, uidExecutionKernelLock } from './animalUidExecutionFence';

const ledgers = ['calves-sync.json', 'cattle-record-sync.json'] as const;
type Ledger = typeof ledgers[number];
type Row = Record<string, unknown> & { id: string };
type Manifest = Record<string, string>;
type Selection = { ledger: Ledger; syncId: string; expectedRevision: string; animalUid: string };
type Approval = {
  format: 'farmpro-uid-execution-approval-v1'; farmId: string; ownerId: string; operationId: string;
  sourceSha256: { pc: string; phone: string }; cloudManifest: Manifest;
  selections: Selection[];
};
type Change = Selection & { revision: string };
type Journal = {
  format: 'farmpro-uid-execution-journal-v1'; farmId: string; approvalSha256: string;
  operationId: string; phase: 'committing' | 'rolling-back' | 'committed' | 'rolled-back';
  before: Manifest; after: Manifest; original: Record<Ledger, string>; replacement: Record<Ledger,string>;
  changes: Change[];
};
const digest = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const sha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const safe = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const stamp = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const object = (v: unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const conflict = (): never => { throw Error('ANIMAL_UID_EXECUTION_CONFLICT'); };
const invalid = (): never => { throw Error('ANIMAL_UID_EXECUTION_INVALID'); };
const equalManifest = (a: Manifest,b: Manifest) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k=>a[k]===b[k]);
const lockFile = 'animal-uid-execution.lock';
const approvalFile = 'animal-uid-execution-approval.json';
const rootMarker = 'farmpro-uid-execution-isolated.json';
const temporaryNames=[uidExecutionJournal,...ledgers].map(k=>k+'.uid-execution.tmp');
const reserved = new Set([uidExecutionJournal,lockFile,approvalFile,uidExecutionKernelLock,...temporaryNames]);
const max = 32*1024*1024;
async function readRegular(p: string, limit=max) {
  const stat=await fs.lstat(p);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit) return invalid();
  return fs.readFile(p,'utf8');
}
async function assertDirectory(p:string) {
  const s=await fs.lstat(p);
  if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(p)!==p) return invalid();
}
async function scope(farmId:string) {
  if(process.env.FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED!=='true'||!uidExecutionFarm(farmId)||
      farmId!==process.env.FARMPRO_ANIMAL_UID_EXECUTION_FARM||currentFarmId()!==farmId) throw Error('ANIMAL_UID_EXECUTION_DISABLED');
  const root=runtimeRoot(), temp=await fs.realpath(os.tmpdir());
  if(path.dirname(root)!==temp||!path.basename(root).startsWith('farmpro-uid-execution-')) throw Error('ANIMAL_UID_EXECUTION_DISABLED');
  await assertDirectory(root); await assertDirectory(path.join(root,'farms'));
  const dir=path.join(root,'farms',farmId); await assertDirectory(dir);
  const marker=JSON.parse(await readRegular(path.join(root,rootMarker),4096));
  if(marker?.format!=='farmpro-uid-execution-isolated-v1'||marker.farmId!==farmId) throw Error('ANIMAL_UID_EXECUTION_DISABLED');
  if((await withdrawalCompletions(root)).some(r=>r.farmId===farmId)) throw Error('FARM_WITHDRAWN');
  return dir;
}
async function manifest(dir:string):Promise<Manifest> {
  const result:Manifest=Object.create(null);
  for(const name of (await fs.readdir(dir)).sort()) {
    if(reserved.has(name)) continue;
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.json$/.test(name)) return invalid();
    result[name]=digest(await readRegular(path.join(dir,name)));
  }
  if(ledgers.some(k=>!result[k])) return invalid();
  return result;
}
function parseApproval(raw:string,farmId:string,ownerId:string,operationId:string):Approval {
  const a=JSON.parse(raw) as Approval;
  if(!a||a.format!=='farmpro-uid-execution-approval-v1'||a.farmId!==farmId||a.ownerId!==ownerId||
     a.operationId!==operationId||!safe(ownerId)||!safe(operationId)||!sha(a.sourceSha256?.pc)||!sha(a.sourceSha256?.phone)||
     !object(a.cloudManifest)||!Object.values(a.cloudManifest).every(sha)||!Array.isArray(a.selections)||
     !a.selections.length||a.selections.length>100) return invalid();
  const keys=new Set<string>(), uids=new Set<string>();
  for(const s of a.selections){
    if(!s||!ledgers.includes(s.ledger)||typeof s.syncId!=='string'||
      !(s.ledger===ledgers[0]?/^(?:manual-calf:|calving:)(?!\d+$)\S+$/.test(s.syncId):/^idn:\d{10}$/.test(s.syncId))||
      !stamp(s.expectedRevision)||!uuid(s.animalUid)||keys.has(s.ledger+':'+s.syncId)||uids.has(s.animalUid)) return invalid();
    keys.add(s.ledger+':'+s.syncId);uids.add(s.animalUid);
  }
  return a;
}
function rows(raw:string):Row[]{
  const v=JSON.parse(raw);
  if(!Array.isArray(v)||v.some(r=>!object(r)||typeof r.id!=='string'||!r.id.trim())||
      new Set(v.map(r=>r.id)).size!==v.length) return invalid();
  return v;
}
const pending=(r:Row,relatedStore=false)=>Object.entries(r).some(([k,v])=>
  (/Sync(?:FreeEdit|Delete)?Pending$/.test(k)&&v===true)||(k.startsWith('animalSync')&&v!==undefined&&!(relatedStore&&k==='animalSyncId'))||
  (k==='syncWarning'&&!!v));
function derive(a:Approval, original:Record<Ledger,string>, before:Manifest):Journal {
  const data=Object.fromEntries(ledgers.map(k=>[k,rows(original[k])])) as Record<Ledger,Row[]>;
  const all=ledgers.flatMap(k=>data[k]);
  const changes:Change[]=[];
  for(const s of a.selections){
    const r=data[s.ledger].find(r=>r.id===s.syncId);
    if(!r||r.animalUid!==undefined||r.deletedAt||pending(r)||r.promotedAt||r.promotedCattleId||
       r.managementStatus==='牛台帳へ移行済み'||r.sourceCalfId!==undefined||r.sourceCalfSyncId!==undefined||!stamp(r.cloudUpdatedAt)||
       r.cloudUpdatedAt!==s.expectedRevision||typeof r.identificationNumber!=='string'||!/^\d{10}$/.test(r.identificationNumber)||
       typeof r.birthday!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.birthday)||!Number.isFinite(Date.parse(r.birthday))||
       new Date(r.birthday).toISOString().slice(0,10)!==r.birthday||
       all.some(x=>x!==r&&(x.identificationNumber===r.identificationNumber||x.id===r.id||x.sourceCalfSyncId===s.syncId||
         (typeof x.animalUid==='string'&&x.animalUid.toLowerCase()===s.animalUid)))) return conflict();
    if(s.ledger===ledgers[1]&&s.syncId!=='idn:'+r.identificationNumber) return conflict();
    if(s.ledger===ledgers[0]&&s.syncId.startsWith('calving:')&&s.syncId!=='calving:'+r.calvingId) return conflict();
    const t=Date.parse(s.expectedRevision)+1;
    if(!Number.isFinite(t))return invalid();
    const revision=new Date(t).toISOString();
    Object.assign(r,{animalUid:s.animalUid,cloudUpdatedAt:revision});
    changes.push({...s,revision});
  }
  const replacement=Object.fromEntries(ledgers.map(k=>[k,a.selections.some(s=>s.ledger===k)?JSON.stringify(data[k],null,2):original[k]])) as Record<Ledger,string>;
  const after={...before};for(const k of ledgers)after[k]=digest(replacement[k]);
  return {format:'farmpro-uid-execution-journal-v1',farmId:a.farmId,approvalSha256:'',operationId:a.operationId,phase:'committing',
    before,after,original,replacement,changes};
}
// Flush file and directory before returning. Recovery may discard only the
// reserved unrenamed scratch file after validating approved ledger bytes.
async function durableReplace(dir:string,name:string,raw:string){
  const tmp=path.join(dir,name+'.uid-execution.tmp');
  const fd=await fs.open(tmp,'wx',0o600);
  try{await fd.writeFile(raw,'utf8');await fd.sync();}finally{await fd.close();}
  await fs.rename(tmp,path.join(dir,name));
  const parent=await fs.open(dir,'r');try{await parent.sync();}finally{await parent.close();}
}
// Called only under the kernel lock, after the approved before/after bytes
// have been revalidated. These names are exclusively reserved scratch space;
// never discard arbitrary files or symlinks.
async function clearInterruptedTemps(dir:string){
  for(const name of temporaryNames){
    const p=path.join(dir,name);
    try{
      const st=await fs.lstat(p);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>64*1024*1024)return conflict();
      await fs.unlink(p);
    }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
  const parent=await fs.open(dir,'r');try{await parent.sync();}finally{await parent.close();}
}
async function readJournal(dir:string):Promise<Journal|undefined>{
  try{return JSON.parse(await readRegular(path.join(dir,uidExecutionJournal),64*1024*1024));}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
}
function assertJournal(j:Journal,a:Approval,approvalSha256:string){
  if(j.format!=='farmpro-uid-execution-journal-v1'||j.farmId!==a.farmId||j.operationId!==a.operationId||
     j.approvalSha256!==approvalSha256||!['committing','rolling-back','committed','rolled-back'].includes(j.phase)||
     !equalManifest(j.before,a.cloudManifest)||ledgers.some(k=>digest(j.original[k])!==j.before[k]))return conflict();
  const expected=derive(a,j.original,j.before);
  if(!equalManifest(j.after,expected.after)||ledgers.some(k=>j.replacement[k]!==expected.replacement[k])||
      JSON.stringify(j.changes)!==JSON.stringify(expected.changes))return conflict();
}
function checkCurrent(j:Journal,now:Manifest,partial:boolean) {
  if(Object.keys(j.before).length!==Object.keys(now).length) return conflict();
  for(const k of Object.keys(j.before)){
    if(!Object.prototype.hasOwnProperty.call(now,k))return conflict();
    if(partial&&ledgers.includes(k as Ledger)){
      if(now[k]!==j.before[k]&&now[k]!==j.after[k])return conflict();
    }else if(now[k]!==j.before[k])return conflict();
  }
}
type Input={farmId:string;ownerId:string;operationId:string;approvalSha256:string;action:'commit'|'rollback'};
/** Call only from trusted isolated operator code, NOT a user request/body.
 * A persisted, exact approval is required. One operation per fixture root.
 * Crash recovery never guesses: only byte-exact before/after states allowed.
 * A legacy lock requires offline review. The isolated farm request gate
 * holds a Linux kernel lock across the entire operation, including recovery.
 */
export async function executeIsolatedAnimalUidMigration(input:Input){return execute(input);}

// No HTTP route is registered. The trusted operator must supply the exact
// independently reviewed approval digest and both complete device exports.
// Account identity is derived from the server's read-only token verification.
type AuthorizedInput=Omit<Input,'ownerId'> & {token:string; confirmed:boolean; deviceExports:{pc:string;phone:string}};
export async function executeAuthorizedIsolatedUidMigration(input:AuthorizedInput){
  if(!input||!uidExecutionFarm(input.farmId)||input.confirmed!==true||typeof input.token!=='string'||input.token.length>4096||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.token)||
    !input.deviceExports||!['pc','phone'].every(k=>typeof input.deviceExports[k as 'pc'|'phone']==='string'))return invalid();
  // Scope check precedes reading any user or farm data.
  return runWithFarm(input.farmId,()=>withIsolatedUidRecoveryRequest(input.farmId,async()=>{
    await scope(input.farmId);
    const user=await verifyToken(input.token,{readOnly:true});
    if(!user||user.farmId!==input.farmId||user.role!=='owner'||!['standard','pro'].includes(user.plan))throw Error('ANIMAL_UID_EXECUTION_FORBIDDEN');
    const command={farmId:input.farmId,ownerId:user.id,operationId:input.operationId,approvalSha256:input.approvalSha256,action:input.action};
    return execute(command,{token:input.token,deviceExports:input.deviceExports});
  }));
}
const deviceStores=['settings','masters','cattle','calves','breedings','calvings','treatments','vaccines','blvTests','schedules','activityRecords','feedings','feedingGuide','feedingAlertActions','feedInventory','supplyInventory','fatteningTransitions','sales','expenses','photos','metadata'];
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(typeof value==='number'&&!Number.isFinite(value))return invalid();
  if(!object(value))return value;
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
}
// Local PK and sync transport fields are not business data. Any other
// difference (including unknown fields) is a conservative rejection.
function business(row:Record<string,unknown>,cloudCattle=false){
  const transport=new Set(['id','syncId','syncRecordId','cloudUpdatedAt','cloudSyncPending','syncWarning']);
  // The cattle API explicitly discards the cloud's numeric legacyId on
  // download. It is a transport hint, never identity evidence. Preserve it
  // in the raw ledger/manifest, ignore only this known cloud-only integer.
  if(cloudCattle&&row.legacyId!==undefined){
    if(typeof row.legacyId!=='number'||!Number.isSafeInteger(row.legacyId)||row.legacyId<1)return conflict();
    transport.add('legacyId');
  }
  return JSON.stringify(canonical(Object.fromEntries(Object.entries(row).filter(([key])=>!transport.has(key)))));
}
function verifyDeviceEvidence(raw:string,a:Approval,device:'pc'|'phone',cloud:Record<Ledger,string>){
  if(Buffer.byteLength(raw)>max)return invalid();
  const v=JSON.parse(raw);
  if(v?.format!=='farmpro-backup'||v.schemaVersion!==5||v.farm?.id!==a.farmId||!object(v.stores)||
    Object.keys(v.stores).length!==deviceStores.length)return conflict();
  const stores:Record<string,Record<string,unknown>[]>={};
  for(const name of deviceStores){
    const list=v.stores[name];
    if(!Array.isArray(list)||list.some(r=>!object(r)||!(typeof r.id==='string'&&r.id.length||typeof r.id==='number'&&Number.isSafeInteger(r.id)))||
      new Set(list.map(r=>JSON.stringify(r.id))).size!==list.length)return conflict();
    stores[name]=[...list].sort((x,y)=>JSON.stringify(x.id)<JSON.stringify(y.id)?-1:JSON.stringify(x.id)>JSON.stringify(y.id)?1:0);
    if(list.some(r=>pending(r as Row,name!=='calves'&&name!=='cattle')||(name==='feedings'&&r.pairPending)||
      (name==='metadata'&&String(r.id).startsWith('supply-linked-sync:'))||
      (name==='metadata'&&r.id==='supply-inventory-sync-v1'&&(!Array.isArray(r.pending)||r.pending.length>0))))return conflict();
  }
  if(digest(JSON.stringify(canonical(stores)))!==a.sourceSha256[device])return conflict();
  const all=[...stores.calves,...stores.cattle];
  for(const s of a.selections){
    const target=rows(cloud[s.ledger]).find(r=>r.id===s.syncId);
    const local=stores[s.ledger===ledgers[0]?'calves':'cattle'].filter(r=>
      (s.ledger===ledgers[0]?r.syncRecordId||(r.calvingId?'calving:'+r.calvingId:undefined):r.syncId||(r.identificationNumber?'idn:'+r.identificationNumber:undefined))===s.syncId);
    const r=local[0];
    if(!target||local.length!==1||r.identificationNumber!==target.identificationNumber||r.birthday!==target.birthday||
      business(r)!==business(target,s.ledger===ledgers[1])||r.cloudUpdatedAt!==s.expectedRevision||r.animalUid!==undefined||r.deletedAt||r.promotedAt||r.promotedCattleId||
      r.managementStatus==='牛台帳へ移行済み'||r.sourceCalfId!==undefined||r.sourceCalfSyncId!==undefined||
      all.some(x=>x!==r&&(x.identificationNumber===r.identificationNumber||x.sourceCalfSyncId===s.syncId||
      (typeof x.animalUid==='string'&&x.animalUid.toLowerCase()===s.animalUid))))return conflict();
  }
}
async function execute(input:Input,authenticated?:{token:string;deviceExports:{pc:string;phone:string}}){
  if(!input||!sha(input.approvalSha256)||!safe(input.operationId)||!safe(input.ownerId)||
      !['commit','rollback'].includes(input.action)||currentFarmId()!==input.farmId) return invalid();
  return withIsolatedUidRecoveryRequest(input.farmId,()=>runWithFarm(input.farmId,()=>withAnimalLedgerWriteLock(()=>lifecycleLock(async()=>{
    const dir=await scope(input.farmId);
    // Legacy exclusive lock is intentionally not auto-removed. New executions
    // use the kernel lock already acquired by withFarmRequest.
    try{await fs.lstat(path.join(dir,lockFile));throw Object.assign(Error('legacy lock requires offline review'),{code:'EEXIST'});}
    catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    {
      const raw=await readRegular(path.join(dir,approvalFile),256*1024);
      if(digest(raw)!==input.approvalSha256)return conflict();
      const a=parseApproval(raw,input.farmId,input.ownerId,input.operationId);
      if(authenticated){
        // Recheck inside the lifecycle lock, just before any migration write.
        const user=await verifyToken(authenticated.token,{readOnly:true});
        if(!user||user.id!==input.ownerId||user.farmId!==input.farmId||user.role!=='owner'||!['standard','pro'].includes(user.plan))throw Error('ANIMAL_UID_EXECUTION_FORBIDDEN');
      }
      let j=await readJournal(dir);
      if(j)assertJournal(j,a,input.approvalSha256);
      if(authenticated){
        const source=j?.original??Object.fromEntries(await Promise.all(ledgers.map(async k=>[k,await readRegular(path.join(dir,k))]))) as Record<Ledger,string>;
        for(const device of ['pc','phone'] as const)verifyDeviceEvidence(authenticated.deviceExports[device],a,device,source);
      }
      if(!j){
        if(input.action!=='commit')return conflict();
        const before=await manifest(dir);
        if(!equalManifest(before,a.cloudManifest))return conflict();
        await clearInterruptedTemps(dir);
        const original=Object.fromEntries(await Promise.all(ledgers.map(async k=>[k,await readRegular(path.join(dir,k))]))) as Record<Ledger,string>;
        if(ledgers.some(k=>digest(original[k])!==before[k]))return conflict();
        j={...derive(a,original,before),approvalSha256:input.approvalSha256};
        const jr=JSON.stringify(j);
        if(Buffer.byteLength(jr)>64*1024*1024)return invalid();
        await durableReplace(dir,uidExecutionJournal,jr);
      }
      const now=await manifest(dir);
      if(j.phase==='committed'){if(!equalManifest(now,j.after))return conflict();}
      else if(j.phase==='rolled-back'){if(!equalManifest(now,j.before))return conflict();}
      else checkCurrent(j,now,true);
      await clearInterruptedTemps(dir);
      if(j.phase==='committed'){
        if(input.action!=='commit'||!equalManifest(now,j.after))return conflict();
      }else if(j.phase==='rolled-back'){
        if(input.action!=='rollback'||!equalManifest(now,j.before))return conflict();
      }else{
        checkCurrent(j,now,true);
        if(j.phase==='rolling-back'&&input.action!=='rollback')return conflict();
        if(input.action==='rollback'&&j.phase!=='rolling-back'){
          j.phase='rolling-back';await durableReplace(dir,uidExecutionJournal,JSON.stringify(j));
        }
        const desired=input.action==='commit'?j.after:j.before;
        const bytes=input.action==='commit'?j.replacement:j.original;
        for(const k of ledgers){
          const current=await manifest(dir);checkCurrent(j,current,true);
          if(current[k]!==desired[k])await durableReplace(dir,k,bytes[k]);
        }
        if(!equalManifest(await manifest(dir),desired))return conflict();
        j.phase=input.action==='commit'?'committed':'rolled-back';
        await durableReplace(dir,uidExecutionJournal,JSON.stringify(j));
      }
      return {format:'farmpro-uid-execution-receipt-v1' as const,farmId:a.farmId,ownerId:a.ownerId,operationId:a.operationId,
        approvalSha256:input.approvalSha256,phase:j.phase,sourceSha256:a.sourceSha256,
        changes:j.phase==='committed'?j.changes:[]};
    }
  }))));
}

// Trusted operator entry point only. No application route, no production
// execution or candidate selection. The independent review digest is supplied
// separately from the proposal bytes; a matching digest alone does not prove
// that related histories were reviewed. The caller must establish that first.
// Only an absent approval file in the disposable synthetic root may be issued.
type ApprovalIssueInput = Omit<AuthorizedInput,'action'> & { reviewedApprovalRaw:string };
export async function issueAuthorizedIsolatedUidApproval(input:ApprovalIssueInput){
  if(!input||!uidExecutionFarm(input.farmId)||input.confirmed!==true||
    typeof input.token!=='string'||input.token.length>4096||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.token)||
    !safe(input.operationId)||!sha(input.approvalSha256)||typeof input.reviewedApprovalRaw!=='string'||
    Buffer.byteLength(input.reviewedApprovalRaw)>256*1024||
    digest(input.reviewedApprovalRaw)!==input.approvalSha256||
    !input.deviceExports||!['pc','phone'].every(k=>typeof input.deviceExports[k as 'pc'|'phone']==='string'))return invalid();
  return runWithFarm(input.farmId,()=>withFarmRequest(input.farmId,()=>withAnimalLedgerWriteLock(()=>lifecycleLock(async()=>{
    const dir=await scope(input.farmId);
    const user=await verifyToken(input.token,{readOnly:true});
    if(!user||user.farmId!==input.farmId||user.role!=='owner'||!['standard','pro'].includes(user.plan))throw Error('ANIMAL_UID_EXECUTION_FORBIDDEN');
    const a=parseApproval(input.reviewedApprovalRaw,input.farmId,user.id,input.operationId);
    // Never replace existing approval, intent, obsolete lock or reserved scratch.
    for(const name of [approvalFile,uidExecutionJournal,lockFile,...temporaryNames]){
      try{await fs.lstat(path.join(dir,name));return conflict();}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    }
    const before=await manifest(dir);
    if(!equalManifest(before,a.cloudManifest))return conflict();
    const original=Object.fromEntries(await Promise.all(ledgers.map(async k=>[k,await readRegular(path.join(dir,k))]))) as Record<Ledger,string>;
    if(ledgers.some(k=>digest(original[k])!==before[k]))return conflict();
    derive(a,original,before);
    for(const device of ['pc','phone'] as const)verifyDeviceEvidence(input.deviceExports[device],a,device,original);
    if(!equalManifest(await manifest(dir),before))return conflict();
    // Exclusive create: interruption may leave a partial file, which is
    // conservatively rejected by the executor's exact approved digest check.
    // Do not overwrite or automatically repair it.
    const fd=await fs.open(path.join(dir,approvalFile),'wx',0o600);
    try{await fd.writeFile(input.reviewedApprovalRaw,'utf8');await fd.sync();}finally{await fd.close();}
    const parent=await fs.open(dir,'r');try{await parent.sync();}finally{await parent.close();}
    return {status:'issued' as const,operationId:a.operationId,approvalSha256:input.approvalSha256};
  }))));
}

// Pure validation and transformation for the offline production-package builder.
// This deliberately does not call scope(), authStore, any writer, or the live
// executor. The caller must independently authorize the exact source manifest
// and validate owner/related-history evidence before invoking this function.
export function planOfflineUidPackage(input:{approvalRaw:string;farmId:string;ownerId:string;operationId:string;original:Record<Ledger,string>;manifest:Manifest;deviceExports:{pc:string;phone:string}}){
  const a=parseApproval(input.approvalRaw,input.farmId,input.ownerId,input.operationId);
  if(!equalManifest(input.manifest,a.cloudManifest)||ledgers.some(k=>digest(input.original[k])!==input.manifest[k]))return conflict();
  for(const device of ['pc','phone'] as const)verifyDeviceEvidence(input.deviceExports[device],a,device,input.original);
  const result=derive(a,input.original,input.manifest);
  return {after:result.after,replacement:result.replacement,changes:result.changes};
}
