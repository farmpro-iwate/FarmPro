import type { FarmProBackup } from '../storage/backup';
import type { StoredRecord } from '../storage/types';

type Stores=FarmProBackup['stores'];
type Pair={feeding:StoredRecord;inventory:StoredRecord};
const error=()=>{throw new Error('給与・飼料在庫の連動記録が一致しないため、全件復元を中止しました。');};
const fId=(row:StoredRecord)=>String(row.syncRecordId||'feeding:'+row.id);
const iId=(row:StoredRecord)=>String(row.syncRecordId||'feed-inventory:'+row.id);
function canonical(value:unknown):string{
  const sort=(v:unknown):unknown=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,item])=>[k,sort(item)])):v;
  return JSON.stringify(sort(value));
}
function pairs(stores:Stores):Map<string,Pair>{
  const f=stores.feedings||[],i=stores.feedInventory||[];
  const result=new Map<string,Pair>(),used=new Set<string>();
  for(const feeding of f){
    if(!feeding.pairOperation&&!feeding.pairPending)continue;
    const pending=feeding.pairPending as {operationId?:string;operation?:string;inventory?:{id?:string}}|undefined;
    const matches=i.filter(row=>row.pairFeedingId===fId(feeding)||
      (pending?.inventory?.id&&iId(row)===pending.inventory.id));
    if(matches.length!==1||result.has(fId(feeding)))error();
    const inventory=matches[0];
    if(used.has(iId(inventory)))error();
    const expected=pending?.operation==='delete'?feeding.pairOperation:pending?.operationId||feeding.pairOperation;
    if(!expected||inventory.pairOperation!==expected||
       feeding.amount!==inventory.quantity||feeding.unit!==inventory.unit||
       feeding.feedName!==inventory.feedName||feeding.feedingDate!==inventory.transactionDate||
       inventory.transactionType!=='出庫')error();
    if(pending&&(!feeding.cloudSyncPending||!inventory.cloudSyncPending))error();
    used.add(iId(inventory));result.set(fId(feeding),{feeding,inventory});
  }
  if(i.some(row=>row.pairOperation&&!used.has(iId(row))))error();
  return result;
}
export function assertLinkedFeedingSnapshot(stores:Stores):void{pairs(stores);}

/** Full replacement must not remove or change an already acknowledged
 * managed pair independently of the authoritative paired endpoint. */
export function assertLinkedFeedingReplacement(current:Stores,incoming:Stores):void{
  const old=pairs(current),next=pairs(incoming);
  for(const row of current.metadata||[]){
    if(String(row.id).startsWith('linked-feeding-free-delete:')&&
       !(incoming.metadata||[]).some(candidate=>candidate.id===row.id&&canonical(candidate)===canonical(row)))error();
  }
  for(const [id,existing] of old){
    const candidate=next.get(id);
    if(!candidate||existing.feeding.pairPending||existing.feeding.cloudSyncPending||existing.inventory.cloudSyncPending||
      candidate.feeding.pairOperation!==existing.feeding.pairOperation||
      candidate.feeding.cloudUpdatedAt!==existing.feeding.cloudUpdatedAt||
      candidate.inventory.cloudUpdatedAt!==existing.inventory.cloudUpdatedAt||
      canonical(candidate.feeding)!==canonical(existing.feeding)||
      canonical(candidate.inventory)!==canonical(existing.inventory))error();
  }
}
