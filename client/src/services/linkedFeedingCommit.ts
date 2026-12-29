import { getCurrentFarmProPlanId } from '../plans/current-plan';
import type { FeedCostingSnapshot } from './feedCostAllocation';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { openFarmProDatabase, resolveFarmDatabaseName } from '../storage/db';

type LocalRow = { id: string; syncRecordId?: string; cloudUpdatedAt?: string; cloudSyncPending?: boolean; [key: string]: unknown };
type Revision = string | null;
export const LINKED_FREE_DELETE_PREFIX='linked-feeding-free-delete:';
export type LinkedFreeDelete = {id:string;feedingSyncId:string;inventorySyncId:string;cloudSyncDeletePending:true;createdAt:string;updatedAt:string;feedName?:string;feedingDate?:string;amount?:string;unit?:string;request?:LinkedFeedingRequest;retryOrigin?:string};
export function isLinkedFreeDelete(row:{id:unknown}):row is LinkedFreeDelete {
  return String(row.id).startsWith(LINKED_FREE_DELETE_PREFIX);
}
export type LinkedFeedingRequest = {
  operationId: string;
  operation: 'save' | 'delete' | 'allocate' | 'reprice';
  feeding: LocalRow;
  inventory: { id: string };
  feedingRevision: Revision;
  inventoryRevision: Revision;
  costing?: FeedCostingSnapshot;
  allocationAdjustment?: 'preserve-ratio';
  expectedCost?: Pick<FeedCostingSnapshot,'usedQuantity'|'usedCost'|'costUnit'|'averageUnitCost'|'valuationIssue'>;
};
type PairResult = { feeding: LocalRow; inventory: LocalRow };
type LocalPair = { feeding: LocalRow | undefined; inventory: LocalRow | undefined };
type Owner = { token: string; userId: string; farmId: string; dbName: string; plan: string };

// The feature switch controls admission of NEW pairs only. Existing pair
// metadata is a durable integrity boundary, regardless of switch state.
export function linkedFeedingEnabled() { return import.meta.env.VITE_FARMPRO_LINKED_FEEDING === 'true'; }
export function isManagedLinkedFeeding(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  return Boolean(r.pairOperation || r.pairPending || r.pairFeedingId);
}

export function linkedFeedingOwner(): Owner {
  const user = getStoredAuthUser(), token = getAuthToken();
  if (!user?.id || !user.farmId || !token) throw new Error('農場のログイン情報を確認してください。');
  return {token,userId:user.id,farmId:user.farmId,dbName:resolveFarmDatabaseName(user.farmId),plan:getCurrentFarmProPlanId()};
}
export function assertLinkedFeedingOwner(owner: Owner) {
  const now = linkedFeedingOwner();
  if (now.token !== owner.token || now.userId !== owner.userId || now.farmId !== owner.farmId || now.dbName !== owner.dbName || now.plan !== owner.plan)
    throw new Error('農場またはログイン情報が変わりました。同期を中止します。');
}
export function linkedFeedingRetryOrigin(owner: Owner, create=false): string | undefined {
  assertLinkedFeedingOwner(owner);
  try {
    const key='farmpro.linkedFeedingOwner.'+encodeURIComponent(owner.farmId)+'.'+encodeURIComponent(owner.userId);
    let value=localStorage.getItem(key);
    if(!value && create){ value=crypto.randomUUID();localStorage.setItem(key,value); }
    return value||undefined;
  } catch { return undefined; }
}
function validatePair(request: LinkedFeedingRequest, result: PairResult) {
  if (!result?.feeding || !result.inventory || result.feeding.id !== request.feeding.id ||
      result.inventory.id !== request.inventory.id || result.feeding.pairOperation !== request.operationId ||
      result.inventory.pairOperation !== request.operationId ||
      !result.feeding.cloudUpdatedAt || !Number.isFinite(Date.parse(result.feeding.cloudUpdatedAt)) ||
      !result.inventory.cloudUpdatedAt || !Number.isFinite(Date.parse(result.inventory.cloudUpdatedAt)))
    throw new Error('給与と在庫の同期結果を確認できません。');
  if(request.operation==='reprice' || (request.operation==='save' && request.expectedCost)){
    const cost=result.inventory.costing as FeedCostingSnapshot|undefined,expected=request.expectedCost;
    if(!cost||!expected||cost.costUnit!==expected.costUnit || cost.valuationIssue!==expected.valuationIssue ||
      ![cost.usedQuantity,cost.usedCost,cost.averageUnitCost].every(Number.isFinite) ||
      Math.abs(cost.usedQuantity-expected.usedQuantity)>0.000001 ||
      Math.abs(cost.usedCost-expected.usedCost)>0.000001 ||
      Math.abs(cost.averageUnitCost-expected.averageUnitCost)>0.000001)throw new Error('再計算した原価が一致しません。');
  }
  if (request.operation === 'allocate' && JSON.stringify(result.inventory.costing)!==JSON.stringify(request.costing))
    throw new Error('原価配賦の同期結果が一致しません。');
  if (request.operation === 'delete') {
    if (!result.feeding.deletedAt || result.feeding.deletedAt !== result.inventory.deletedAt)
      throw new Error('給与と在庫の削除結果が一致しません。');
  } else if (result.feeding.deletedAt || result.inventory.deletedAt ||
      result.feeding.amount !== result.inventory.quantity || result.feeding.unit !== result.inventory.unit ||
      result.feeding.feedName !== result.inventory.feedName || result.feeding.feedingDate !== result.inventory.transactionDate ||
      result.feeding.amount !== request.feeding.amount || result.feeding.unit !== request.feeding.unit ||
      result.feeding.feedName !== request.feeding.feedName || result.feeding.feedingDate !== request.feeding.feedingDate ||
      result.inventory.transactionType !== '出庫' || result.inventory.pairFeedingId !== result.feeding.id)
    throw new Error('給与と在庫の内容が一致しません。');
}

export async function sendLinkedFeedingCommit(owner: Owner, request: LinkedFeedingRequest): Promise<PairResult> {
  assertLinkedFeedingOwner(owner);
  const response = await fetch('/api/feedings/linked-sync', {
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+owner.token},
    body:JSON.stringify(request),
  });
  assertLinkedFeedingOwner(owner);
  if (!response.ok) {
    if (response.status===409) throw new Error('別の端末で給与または在庫が変更されています。最新の記録を確認してください。');
    throw new Error('給与と在庫の同期結果を確認できません。');
  }
  const result = await response.json() as PairResult;
  assertLinkedFeedingOwner(owner);
  validatePair(request,result);
  return result;
}

function sameSnapshot(a: LocalRow | undefined, b: LocalRow | undefined) {
  // Compare the whole captured row, not only timestamps; two writes can share
  // the same timestamp. Fail closed on a changed shape.
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Apply a paired acknowledgement without overwriting an intervening local edit.
 * The caller must retain the exact pending request on transport failure. */
export async function applyLinkedFeedingCommit(owner: Owner, request: LinkedFeedingRequest, result: PairResult,
  localIds: { feeding:string; inventory:string }, expected: LocalPair): Promise<void> {
  assertLinkedFeedingOwner(owner);validatePair(request,result);
  const db = await openFarmProDatabase();assertLinkedFeedingOwner(owner);
  if (db.name !== owner.dbName) throw new Error('農場の保存先が変更されています。');
  return new Promise<void>((resolve,reject)=>{
    const tx = db.transaction(['feedings','feedInventory'],'readwrite');
    const f = tx.objectStore('feedings'), i=tx.objectStore('feedInventory');
    const fGet=f.get(localIds.feeding),iGet=i.get(localIds.inventory);
    let failure:unknown, reads=0;
    const fail=(e:unknown)=>{failure=e;try{tx.abort();}catch{/* already aborted */}};
    tx.oncomplete=()=>{try{assertLinkedFeedingOwner(owner);resolve();}catch(e){reject(e);}};
    tx.onabort=()=>reject(failure??tx.error??new Error('給与と在庫の保存が中断されました。'));
    tx.onerror=()=>{failure??=tx.error;};
    const ready=()=>{
      try {
        if (++reads!==2) return;
        assertLinkedFeedingOwner(owner);
        if (!sameSnapshot(fGet.result,expected.feeding)||!sameSnapshot(iGet.result,expected.inventory))
          throw new Error('同期中に端末の給与または在庫が変更されました。変更内容を保持します。');
        if (request.operation==='delete') {f.delete(localIds.feeding);i.delete(localIds.inventory);}
        else {
          const next: LocalRow = {...expected.feeding,...result.feeding,id:localIds.feeding,syncRecordId:result.feeding.id,cloudSyncPending:false};
          delete next.pairPending;
          delete next.pairRetryOrigin;
          f.put(next);
          i.put({...expected.inventory,...result.inventory,id:localIds.inventory,syncRecordId:result.inventory.id,cloudSyncPending:false});
        }
      } catch(e){fail(e);}
    };
    fGet.onsuccess=ready;iGet.onsuccess=ready;
  });
}

/** Receive the server-managed pairs together, regardless of which existing
 * screen initiated the refresh. Never replace a pending local edit. */
export async function receiveLinkedFeedings(owner: Owner, restoreMarker?:LinkedFreeDelete): Promise<void> {
  assertLinkedFeedingOwner(owner);
  const response = await fetch('/api/feedings/linked-sync', {
    headers:{Authorization:'Bearer '+owner.token}, cache:'no-store',
  });
  assertLinkedFeedingOwner(owner);
  if (!response.ok) throw new Error('給与と在庫の同期内容を確認できません。');
  const snapshot = await response.json() as {feedings:LocalRow[];inventory:LocalRow[]};
  assertLinkedFeedingOwner(owner);
  if (!Array.isArray(snapshot.feedings)||!Array.isArray(snapshot.inventory)) throw new Error('給与と在庫の同期データが不正です。');
  const fRows = snapshot.feedings.filter(row=>row.pairOperation);
  const iRows = snapshot.inventory.filter(row=>row.pairOperation);
  const pairs = fRows.map(feeding=>{
    const linked=iRows.filter(row=>row.pairFeedingId===feeding.id && row.pairOperation===feeding.pairOperation);
    if (linked.length!==1 || fRows.filter(row=>row.id===feeding.id).length!==1 ||
        iRows.filter(row=>row.id===linked[0].id).length!==1) throw new Error('給与と在庫の対応が一致しません。');
    const inventory=linked[0];
    const request:LinkedFeedingRequest={operationId:String(feeding.pairOperation),operation:feeding.deletedAt?'delete':'save',
      feeding,inventory:{id:inventory.id},feedingRevision:null,inventoryRevision:null};
    validatePair(request,{feeding,inventory});
    return {feeding,inventory};
  });
  if (pairs.length!==iRows.length) throw new Error('給与と在庫の件数が一致しません。');
  if (!pairs.length) {if(restoreMarker)throw new Error('クラウドの対象記録を確認できません。');return;}
  const db=await openFarmProDatabase();assertLinkedFeedingOwner(owner);
  if(db.name!==owner.dbName) throw new Error('農場の保存先が変更されています。');
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(['feedings','feedInventory','metadata'],'readwrite');
    const f=tx.objectStore('feedings'), i=tx.objectStore('feedInventory'),m=tx.objectStore('metadata');
    const fGet=f.getAll(),iGet=i.getAll(),mGet=m.getAll();
    let reads=0,failure:unknown;
    tx.oncomplete=()=>{try{assertLinkedFeedingOwner(owner);resolve();}catch(e){reject(e);}};
    tx.onabort=()=>reject(failure??tx.error??new Error('給与と在庫の受信を中止しました。'));
    const ready=()=>{
      try {
        if(++reads!==3)return;
        assertLinkedFeedingOwner(owner);
        const localF=fGet.result as LocalRow[],localI=iGet.result as LocalRow[];
        const tombstones=(mGet.result as LocalRow[]).filter(isLinkedFreeDelete);
        let restored=false;
        if(restoreMarker && !sameSnapshot(tombstones.find(row=>row.id===restoreMarker.id) as unknown as LocalRow,restoreMarker as unknown as LocalRow))throw new Error('削除確認の状態が変わりました。再確認してください。');
        for(const pair of pairs){
          const tombstone=tombstones.find(row=>row.feedingSyncId===pair.feeding.id || row.inventorySyncId===pair.inventory.id);
          const restoring=Boolean(tombstone && restoreMarker && tombstone.id===restoreMarker.id);
          if(tombstone){
            if(tombstone.feedingSyncId!==pair.feeding.id||tombstone.inventorySyncId!==pair.inventory.id)throw new Error('削除確認中の給与・在庫IDが一致しません。');
            // A Free-only deletion is never automatically sent. Clear the
            // suppression only if the cloud independently confirms both deleted.
            if(pair.feeding.deletedAt){m.delete(tombstone.id);if(restoring)restored=true;continue;}
            if(!restoring)continue;
          }
          const find=(rows:LocalRow[],cloud:LocalRow,prefix:string)=>{
            const matches=rows.filter(row=>(row.syncRecordId||prefix+row.id)===cloud.id);
            if(matches.length>1)throw new Error('給与または在庫の同期IDが重複しています。');
            return matches[0];
          };
          const lf=find(localF,pair.feeding,'feeding:'),li=find(localI,pair.inventory,'feed-inventory:');
          if(lf?.cloudSyncPending||li?.cloudSyncPending)continue;
          const newerOrEqual=(cloud:LocalRow,local?:LocalRow)=>!local?.cloudUpdatedAt||Date.parse(cloud.cloudUpdatedAt!)>=Date.parse(local.cloudUpdatedAt);
          if(!newerOrEqual(pair.feeding,lf)||!newerOrEqual(pair.inventory,li))continue;
          if(pair.feeding.deletedAt){if(lf)f.delete(lf.id);if(li)i.delete(li.id);continue;}
          const fid=lf?.id||pair.feeding.id.replace(/^feeding:/,'');
          const iid=li?.id||pair.inventory.id.replace(/^feed-inventory:/,'');
          if((!lf&&localF.some(row=>row.id===fid))||(!li&&localI.some(row=>row.id===iid)))throw new Error('給与または在庫の保存IDが重複しています。');
          f.put({...lf,...pair.feeding,id:fid,syncRecordId:pair.feeding.id,cloudSyncPending:false});
          i.put({...li,...pair.inventory,id:iid,syncRecordId:pair.inventory.id,cloudSyncPending:false});
          if(restoring){m.delete(tombstone!.id);restored=true;}
        }
        if(restoreMarker&&!restored)throw new Error('クラウドの対象記録を確認できません。');
      }catch(e){failure=e;tx.abort();}
    };
    fGet.onsuccess=ready;iGet.onsuccess=ready;mGet.onsuccess=ready;
  });
}

/** Existing cost-distribution editor: persist the exact joint intent before
 * network I/O. The stock and feeding quantities are never rewritten. */
export async function allocateLinkedFeeding(owner:Owner, inventoryId:string, costing:FeedCostingSnapshot, expectedInventory:LocalRow):Promise<LocalRow> {
  assertLinkedFeedingOwner(owner);
  const db=await openFarmProDatabase();assertLinkedFeedingOwner(owner);
  if(db.name!==owner.dbName)throw new Error('農場の保存先が変更されています。');
  const staged=await new Promise<{request:LinkedFeedingRequest;feeding:LocalRow;inventory:LocalRow}>((resolve,reject)=>{
    const tx=db.transaction(['feedings','feedInventory'],'readwrite'),f=tx.objectStore('feedings'),i=tx.objectStore('feedInventory');
    const fg=f.getAll(),ig=i.get(inventoryId);
    let count=0,failure:unknown,stage:{request:LinkedFeedingRequest;feeding:LocalRow;inventory:LocalRow};
    tx.oncomplete=()=>resolve(stage);
    tx.onabort=()=>reject(failure??tx.error??new Error('原価配賦の保存を中止しました。'));
    const ready=()=>{try{
      if(++count!==2)return;
      assertLinkedFeedingOwner(owner);
      const inventory=ig.result as LocalRow|undefined;
      if(!inventory||!sameSnapshot(inventory,expectedInventory)||inventory.cloudSyncPending||!inventory.pairOperation||!inventory.pairFeedingId)throw new Error('給与・在庫の同期状況を確認してください。');
      const rows=(fg.result as LocalRow[]).filter(row=>(row.syncRecordId||'feeding:'+row.id)===inventory.pairFeedingId);
      const feeding=rows[0];
      if(rows.length!==1||feeding.cloudSyncPending||feeding.pairPending||feeding.pairOperation!==inventory.pairOperation||!feeding.cloudUpdatedAt||!inventory.cloudUpdatedAt)throw new Error('給与・在庫の同期状況を確認してください。');
      const base=inventory.costing as FeedCostingSnapshot|undefined;
      if(!base||['usedQuantity','usedCost','averageUnitCost','costUnit','valuationIssue'].some(k=>base[k as keyof FeedCostingSnapshot]!==costing[k as keyof FeedCostingSnapshot]))throw new Error('元の出庫原価と一致しません。');
      const origin=linkedFeedingRetryOrigin(owner,true);
      if(!origin)throw new Error('端末の保存状態を確認してください。');
      const request:LinkedFeedingRequest={operationId:crypto.randomUUID(),operation:'allocate',feeding:{id:String(inventory.pairFeedingId),amount:feeding.amount,unit:feeding.unit,feedName:feeding.feedName,feedingDate:feeding.feedingDate},inventory:{id:inventory.syncRecordId||'feed-inventory:'+inventory.id},feedingRevision:feeding.cloudUpdatedAt,inventoryRevision:inventory.cloudUpdatedAt,costing};
      stage={request,feeding:{...feeding,pairPending:request,pairRetryOrigin:origin,cloudSyncPending:true},inventory:{...inventory,costing,cloudSyncPending:true,pairOperation:request.operationId}};
      f.put(stage.feeding);i.put(stage.inventory);
    }catch(e){failure=e;tx.abort();}};
    fg.onsuccess=ready;ig.onsuccess=ready;
  });
  const result=await sendLinkedFeedingCommit(owner,staged.request);
  await applyLinkedFeedingCommit(owner,staged.request,result,{feeding:staged.feeding.id,inventory:inventoryId},{feeding:staged.feeding,inventory:staged.inventory});
  return {...staged.inventory,...result.inventory,id:inventoryId,syncRecordId:result.inventory.id,cloudSyncPending:false};
}

/** Derived cost correction has no user-entered new data to queue. If an ACK is
 * lost, the next paired GET sees either the original pair or the committed pair.
 * Never stage an unconfirmed automatic change as a user-owned pending write. */
export async function repriceLinkedFeeding(owner:Owner, expectedInventory:LocalRow, cost:FeedCostingSnapshot):Promise<LocalRow>{
  assertLinkedFeedingOwner(owner);
  const db=await openFarmProDatabase();assertLinkedFeedingOwner(owner);
  if(db.name!==owner.dbName)throw new Error('農場の保存先が変更されています。');
  const captured=await new Promise<{feeding:LocalRow;inventory:LocalRow}>((resolve,reject)=>{
    const tx=db.transaction(['feedings','feedInventory'],'readonly');
    const f=tx.objectStore('feedings').getAll(),i=tx.objectStore('feedInventory').get(expectedInventory.id);
    tx.onabort=()=>reject(tx.error??new Error('原価再計算を中止しました。'));
    tx.oncomplete=()=>{try{
      assertLinkedFeedingOwner(owner);
      const inventory=i.result as LocalRow;
      if(!inventory||!sameSnapshot(inventory,expectedInventory)||inventory.cloudSyncPending||!inventory.pairFeedingId)throw new Error('在庫の変更を確認してください。');
      const rows=(f.result as LocalRow[]).filter(row=>(row.syncRecordId||'feeding:'+row.id)===inventory.pairFeedingId);
      const feeding=rows[0];
      if(rows.length!==1||feeding.cloudSyncPending||feeding.pairPending||feeding.pairOperation!==inventory.pairOperation||!feeding.cloudUpdatedAt||!inventory.cloudUpdatedAt)throw new Error('給与の変更を確認してください。');
      resolve({feeding,inventory});
    }catch(e){reject(e);}};
  });
  const {feeding,inventory}=captured;
  const request:LinkedFeedingRequest={operationId:crypto.randomUUID(),operation:'reprice',
    feeding:{id:String(inventory.pairFeedingId),amount:feeding.amount,unit:feeding.unit,feedName:feeding.feedName,feedingDate:feeding.feedingDate},
    inventory:{id:inventory.syncRecordId||'feed-inventory:'+inventory.id},feedingRevision:feeding.cloudUpdatedAt!,inventoryRevision:inventory.cloudUpdatedAt!,
    expectedCost:{usedQuantity:cost.usedQuantity,usedCost:cost.usedCost,costUnit:cost.costUnit,averageUnitCost:cost.averageUnitCost}};
  const result=await sendLinkedFeedingCommit(owner,request);
  await applyLinkedFeedingCommit(owner,request,result,{feeding:feeding.id,inventory:inventory.id},captured);
  return {...inventory,...result.inventory,id:inventory.id,syncRecordId:result.inventory.id,cloudSyncPending:false};
}
