import { validateMarketBenchmark, type MarketBenchmark } from '../utils/marketComparison';
import { assertAnimalSyncContext, sameAnimalSyncRecord, withAnimalSyncRequest, type AnimalSyncContext } from './animalRecordSyncSafety';
import { openFarmProDatabase } from '../storage/db';

/** Only market reference values are portable. Sale confirmations contain device-specific IDs. */
export type MarketValues = {
  id: string; market: string; date: string; sex: MarketBenchmark['sex'];
  averageYen: number | null; overallAverageYen: number | null;
  averageWeightKg: number | null; overallAverageWeightKg: number | null;
  taxBasis: MarketBenchmark['taxBasis']; source: string;
};
export type CloudMarketReference = MarketValues & { revision: number };
export type SyncableMarket = MarketBenchmark & { marketCloudBase?: CloudMarketReference; marketSyncPending?: true };

export function referenceValues(r: MarketBenchmark | CloudMarketReference): MarketValues {
  return {id:r.id,market:r.market,date:r.date,sex:r.sex,averageYen:r.averageYen,
    overallAverageYen:r.overallAverageYen??null,averageWeightKg:r.averageWeightKg??null,
    overallAverageWeightKg:r.overallAverageWeightKg??null,taxBasis:r.taxBasis,source:r.source??''};
}
function validCloud(raw:unknown):raw is CloudMarketReference {
  if (!raw || typeof raw!=='object'||Array.isArray(raw)) return false;
  const row=raw as CloudMarketReference;
  const values=referenceValues(row);
  return Object.keys(row).length===11 && Object.keys(row).every(k=>k==='revision'||Object.prototype.hasOwnProperty.call(values,k)) &&
    sameAnimalSyncRecord(values, Object.fromEntries(Object.entries(row).filter(([key])=>key!=='revision'))) &&
    validateMarketBenchmark({...row,farmId:'validation',confirmedSaleKeys:[]});
}
function equal(a:MarketBenchmark|CloudMarketReference,b:MarketBenchmark|CloudMarketReference) {
  return sameAnimalSyncRecord(referenceValues(a),referenceValues(b));
}
export type MarketSyncAction='none'|'ack'|'pull'|'push'|'conflict';
export function planMarketSync(local:SyncableMarket|undefined, remote:CloudMarketReference|undefined):MarketSyncAction {
  if(!local) return remote?'pull':'none';
  const base=local.marketCloudBase;
  if(base!==undefined && (!validCloud(base)||base.id!==local.id)) return 'conflict';
  if(!remote) return base?'conflict':'push';
  if(base && remote.revision<base.revision) return 'conflict';
  if(base && remote.revision===base.revision && !equal(base,remote)) return 'conflict';
  if(equal(local,remote))return 'ack';
  if(!base)return 'conflict'; // Legacy local and cloud disagree: no inferred winner.
  if(equal(local,base) && remote.revision>base.revision)return 'pull';
  if(remote.revision===base.revision && equal(remote,base))return 'push';
  return 'conflict';
}
export function applyMarketCloud(local:SyncableMarket|undefined, remote:CloudMarketReference, farmId:string):SyncableMarket {
  const samePrice=local && local.averageYen===remote.averageYen &&
    (local.overallAverageYen??null)===remote.overallAverageYen && local.taxBasis===remote.taxBasis;
  const changed=!local||!equal(local,remote);
  return {...local,...referenceValues(remote),farmId,
    revision:local?(changed?local.revision+1:local.revision):1,
    confirmedSaleKeys:samePrice?[...local.confirmedSaleKeys]:[],
    marketCloudBase:remote,marketSyncPending:undefined};
}
async function request(context:AnimalSyncContext, method:'GET'|'PUT', body?:unknown):Promise<unknown>{
  assertAnimalSyncContext(context);
  if(!context.token||!context.cloudEnabled)throw new Error('クラウド同期契約を確認してください。');
  return withAnimalSyncRequest(async signal=>{
    const result=await fetch('/api/market-benchmarks/record-sync',{method,signal,cache:'no-store',
      headers:{Authorization:'Bearer '+context.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(!result.ok)throw new Error(result.status===409?'別端末の市場平均と内容が異なります。':'市場平均のクラウド通信に失敗しました。');
    const raw:unknown=await result.json(); assertAnimalSyncContext(context); return raw;
  });
}
async function localRows(context:AnimalSyncContext):Promise<unknown[]>{
  const db=await openFarmProDatabase();assertAnimalSyncContext(context);
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('settings','readonly');const req=tx.objectStore('settings').getAll();
    tx.oncomplete=()=>{try{assertAnimalSyncContext(context);resolve(req.result);}catch(e){reject(e);}};
    tx.onerror=tx.onabort=()=>reject(tx.error||new Error('市場平均を読込できません。'));
  });
}
/** An asynchronous cloud ACK must not overwrite a newer local edit or a restore. */
async function replaceMatching(context:AnimalSyncContext, id:string, expected:SyncableMarket|undefined,next:SyncableMarket):Promise<boolean>{
  const db=await openFarmProDatabase();assertAnimalSyncContext(context);
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('settings','readwrite');const store=tx.objectStore('settings');const req=store.get(id);
    let changed=false;let error:unknown;
    req.onsuccess=()=>{try{
      assertAnimalSyncContext(context);
      if(!sameAnimalSyncRecord(req.result,expected))return;
      if(!validateMarketBenchmark(next)||next.farmId!==context.farmId)throw new Error('市場平均の受信内容が不正です。');
      store.put(next);changed=true;
    }catch(e){error=e;tx.abort();}};
    tx.oncomplete=()=>{try{assertAnimalSyncContext(context);resolve(changed);}catch(e){reject(e);}};
    tx.onerror=tx.onabort=()=>reject(error||tx.error||new Error('市場平均を同期できません。'));
  });
}
export async function syncMarketReferences(context:AnimalSyncContext):Promise<string[]>{
  if(!context.cloudEnabled)return [];
  assertAnimalSyncContext(context);
  const farmId=context.farmId;
  if(!farmId||!context.userId)throw new Error('農場情報を確認できません。');
  const raw=await request(context,'GET') as {farmId?:unknown;references?:unknown};
  if(!raw||raw.farmId!==farmId||!Array.isArray(raw.references))throw new Error('市場平均のクラウドデータが不正です。');
  const remote=new Map<string,CloudMarketReference>();
  for(const row of raw.references){if(!validCloud(row)||remote.has(row.id))throw new Error('市場平均のクラウドデータが不正です。');remote.set(row.id,row);}
  const local=new Map<string,SyncableMarket>();
  const protectedIds=new Set<string>();
  for(const row of await localRows(context)){
    if(!row||typeof row!=='object')continue;
    const id=(row as {id?:unknown}).id;
    if(typeof id!=='string'||!id.startsWith('maternal-market-average:v1:'))continue;
    if(!validateMarketBenchmark(row)||row.farmId!==farmId){protectedIds.add(id);continue;}
    local.set(id,row);
  }
  const issues:string[]=[];
  for(const id of new Set([...local.keys(),...remote.keys()])){
    const before=local.get(id),other=remote.get(id);
    if(protectedIds.has(id)){issues.push(id);continue;}
    const action=planMarketSync(before,other);
    try{
      if(action==='none')continue;
      if(action==='conflict'){issues.push(id);continue;}
      let accepted=other;
      if(action==='push' && before){
        const reference=referenceValues(before);
        // Confirm no local concurrent changes before sending. A concurrent edit after this
        // check remains protected by the local ACK CAS; retry will report any ambiguity.
        const current=(await localRows(context)).find(row=>row&&typeof row==='object'&&(row as {id?:unknown}).id===id);
        if(!sameAnimalSyncRecord(current,before)){issues.push(id);continue;}
        const response=await request(context,'PUT',{farmId,reference,expectedRevision:before.marketCloudBase?.revision??null}) as {farmId?:unknown;reference?:unknown};
        if(!response||response.farmId!==farmId||!validCloud(response.reference)||!equal(before,response.reference)||response.reference.id!==id)throw new Error('市場平均の保存応答が不正です。');
        accepted=response.reference;
      }
      if(!accepted||!await replaceMatching(context,id,before,applyMarketCloud(before,accepted,farmId)))issues.push(id);
    }catch(error){assertAnimalSyncContext(context);issues.push(id);}
  }
  return issues;
}
