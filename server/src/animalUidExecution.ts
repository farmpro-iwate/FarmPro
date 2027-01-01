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
import { withFarmRequest } from './farmRequestGate';
import { withAnimalLedgerWriteLock } from './animalPromotionIdentity';
import { uidExecutionFarm, uidExecutionJournal } from './animalUidExecutionFence';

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
const reserved = new Set([uidExecutionJournal,lockFile,approvalFile]);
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
const pending=(r:Row)=>Object.entries(r).some(([k,v])=>
  (/Sync(?:FreeEdit|Delete)?Pending$/.test(k)&&v===true)||(k.startsWith('animalSync')&&v!==undefined)||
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
// Flush file and directory before returning; a crash before rename may leave
// a temp file, which is deliberately treated as a conflict, never ignored.
async function durableReplace(dir:string,name:string,raw:string){
  const tmp=path.join(dir,name+'.'+crypto.randomUUID()+'.tmp');
  const fd=await fs.open(tmp,'wx',0o600);
  try{await fd.writeFile(raw,'utf8');await fd.sync();}finally{await fd.close();}
  await fs.rename(tmp,path.join(dir,name));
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
 * An exclusive leftover lock or temp file requires offline operator review.
 * Ordinary app writers use the existing single-process lock and journal fence.
 */
export async function executeIsolatedAnimalUidMigration(input:Input){
  if(!input||!sha(input.approvalSha256)||!safe(input.operationId)||!safe(input.ownerId)||
      !['commit','rollback'].includes(input.action)||currentFarmId()!==input.farmId) return invalid();
  return withFarmRequest(input.farmId,()=>runWithFarm(input.farmId,()=>withAnimalLedgerWriteLock(()=>lifecycleLock(async()=>{
    const dir=await scope(input.farmId);
    const lock=await fs.open(path.join(dir,lockFile),'wx',0o600);
    try{
      const raw=await readRegular(path.join(dir,approvalFile),256*1024);
      if(digest(raw)!==input.approvalSha256)return conflict();
      const a=parseApproval(raw,input.farmId,input.ownerId,input.operationId);
      let j=await readJournal(dir);
      if(!j){
        if(input.action!=='commit')return conflict();
        const before=await manifest(dir);
        if(!equalManifest(before,a.cloudManifest))return conflict();
        const original=Object.fromEntries(await Promise.all(ledgers.map(async k=>[k,await readRegular(path.join(dir,k))]))) as Record<Ledger,string>;
        if(ledgers.some(k=>digest(original[k])!==before[k]))return conflict();
        j={...derive(a,original,before),approvalSha256:input.approvalSha256};
        const jr=JSON.stringify(j);
        if(Buffer.byteLength(jr)>64*1024*1024)return invalid();
        await durableReplace(dir,uidExecutionJournal,jr);
      }else assertJournal(j,a,input.approvalSha256);
      const now=await manifest(dir);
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
    }finally{await lock.close();await fs.unlink(path.join(dir,lockFile));}
  }))));
}
