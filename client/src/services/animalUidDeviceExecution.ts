// Isolated fixture adapter only. No route, startup handler, or production
// farm is permitted. The approved receipt digest must be supplied separately.
import { createFarmProBackup, type FarmProBackup } from '../storage/backup';
import { FARM_PRO_STORE_NAMES, openFarmProDatabase } from '../storage/db';
import type { StoredRecord } from '../storage/types';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { withAnimalSync } from './animalRecordSyncSafety';
import { exactRepairStores, repairSourceHash } from './reviewedDeviceRepairPlan';
import { assertNoPendingSnapshotWrites } from './snapshotPendingGuard';

type Ledger = 'calves-sync.json' | 'cattle-record-sync.json';
type Change = { ledger: Ledger; syncId: string; expectedRevision: string; revision: string; animalUid: string };
type Receipt = { format: string; farmId: string; ownerId: string; operationId: string; phase: string;
  approvalSha256: string; sourceSha256: {pc:string;phone:string}; changes: Change[] };
const fail = (): never => { throw Error('ANIMAL_UID_DEVICE_EXECUTION_CONFLICT'); };
const sha = (s:unknown):s is string => typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
const safe = (s:unknown):s is string => typeof s==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const stamp = (s:unknown):s is string => typeof s==='string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s;
const uuid = (s:unknown):s is string => typeof s==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
async function digest(s:string) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
function session(r:Receipt){
  const u=getStoredAuthUser(), token=getAuthToken();
  if(!u||u.id!==r.ownerId||u.farmId!==r.farmId||u.active!==true||u.role!=='owner'||
      !['standard','pro'].includes(u.plan)||!token)return fail();
  return JSON.stringify([u.id,u.farmId,u.plan,token]);
}
function stableKey(store:'calves'|'cattle',r:StoredRecord){
  if(store==='calves')return r.syncRecordId || (r.calvingId?'calving:'+r.calvingId:undefined);
  return r.syncId || (r.identificationNumber?'idn:'+r.identificationNumber:undefined);
}
function derive(stores:FarmProBackup['stores'],r:Receipt){
  assertNoPendingSnapshotWrites(stores);
  const all=[...stores.calves,...stores.cattle];
  return r.changes.map(c=>{
    const store=c.ledger==='calves-sync.json'?'calves' as const:'cattle' as const;
    const matches=stores[store].filter(row=>stableKey(store,row)===c.syncId);
    const row=matches[0];
    if(matches.length!==1||!row||row.animalUid!==undefined||row.deletedAt||row.promotedAt||row.promotedCattleId||
        row.managementStatus==='牛台帳へ移行済み'||row.sourceCalfId!==undefined||row.sourceCalfSyncId!==undefined||
        row.cloudUpdatedAt!==c.expectedRevision||typeof row.identificationNumber!=='string'||!/^\d{10}$/.test(row.identificationNumber)||
        typeof row.birthday!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.birthday)||
        !Number.isFinite(Date.parse(row.birthday))||new Date(row.birthday).toISOString().slice(0,10)!==row.birthday||
        Object.entries(row).some(([k,v])=>k.startsWith('animalSync')&&v!==undefined||k==='syncWarning'&&!!v)||
        all.some(x=>x!==row&&(x.identificationNumber===row.identificationNumber||x.sourceCalfSyncId===c.syncId||
          (typeof x.animalUid==='string'&&x.animalUid.toLowerCase()===c.animalUid))))return fail();
    return {store,after:{...row,animalUid:c.animalUid,cloudUpdatedAt:c.revision}};
  });
}

export async function executeIsolatedDeviceUidMigration(raw:string,receiptSha256:string,device:'pc'|'phone',confirmed:boolean){
  if(confirmed!==true||!sha(receiptSha256)||raw.length>100000||!['pc','phone'].includes(device)||
      await digest(raw)!==receiptSha256)return fail();
  const r=JSON.parse(raw) as Receipt;
  if(!r||r.format!=='farmpro-uid-execution-receipt-v1'||r.phase!=='committed'||
      !/^synthetic-uid-execution-[a-zA-Z0-9_-]{1,80}$/.test(r.farmId)||!safe(r.ownerId)||!safe(r.operationId)||
      !sha(r.approvalSha256)||!sha(r.sourceSha256?.pc)||!sha(r.sourceSha256?.phone)||
      !Array.isArray(r.changes)||!r.changes.length||r.changes.length>100)return fail();
  const keys=new Set<string>(),uids=new Set<string>();
  for(const c of r.changes){
    if(!c||!['calves-sync.json','cattle-record-sync.json'].includes(c.ledger)||typeof c.syncId!=='string'||
      !(c.ledger==='calves-sync.json'?/^(?:manual-calf:|calving:)(?!\d+$)\S+$/.test(c.syncId):/^idn:\d{10}$/.test(c.syncId))||
      !uuid(c.animalUid)||!stamp(c.expectedRevision)||!stamp(c.revision)||Date.parse(c.revision)!==Date.parse(c.expectedRevision)+1||
      keys.has(c.ledger+':'+c.syncId)||uids.has(c.animalUid))return fail();
    keys.add(c.ledger+':'+c.syncId);uids.add(c.animalUid);
  }
  const expected=session(r), assertOwner=()=>{if(session(r)!==expected)fail();};
  const markerId='isolated-uid-execution:'+r.operationId;
  return withAnimalSync('calves',()=>withAnimalSync('cattle',async()=>{
    assertOwner();
    const before=await createFarmProBackup('isolated-uid-execution');
    assertOwner();
    const db=await openFarmProDatabase();
    if(db.name!=='farmpro-local-farm-'+encodeURIComponent(r.farmId)||before.farm?.id!==r.farmId)return fail();
    const marker=before.stores.metadata.find(x=>x.id===markerId);
    if(marker){
      if(marker.receiptSha256!==receiptSha256||marker.device!==device)return fail();
      // No replay of writes over subsequent ordinary edits.
      return {status:'already-applied' as const,changes:0};
    }
    if(await repairSourceHash(before.stores)!==r.sourceSha256[device])return fail();
    const changes=derive(before.stores,r);
    const original=exactRepairStores(before.stores);
    const archive='farmpro.isolatedUidArchive.'+r.farmId+'.'+r.operationId+'.'+device;
    const saved=JSON.stringify(before);
    const previous=window.localStorage.getItem(archive);
    if(previous===null)window.localStorage.setItem(archive,saved);
    const stored=window.localStorage.getItem(archive);
    if(!stored||exactRepairStores((JSON.parse(stored) as FarmProBackup).stores)!==original)return fail();
    assertOwner();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(FARM_PRO_STORE_NAMES,'readwrite');
      const current={} as FarmProBackup['stores'];
      let remaining=FARM_PRO_STORE_NAMES.length, error:unknown;
      const abort=(e:unknown)=>{error=e;try{tx.abort();}catch{/* already aborted */}};
      tx.onabort=()=>reject(error??tx.error??Error('ANIMAL_UID_DEVICE_EXECUTION_ABORT'));
      tx.onerror=()=>{error??=tx.error;};tx.oncomplete=()=>resolve();
      for(const name of FARM_PRO_STORE_NAMES){
        const read=tx.objectStore(name).getAll();
        read.onsuccess=()=>{
          current[name]=read.result;
          if(--remaining)return;
          try{
            assertOwner();
            if(exactRepairStores(current)!==original)fail();
            for(const c of changes){
              const write=tx.objectStore(c.store).put(c.after);
              write.onsuccess=()=>{try{assertOwner();}catch(e){abort(e);}};
            }
            const write=tx.objectStore('metadata').add({id:markerId,receiptSha256,device});
            write.onsuccess=()=>{try{assertOwner();}catch(e){abort(e);}};
          }catch(e){abort(e);}
        };
      }
    });
    return {status:'applied' as const,changes:changes.length};
  }));
}
