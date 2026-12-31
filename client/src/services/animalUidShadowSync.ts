import { getAuthToken, getStoredAuthUser } from './authClient';
import { openFarmProDatabase, resolveFarmDatabaseName } from '../storage/db';
import { prepareAnimalUidShadowRehearsal, type ShadowRehearsalState } from './animalUidShadowRehearsal';
import {
  shadowCanonical, shadowRowsCanonical, shadowCloudCanonical, shadowDigest, shadowUuid, syntheticShadowFarm,
  validShadowManifest, validShadowReceipt, type ShadowManifest, type ShadowStatus, type ShadowRow,
} from '../../../server/src/shared/animalUidShadowProtocol';

const key='animal-uid-shadow-rehearsal-v1';
const stores=['cattle','calves','sales','calvings','breedings','treatments','expenses','feedInventory',
  'activityRecords','vaccines','blvTests','feedingAlertActions','fatteningTransitions','schedules','feedings','photos'] as const;
type Store=typeof stores[number];
type Source='pc'|'phone';
type Selection=Parameters<typeof prepareAnimalUidShadowRehearsal>[1];
type DeviceSidecar={id:typeof key;version:1;farmId:string;source:Source;operationId:string;
  serverGeneration:number;cloudDigest:string;localDigest:string;entries:readonly ShadowRow[]};
const fail=():never=>{throw new Error('個体ID試験の安全条件が変わりました。元の台帳は変更していません。');};
function context(farmId:string) {
  const user=getStoredAuthUser(),token=getAuthToken();
  if (!syntheticShadowFarm(farmId)||!token||!user||user.active!==true||user.role!=='owner'||
      !['standard','pro'].includes(user.plan)||user.farmId!==farmId) return fail();
  const dbName=resolveFarmDatabaseName(farmId);
  // The legacy shared database is deliberately excluded.
  if (dbName!=='farmpro-local-farm-'+encodeURIComponent(farmId)) return fail();
  const guard=()=>{
    const now=getStoredAuthUser();
    if (getAuthToken()!==token||!now||now.id!==user.id||now.farmId!==farmId||now.role!==user.role||
        now.plan!==user.plan||now.active!==true||resolveFarmDatabaseName(farmId)!==dbName) fail();
  };
  return {farmId,dbName,token,guard};
}
type Context=ReturnType<typeof context>;
async function digest(s:string) {
  if (!globalThis.crypto?.subtle) return fail();
  const data=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
  return [...new Uint8Array(data)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function request(ctx:Context,command?:unknown):Promise<ShadowStatus> {
  ctx.guard();
  const res=await fetch('/api/animal-uid-migration/shadow',{
    method:command===undefined?'GET':'POST',cache:'no-store',
    headers:{Authorization:'Bearer '+ctx.token,'Content-Type':'application/json'},
    ...(command===undefined?{}:{body:JSON.stringify(command)}),
  });
  ctx.guard();
  if (!res.ok) throw new Error('隔離試験用の同期経路を確認できません。元の台帳は変更していません。');
  const value=await res.json();
  ctx.guard();
  if (!validShadowReceipt(value,ctx.farmId)||!shadowDigest((value as ShadowStatus).cloudDigest)||
      typeof (value as ShadowStatus).current!=='boolean') return fail();
  return value as ShadowStatus;
}
function localExpected(review:ShadowRehearsalState,source:Source):Record<Store,string> {
  const snapshot=review.snapshots.find(s=>s.source===source);
  if (!snapshot) return fail();
  const h=review.histories[source];
  const result={} as Record<Store,string>;
  for (const store of stores) {
    const rows=store==='cattle'||store==='calves'?snapshot[store]:h[store==='breedings'?'breeding':store];
    if (!Array.isArray(rows)) return fail(); // missing and empty are different
    result[store]=shadowRowsCanonical(rows);
  }
  return result;
}
async function localTransaction(ctx:Context,expected:Record<Store,string>|undefined,
  action:'check'|'stage'|'clear',value?:DeviceSidecar,clearTarget?:string) {
  ctx.guard();
  const db=await openFarmProDatabase();
  ctx.guard();
  if (db.name!==ctx.dbName||db.version!==5||!['metadata',...stores].every(s=>db.objectStoreNames.contains(s))) return fail();
  // One actual IndexedDB transaction covers every reviewed source and the
  // metadata record. No put/delete is ever issued against a business store.
  return new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(['metadata',...stores],action==='check'?'readonly':'readwrite');
    let error:unknown;
    const abort=(cause:unknown)=>{error=cause;try{tx.abort();}catch{/* transaction already ended */}};
    tx.onabort=()=>reject(error??tx.error??new Error('SHADOW_TRANSACTION_ABORTED'));
    tx.onerror=()=>{ /* onabort rejects; do not prevent default */ };
    tx.oncomplete=()=>{try{ctx.guard();resolve();}catch(e){reject(e);}};
    let remaining=stores.length+1;
    let previous:DeviceSidecar|undefined;
    const complete=()=>{
      if (--remaining!==0) return;
      try {
        ctx.guard();
        const metadata=tx.objectStore('metadata');
        if (previous!==undefined && (previous.id!==key||previous.farmId!==ctx.farmId||previous.version!==1||
            !shadowUuid(previous.operationId))) return abort(new Error('SHADOW_METADATA_CONFLICT'));
        if (action==='stage') {
          if (!value) return abort(new Error('SHADOW_MISSING_RECEIPT'));
          if (previous!==undefined&&shadowCanonical(previous)!==shadowCanonical(value))
            return abort(new Error('SHADOW_METADATA_CONFLICT'));
          if (previous===undefined) metadata.put(value);
        } else if (action==='check' && previous!==undefined &&
            (!value || previous.operationId!==value.operationId)) return abort(new Error('SHADOW_METADATA_CONFLICT'));
        else if (action==='clear' && previous!==undefined) {
          if (previous.operationId!==clearTarget) return abort(new Error('SHADOW_METADATA_CONFLICT'));
          metadata.delete(key);
        }
      } catch(e){abort(e);}
    };
    const request=tx.objectStore('metadata').get(key);
    request.onsuccess=()=>{previous=request.result;complete();};
    for (const store of stores) {
      const r=tx.objectStore(store).getAll();
      r.onsuccess=()=>{
        try {
          if (expected&&shadowRowsCanonical(r.result)!==expected[store]) return abort(new Error('SHADOW_SOURCE_CHANGED'));
          complete();
        }catch(e){abort(e);}
      };
    }
  });
}

/**
 * Execute a reviewed synthetic proposal on the actual scoped device DB and
 * authenticated isolated server. Original business records stay unchanged.
 * Server and browser are NOT a distributed transaction: if the device fails
 * after a server ACK, report the partial state and allow exact retry/clear.
 * No UI, live data migration or normal read/write routing is enabled here.
 */
export async function stageAnimalUidShadow(input:{review:ShadowRehearsalState;selected:Selection;source:Source;
  operationId:string;expectedGeneration:number}) {
  if (!['pc','phone'].includes(input.source)||!shadowUuid(input.operationId)||
      !Number.isSafeInteger(input.expectedGeneration)||input.expectedGeneration<0) return fail();
  // Freeze caller evidence before any network/IDB await.
  const review=JSON.parse(shadowCanonical(input.review)) as ShadowRehearsalState;
  const selected=JSON.parse(shadowCanonical(input.selected)) as Selection;
  const {source,operationId,expectedGeneration}=input;
  const ctx=context(review.farmId);
  const prepared=prepareAnimalUidShadowRehearsal(review,selected),staged=prepared.apply(review);
  // In this phase a reviewed history ambiguity holds the entire proposal.
  if (['pc','phone','cloud'].some(s=>prepared.previewExtendedHistory(staged,s as 'pc'|'phone'|'cloud').requiresReview)) return fail();
  const cloud=review.snapshots.find(s=>s.source==='cloud')!;
  const cloudDigest=await digest(shadowCloudCanonical(cloud.cattle,cloud.calves,review.histories.cloud));
  const manifest:ShadowManifest={operationId,cloudDigest,entries:staged.shadow.filter(e=>e.source==='cloud')
    .map(({ledger,syncId,proposedUid,revision})=>({ledger,syncId,proposedUid,revision}))};
  if (!validShadowManifest(manifest)) return fail();
  const expected=localExpected(review,source);
  const localDigest=await digest(shadowCanonical(expected));
  const value:DeviceSidecar={id:key,version:1,farmId:ctx.farmId,source,operationId,
    serverGeneration:expectedGeneration+1,cloudDigest,localDigest,entries:staged.shadow.filter(e=>e.source===source)};
  await localTransaction(ctx,expected,'check',value);
  const receipt=await request(ctx,{action:'stage',expectedGeneration,manifest});
  if (!receipt.current||receipt.cloudDigest!==cloudDigest||receipt.generation!==value.serverGeneration||
      shadowCanonical(receipt.manifest)!==shadowCanonical(manifest)) return fail();
  try {await localTransaction(ctx,expected,'stage',value);}
  catch {throw new Error('クラウド試験用対応表は保存済みです。端末の原本は変更していません。同じ操作IDで再確認するか、試験用対応表のみ取消してください。');}
  return {scope:'isolated-shadow-sidecar-only' as const,receipt,deviceSaved:true as const,canWriteProduction:false as const};
}

export async function getAnimalUidShadowStatus(farmId:string) {
  return request(context(farmId));
}

/** Clearing the sidecar never reverts or overwrites a source row. */
export async function clearAnimalUidShadow(input:{farmId:string;expectedGeneration:number;operationId:string;targetOperationId:string}) {
  if (!shadowUuid(input.operationId)||!shadowUuid(input.targetOperationId)||input.operationId===input.targetOperationId||
      !Number.isSafeInteger(input.expectedGeneration)||input.expectedGeneration<1) return fail();
  const {farmId,expectedGeneration,operationId,targetOperationId}=input;
  const ctx=context(farmId);
  const receipt=await request(ctx,{action:'clear',expectedGeneration,operationId,targetOperationId});
  if (receipt.manifest!==null||receipt.lastOperationId!==operationId||receipt.lastClearTarget!==targetOperationId||receipt.generation!==expectedGeneration+1) return fail();
  try{await localTransaction(ctx,undefined,'clear',undefined,targetOperationId);}
  catch {throw new Error('クラウド試験用対応表は取消済みです。端末の原本は変更していません。同じ取消操作IDで再試行してください。');}
  return {receipt,deviceCleared:true as const,canWriteProduction:false as const};
}
