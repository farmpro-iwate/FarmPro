/**
 * Offline rehearsal utility. It never restores onto the active farm and
 * cannot operate on a real farm or outside the disposable isolated root.
 * A snapshot is accepted only with an independently supplied exact manifest.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { runtimeRoot } from './accountLifecycle';
import { currentFarmId } from './farmContext';
import { withFarmRequest, withIsolatedUidRecoveryRequest } from './farmRequestGate';
import { uidExecutionFarm, uidExecutionJournal, uidExecutionKernelLock } from './animalUidExecutionFence';

type Manifest = Record<string, string>;
type Input = { farmId: string; operationId: string; expectedManifest: Manifest };
const reserved = new Set([uidExecutionJournal, uidExecutionKernelLock, 'animal-uid-execution.lock',
  'animal-uid-execution-approval.json', ...[uidExecutionJournal,'calves-sync.json','cattle-record-sync.json'].map(n=>n+'.uid-execution.tmp')]);
const maxFile=32*1024*1024, maxTotal=128*1024*1024;
const sha=(v:Buffer)=>crypto.createHash('sha256').update(v).digest('hex');
const fail=():never=>{throw Error('ANIMAL_UID_SNAPSHOT_CONFLICT');};
const validName=(n:string)=>/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.json$/.test(n)&&!reserved.has(n);
const compare=(a:string[],b:string[])=>{const sorted=[...b].sort();return a.length===b.length&&[...a].sort().every((x,i)=>x===sorted[i]);};
const sameManifest=(a:Manifest,b:Manifest)=>compare(Object.keys(a),Object.keys(b))&&Object.keys(a).every(n=>a[n]===b[n]);

async function directory(p:string){
  const s=await fs.lstat(p);
  if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(p)!==p)fail();
}
async function raw(p:string,limit=maxFile){
  const fd=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const s=await fd.stat();
    if(!s.isFile()||s.nlink!==1||s.size>limit)fail();
    const b=await fd.readFile();
    if(b.length!==s.size||b.length>limit)fail();
    return b;
  }finally{await fd.close();}
}
async function syncedFile(p:string,data:Buffer){
  const fd=await fs.open(p,'wx',0o600);
  try{await fd.writeFile(data);await fd.sync();}finally{await fd.close();}
}
async function syncedDir(p:string){
  const fd=await fs.open(p,'r');try{await fd.sync();}finally{await fd.close();}
}
async function scope(input:Input) {
  const root=runtimeRoot(), temp=await fs.realpath(os.tmpdir());
  if(!input||!uidExecutionFarm(input.farmId)||currentFarmId()!==input.farmId||
    process.env.FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED!=='true'||
    process.env.FARMPRO_ANIMAL_UID_EXECUTION_FARM!==input.farmId||
    path.dirname(root)!==temp||!path.basename(root).startsWith('farmpro-uid-execution-')||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(input.operationId))throw Error('ANIMAL_UID_SNAPSHOT_DISABLED');
  const dir=path.join(root,'farms',input.farmId);
  for(const p of [root,path.join(root,'farms'),dir])await directory(p);
  const m=JSON.parse((await raw(path.join(root,'farmpro-uid-execution-isolated.json'),4096)).toString('utf8'));
  if(m?.format!=='farmpro-uid-execution-isolated-v1'||m.farmId!==input.farmId)fail();
  const expected=input.expectedManifest;
  if(!expected||typeof expected!=='object'||Array.isArray(expected)||Object.keys(expected).length>1000||
    !Object.keys(expected).every(n=>validName(n)&&typeof expected[n]==='string'&&/^[a-f0-9]{64}$/.test(expected[n]))||
    !['calves-sync.json','cattle-record-sync.json'].every(n=>Object.prototype.hasOwnProperty.call(expected,n)))fail();
  return {root,dir,expected};
}
async function contents(dir:string,expected:Manifest,active:boolean){
  await directory(dir);
  const names=(await fs.readdir(dir)).filter(n=>!active||!reserved.has(n));
  if(!compare(names,Object.keys(expected)))fail();
  let total=0;const files=new Map<string,Buffer>();
  for(const n of names){
    const b=await raw(path.join(dir,n));total+=b.length;
    if(total>maxTotal||sha(b)!==expected[n])fail();
    JSON.parse(b.toString('utf8'));files.set(n,b);
  }
  return files;
}
async function parent(root:string,name:string){
  const p=path.join(root,name);
  try{await fs.mkdir(p,{mode:0o700});await syncedDir(root);}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  await directory(p);return p;
}
function freezeInput(input:Input):Input{
  if(!input||!input.expectedManifest||typeof input.expectedManifest!=='object'||Array.isArray(input.expectedManifest))fail();
  return {...input,expectedManifest:Object.freeze({...input.expectedManifest})};
}
function descriptor(input:Input){
  return {format:'farmpro-uid-recovery-snapshot-v1',farmId:input.farmId,operationId:input.operationId,manifest:input.expectedManifest};
}
// A failed or interrupted copy has no COMPLETE marker and cannot be restored
// or silently replaced. The explicit operator must preserve it for review.
async function publish(root:string,kind:string,input:Input,files:Map<string,Buffer>){
  const p=await parent(root,kind), dest=path.join(p,input.operationId);
  await fs.mkdir(dest,{mode:0o700});await syncedDir(p);
  const data=path.join(dest,'data');await fs.mkdir(data,{mode:0o700});
  for(const [n,b] of files)await syncedFile(path.join(data,n),b);
  await syncedDir(data);
  await contents(data,input.expectedManifest,false);
  const meta=Buffer.from(JSON.stringify(descriptor(input)));
  await syncedFile(path.join(dest,'manifest.json'),meta);
  await syncedDir(dest);
  await syncedFile(path.join(dest,'COMPLETE'),Buffer.from(sha(meta)));
  await syncedDir(dest);await syncedDir(p);
  return dest;
}
export async function captureIsolatedUidRecoverySnapshot(input:Input){
  input=freezeInput(input);
  const {root,dir,expected}=await scope(input);
  return withFarmRequest(input.farmId,async()=>{
    // The ordinary gate rejects unfinished migrations. The same farm mutex
    // excludes the isolated executor and other cooperating ordinary requests.
    const checked=await scope(input);
    if(checked.root!==root||checked.dir!==dir)fail();
    const files=await contents(dir,expected,true);
    // Re-read before publishing, so a direct bypass detected here fails closed.
    await contents(dir,expected,true);
    return publish(root,'uid-recovery-snapshots',input,files);
  });
}
export async function restoreIsolatedUidRecoverySnapshotToNewDirectory(input:Input){
  input=freezeInput(input);
  const {root}=await scope(input);
  return withIsolatedUidRecoveryRequest(input.farmId,async()=>{
    if((await scope(input)).root!==root)fail();
    const p=path.join(root,'uid-recovery-snapshots');
    await directory(p);
    const snap=path.join(p,input.operationId);await directory(snap);
    if(!compare(await fs.readdir(snap),['data','manifest.json','COMPLETE']))fail();
    const meta=await raw(path.join(snap,'manifest.json'),1024*1024);
    const complete=await raw(path.join(snap,'COMPLETE'),64);
    if(complete.toString('utf8')!==sha(meta))fail();
    const d=JSON.parse(meta.toString('utf8'));
    if(d.format!=='farmpro-uid-recovery-snapshot-v1'||d.farmId!==input.farmId||
      d.operationId!==input.operationId||!d.manifest||!sameManifest(d.manifest,input.expectedManifest))fail();
    const files=await contents(path.join(snap,'data'),input.expectedManifest,false);
    // Restore only to a new directory outside farms/. Never overwrite a
    // live file, even if the original has changed since capture.
    return publish(root,'uid-recovery-restores',input,files);
  });
}
