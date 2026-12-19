import { assertAnimalSyncContext, sameAnimalSyncRecord, withAnimalSyncRequest, type AnimalSyncContext } from './animalRecordSyncSafety';
import { referenceValues, type SyncableMarket } from './marketBenchmarkSync';
import { buildMarketGroups, marketGroupId, normalizeMarketName, type MarketBenchmark } from '../utils/marketComparison';
import { analysisDate, type AnalysisOffspring, type AnalysisRecord } from '../utils/maternalAnalysis';
import { planPortableMarketConfirmations, resolvePortableMarketConfirmation, type PortableMarketConfirmation } from '../utils/marketConfirmationIdentity';

export type MarketConfirmationSet = { id: string; referenceRevision: number; revision: number; proofs: PortableMarketConfirmation[] };
export type MarketConfirmationSubmission = Omit<MarketConfirmationSet,'revision'> & { expectedRevision: number | null };
const revision = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const bounded = (v: unknown, max: number): v is string => typeof v === 'string' && !!v && v.trim() === v && v.length <= max;
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && analysisDate(v) === v;
const yen = (v: unknown) => v===null || typeof v==='number' && Number.isSafeInteger(v) && v>0;
const keys = (v: object, k: string[]) => Object.keys(v).length===k.length && k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
function validProof(raw:unknown,id:string):raw is PortableMarketConfirmation {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!keys(raw,['version','saleSyncId','targetNumber','birthday','date','market','sex','price','taxBasis','averageYen','overallAverageYen']))return false;
  const p=raw as PortableMarketConfirmation;
  return p.version===1 && bounded(p.saleSyncId,300) && bounded(p.targetNumber,128) &&
    date(p.birthday) && date(p.date) && p.birthday<=p.date && bounded(p.market,200) &&
    normalizeMarketName(p.market)===p.market && ['雄','去勢','雌'].includes(p.sex) && marketGroupId(p)===id &&
    Number.isSafeInteger(p.price) && p.price>=0 && ['税込','税抜'].includes(p.taxBasis) &&
    yen(p.averageYen) && yen(p.overallAverageYen) && (p.averageYen!==null||p.overallAverageYen!==null);
}
function validSet(raw:unknown):raw is MarketConfirmationSet{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!keys(raw,['id','referenceRevision','revision','proofs']))return false;
  const r=raw as MarketConfirmationSet;
  return bounded(r.id,500) && r.id.startsWith('maternal-market-average:v1:') && revision(r.referenceRevision) &&
    revision(r.revision) && Array.isArray(r.proofs) && r.proofs.length<=1000 && r.proofs.every(p=>validProof(p,r.id)) &&
    new Set(r.proofs.map(p=>p.saleSyncId)).size===r.proofs.length;
}
async function request(context:AnimalSyncContext,method:'GET'|'PUT',body?:unknown):Promise<unknown>{
  assertAnimalSyncContext(context);
  if(!context.farmId||!context.userId||!context.cloudEnabled||!context.token)throw new Error('価格比較の共有契約を確認してください。');
  return withAnimalSyncRequest(async signal=>{
    const res=await fetch('/api/market-benchmarks/record-sync/confirmations-v2',{method,signal,cache:'no-store',
      headers:{Authorization:'Bearer '+context.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(!res.ok)throw new Error(res.status===409?'別端末で価格比較の確認が変更されました。再確認してください。':'価格比較の共有状態を確認できません。');
    const raw:unknown=await res.json();assertAnimalSyncContext(context);return raw;
  });
}
export async function getMarketConfirmationSets(context:AnimalSyncContext):Promise<MarketConfirmationSet[]>{
  const raw=await request(context,'GET') as {farmId?:unknown;sets?:unknown};
  if(!raw||raw.farmId!==context.farmId||!Array.isArray(raw.sets)||!raw.sets.every(validSet)||
      new Set(raw.sets.map(s=>s.id)).size!==raw.sets.length)throw new Error('価格比較の共有データが不正です。');
  return raw.sets;
}
export async function putMarketConfirmationSet(context:AnimalSyncContext,confirmation:MarketConfirmationSubmission):Promise<MarketConfirmationSet>{
  const raw=await request(context,'PUT',{farmId:context.farmId,confirmation}) as {farmId?:unknown;set?:unknown};
  if(!raw||raw.farmId!==context.farmId||!validSet(raw.set)||raw.set.id!==confirmation.id||
     raw.set.referenceRevision!==confirmation.referenceRevision||
     !sameAnimalSyncRecord([...raw.set.proofs].sort(proofOrder),[...confirmation.proofs].sort(proofOrder)))
    throw new Error('価格比較の共有応答が不正です。');
  return raw.set;
}
const proofOrder=(a:PortableMarketConfirmation,b:PortableMarketConfirmation)=>a.saleSyncId<b.saleSyncId?-1:a.saleSyncId>b.saleSyncId?1:0;
export function syncedMarketRevision(ref:MarketBenchmark):number|null{
  const r=ref as SyncableMarket, base=r.marketCloudBase;
  return base && !r.marketSyncPending && revision(base.revision) &&
    sameAnimalSyncRecord(referenceValues(r),referenceValues(base)) ? base.revision : null;
}
/** Shared sets are authoritative only on a matching synced reference. No IndexedDB write,
 * no copying a foreign fingerprint. An old set is never reused after the reference revision changes. */
export function overlayMarketConfirmations(references:MarketBenchmark[],sets:MarketConfirmationSet[]|undefined,
  children:readonly AnalysisOffspring[],sales:readonly AnalysisRecord[]){
  let matched=0,held=0;
  const refs=references.map(ref=>{
    if(!sets)return ref;
    const set=sets.find(s=>s.id===ref.id);
    if(!set)return ref;
    const rev=syncedMarketRevision(ref);
    if(rev===null)return ref; // Local numeric sync is unresolved, not a shared comparison.
    if(set.referenceRevision!==rev){held+=set.proofs.length;return {...ref,confirmedSaleKeys:[]};}
    const fingerprints=set.proofs.map(p=>resolvePortableMarketConfirmation(p,children,[ref],sales)).filter((v):v is string=>v!==null);
    matched+=fingerprints.length;held+=set.proofs.length-fingerprints.length;
    return {...ref,confirmedSaleKeys:fingerprints.sort()};
  });
  return {references:refs,matched,held};
}
/** A complete explicit selection only. Refuse a partial group, ambiguous key or
 * implicit revocation of a shared confirmation whose sale is missing on this device. */
export function planMarketConfirmationSubmission(ref:MarketBenchmark,previous:MarketBenchmark|undefined,
  oldSet:MarketConfirmationSet|undefined,children:readonly AnalysisOffspring[],sales:readonly AnalysisRecord[],
  visibleKeys:readonly string[]):MarketConfirmationSubmission|null {
  const rev=syncedMarketRevision(ref);
  if(rev===null)return null;
  const group=buildMarketGroups(children).find(g=>g.id===ref.id);
  if(!group)return null;
  const current=group.sales.map(s=>s.fingerprint).sort();
  if(!sameAnimalSyncRecord(current,[...visibleKeys].sort()))return null;
  // If the previous shared set is current, every existing confirmation must be
  // visible before the user can replace the complete selection.
  if(oldSet && previous && oldSet.referenceRevision===syncedMarketRevision(previous) &&
      oldSet.proofs.some(p=>!resolvePortableMarketConfirmation(p,children,[previous],sales)))return null;
  if(oldSet && !previous)return null;
  const proofs=planPortableMarketConfirmations(children,[ref],sales).sort(proofOrder);
  if(proofs.length!==ref.confirmedSaleKeys.length || proofs.length>1000 || proofs.some(p=>!validProof(p,ref.id)))return null;
  return {id:ref.id,referenceRevision:rev,expectedRevision:oldSet?.revision??null,proofs};
}
export function legacyMarketConfirmationCandidates(references:MarketBenchmark[],sets:MarketConfirmationSet[]|undefined,
  children:readonly AnalysisOffspring[],sales:readonly AnalysisRecord[]){
  if(!sets)return [];
  const groups=buildMarketGroups(children);
  return references.flatMap(ref=>{
    if(!ref.confirmedSaleKeys.length||sets.some(s=>s.id===ref.id))return [];
    const group=groups.find(g=>g.id===ref.id);
    const plan=planMarketConfirmationSubmission(ref,ref,undefined,children,sales,group?.sales.map(s=>s.fingerprint)||[]);
    return plan?[plan]:[];
  });
}
