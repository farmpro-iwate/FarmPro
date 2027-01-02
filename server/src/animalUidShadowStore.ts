import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { currentFarmId } from './farmContext';
import { atomicWrite, lifecycleLock, runtimeRoot, strictRead, withdrawalCompletions } from './accountLifecycle';
import { shadowCanonical, shadowCloudCanonical, shadowCloudHistoryFiles, shadowUuid, syntheticShadowFarm,
  validShadowManifest, validShadowReceipt, type ShadowManifest, type ShadowReceipt, type ShadowRow } from './shared/animalUidShadowProtocol';

const file='animal-uid-shadow-rehearsal-v1.json';
const marker='animal-uid-shadow-isolation.json';
const conflict=():never=>{throw new Error('SHADOW_CONFLICT');};
export function shadowExperimentEnabled() { return process.env.FARMPRO_ANIMAL_UID_SHADOW_ISOLATED==='true'; }
async function assertIsolation(root:string,farmId:string) {
  if (!shadowExperimentEnabled()||!syntheticShadowFarm(farmId)||farmId!==currentFarmId()||
      farmId!==process.env.FARMPRO_ANIMAL_UID_SHADOW_TEST_FARM||!process.env.FARMPRO_DATA_DIR?.trim()||
      root!==runtimeRoot()||root==='/var/data/farmpro'||root.startsWith('/var/data/farmpro/')) throw new Error('SHADOW_DISABLED');
  // Require pre-existing explicit fixture marker; no directory creation or
  // fallback. Refuse symlinked storage paths, including parent components.
  for (const dir of [root,path.join(root,'farms'),path.join(root,'farms',farmId)]) {
    const stat=await fs.lstat(dir);
    if (!stat.isDirectory()||stat.isSymbolicLink()||await fs.realpath(dir)!==dir) throw new Error('SHADOW_DISABLED');
  }
  const expected={version:1,scope:'synthetic-shadow-isolation',farmId};
  const actual=await strictRead(root,'farms/'+farmId+'/'+marker,true);
  if (actual===undefined||shadowCanonical(actual)!==shadowCanonical(expected)) throw new Error('SHADOW_DISABLED');
  if ((await withdrawalCompletions(root)).some(row=>row.farmId===farmId)) throw new Error('SHADOW_DISABLED');
}
const fullNumber=(v:unknown):v is string=>typeof v==='string'&&/^\d{10}$/.test(v);
function birth(row:ShadowRow) {
  const d=row.birthday??row.birthDate;
  return typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&
    new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d&&
    !(row.birthday&&row.birthDate&&row.birthday!==row.birthDate)?d:undefined;
}
function verifyCloudCandidates(manifest:ShadowManifest,cattle:ShadowRow[],calves:ShadowRow[]) {
  const all=[...cattle.map(row=>({ledger:'cattle',row})),...calves.map(row=>({ledger:'calves',row}))];
  for (const e of manifest.entries) {
    const found=all.filter(x=>x.ledger===e.ledger&&x.row.id===e.syncId);
    if (found.length!==1) return conflict();
    const r=found[0].row;
    if (r.animalUid!==undefined||r.deletedAt!==undefined&&r.deletedAt!==''||!fullNumber(r.identificationNumber)||
        !birth(r)||r.cloudUpdatedAt!==e.revision||!Number.isFinite(Date.parse(String(r.createdAt)))||
        !Number.isFinite(Date.parse(String(r.updatedAt)))||Date.parse(String(r.updatedAt))>Date.parse(e.revision)||
        r.cloudSyncPending!==undefined&&r.cloudSyncPending!==false||
        ['promotedAt','promotedCattleId','sourceCalfId','sourceCalfSyncId','animalSyncOrigin','animalSyncBase','animalSyncAttempt','syncWarning']
          .some(k=>r[k]!==undefined)) return conflict();
    if (e.ledger==='cattle'&&e.syncId!=='idn:'+r.identificationNumber ||
        e.ledger==='calves'&&e.syncId.startsWith('calving:')&&e.syncId!=='calving:'+r.calvingId) return conflict();
    if (all.some(other=>other!==found[0]&&(
      other.row.identificationNumber===r.identificationNumber||
      [other.row.earTag,other.row.calfNumber,other.row.temporaryCalfNumber].includes(r.identificationNumber)||
      typeof other.row.animalUid==='string'&&other.row.animalUid.toLowerCase()===e.proposedUid||
      e.ledger==='calves'&&typeof r.calvingId==='string'&&r.calvingId&&other.ledger==='calves'&&other.row.calvingId===r.calvingId))) return conflict();
  }
}
type Command={action:'stage';expectedGeneration:number;manifest:ShadowManifest}|
  {action:'clear';expectedGeneration:number;operationId:string;targetOperationId:string};
export async function runAnimalUidShadowStore(farmId:string, command?:unknown) {
  return lifecycleLock(async root=>{
    await assertIsolation(root,farmId);
    const base='farms/'+farmId+'/';
    const cattle=await strictRead(root,base+'cattle-record-sync.json',true);
    const calves=await strictRead(root,base+'calves-sync.json',true);
    if (!Array.isArray(cattle)||!Array.isArray(calves)) return conflict();
    if ([...cattle,...calves].some(r=>!r||typeof r.id!=='string'||!r.id.trim())) return conflict();
    const histories:Record<string,ShadowRow[]>={};
    for (const [name,source] of Object.entries(shadowCloudHistoryFiles)) {
      const rows=await strictRead(root,base+source,true);
      if (!Array.isArray(rows)) return conflict();
      histories[name]=rows;
    }
    const cloudDigest=crypto.createHash('sha256').update(shadowCloudCanonical(cattle,calves,histories)).digest('hex');
    const stored=await strictRead(root,base+file,true);
    const state:ShadowReceipt=stored===undefined?{version:1,farmId,generation:0,manifest:null,lastOperationId:null}:stored;
    if (!validShadowReceipt(state,farmId)) throw new Error('SHADOW_STORAGE_INVALID');
    const status=(s:ShadowReceipt)=>({...s,cloudDigest,current:s.manifest===null||s.manifest.cloudDigest===cloudDigest});
    if (command===undefined) return status(state);
    if (!command||typeof command!=='object'||Array.isArray(command)) throw new Error('SHADOW_INVALID');
    const c=command as Command;
    if (!Number.isSafeInteger(c.expectedGeneration)||c.expectedGeneration<0) throw new Error('SHADOW_INVALID');
    if (c.action==='stage') {
      if (Object.keys(c).sort().join(',')!=='action,expectedGeneration,manifest'||!validShadowManifest(c.manifest)) throw new Error('SHADOW_INVALID');
      if (c.manifest.cloudDigest!==cloudDigest) return conflict();
      verifyCloudCandidates(c.manifest,cattle,calves);
      if (state.lastOperationId===c.manifest.operationId) {
        if (state.manifest&&shadowCanonical(state.manifest)===shadowCanonical(c.manifest)&&
            c.expectedGeneration===state.generation-1) return status(state);
        return conflict();
      }
      if (state.generation!==c.expectedGeneration||state.generation>=Number.MAX_SAFE_INTEGER||state.manifest!==null) return conflict();
      const next:ShadowReceipt={version:1,farmId,generation:state.generation+1,lastOperationId:c.manifest.operationId,manifest:c.manifest};
      await atomicWrite(root,base+file,next);
      return status(next);
    }
    if (c.action==='clear') {
      if (Object.keys(c).sort().join(',')!=='action,expectedGeneration,operationId,targetOperationId'||!shadowUuid(c.operationId)||
          !shadowUuid(c.targetOperationId)||c.operationId===c.targetOperationId) throw new Error('SHADOW_INVALID');
      if (state.lastOperationId===c.operationId&&state.manifest===null&&state.lastClearTarget===c.targetOperationId&&c.expectedGeneration===state.generation-1) return status(state);
      if (state.generation!==c.expectedGeneration||state.generation>=Number.MAX_SAFE_INTEGER||state.manifest?.operationId!==c.targetOperationId) return conflict();
      const next:ShadowReceipt={version:1,farmId,generation:state.generation+1,lastOperationId:c.operationId,lastClearTarget:c.targetOperationId,manifest:null};
      await atomicWrite(root,base+file,next);
      return status(next);
    }
    throw new Error('SHADOW_INVALID');
  });
}
