import { resolveHistorySaleCalf, resolveHistoryCalvingCow } from './legacyHistoryAnimal';
import { resolveCalvingChild } from './calvingAnimalLink';

type Row = Readonly<Record<string, any>>;
type Ledger = 'cattle' | 'calves';
type HistoryStore = 'sales' | 'calvings';
type Snapshot = {
  farmId: string;
  complete: boolean;
  source: 'pc' | 'phone';
  stores: Readonly<Record<Ledger | HistoryStore, readonly Row[]>>;
};
type Relation = 'sale-calf' | 'calving-cow' | 'calving-calf';
type Status = 'corroborated-review-only' | 'unresolved' | 'unpaired' | 'ambiguous-event-key';
const text = (x: unknown) => typeof x === 'string' ? x : Number.isSafeInteger(x) ? String(x) : '';
const day = (x: unknown) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x ? x : '';
const identity = (r: Row | undefined) => r && typeof r.identificationNumber === 'string' &&
  /^\d{10}$/.test(r.identificationNumber) && day(r.birthday ?? r.birthDate) &&
  (!r.birthday || !r.birthDate || r.birthday===r.birthDate) ?
  r.identificationNumber+'|'+day(r.birthday??r.birthDate) : '';
const definitions: {store:HistoryStore; relation:Relation; ledger:Ledger; local:string;
  include:(r:Row)=>boolean; resolve:(r:Row,s:Snapshot['stores'])=>Row|undefined}[] = [
  {store:'sales',relation:'sale-calf',ledger:'calves',local:'calfId',
    include:r=>r.targetType==='子牛' && Boolean(text(r.calfId)||text(r.calvingId)||r.targetAnimalUid!==undefined||r.targetAnimalSyncId!==undefined),
    resolve:(r,s)=>resolveHistorySaleCalf(r,s.calves)},
  {store:'calvings',relation:'calving-cow',ledger:'cattle',local:'cattleId',include:()=>true,
    resolve:(r,s)=>resolveHistoryCalvingCow(r,s.cattle)},
  {store:'calvings',relation:'calving-calf',ledger:'calves',local:'calfId',
    include:r=>r.registeredToCalfLedger===true||Boolean(text(r.calfId))||r.calfAnimalUid!==undefined||r.calfSyncRecordId!==undefined,
    resolve:(r,s)=>r.registeredToCalfLedger===true?resolveCalvingChild(r,s.calves):undefined},
];
/**
 * Compare independent device history evidence. This is not a migration plan:
 * even corroborated records need the raw cloud history and revision review.
 * No inferred links, no writes, no treating sender-local IDs as evidence.
 * Return row indices only, not identifying numbers or monetary information.
 */
export function reviewAnimalUidHistoryPair(pc:Snapshot, phone:Snapshot) {
  if (!pc.farmId || pc.farmId!==phone.farmId || pc.source!=='pc' || phone.source!=='phone' ||
    pc.complete!==true || phone.complete!==true ||
    [pc,phone].some(s=>['cattle','calves','sales','calvings'].some(k=>!Array.isArray(s.stores[k as keyof Snapshot['stores']]))))
    throw new Error('Incomplete or wrong-farm history evidence');
  const findings: {relation:Relation; status:Status; pcIndex?:number; phoneIndex?:number;
    pcTargetIndex?:number; phoneTargetIndex?:number; pcLocalMismatch?:boolean; phoneLocalMismatch?:boolean}[] = [];
  for(const d of definitions){
    const ar=pc.stores[d.store],br=phone.stores[d.store];
    // Sales use their independent record-sync key; a device-local sale id
    // may differ. Legacy sale keys follow the existing salesApi convention.
    const eventKey=(r:Row)=>{
      if(d.store==='sales'&&r.syncRecordId!==undefined)
        return typeof r.syncRecordId==='string'&&/^sale:(?!\d+$)\S+$/.test(r.syncRecordId)?r.syncRecordId:'';
      return typeof r.id==='string'&&r.id.trim()===r.id&&r.id&&!/^\d+$/.test(r.id)
        ? (d.store==='sales'?'sale:'+r.id:r.id):'';
    };
    const ids=new Set([...ar,...br].filter(r=>!r.deletedAt&&d.include(r)).map(eventKey));
    for(const id of ids){
      // Include deleted/otherwise ineligible same-key rows in uniqueness.
      const a=ar.map((r,i)=>({r,i})).filter(x=>eventKey(x.r)===id);
      const b=br.map((r,i)=>({r,i})).filter(x=>eventKey(x.r)===id);
      const base={relation:d.relation,pcIndex:a.length===1?a[0].i:undefined,phoneIndex:b.length===1?b[0].i:undefined};
      const add=(status:Status)=>findings.push({...base,status});
      if(!id||a.length>1||b.length>1||a.some(x=>ar.filter(r=>text(r.id)===text(x.r.id)).length!==1)||b.some(x=>br.filter(r=>text(r.id)===text(x.r.id)).length!==1)){add('ambiguous-event-key');continue;}
      if(!a.length||!b.length){add('unpaired');continue;}
      const l=a[0].r,r=b[0].r;
      const unsafe=(x:Row)=>x.deletedAt||(!d.include(x))||x.cloudSyncPending===true||
        Object.keys(x).some(k=>/Sync(?:Blocked|DeletePending|Pending)$/.test(k)&&x[k]===true);
      if(unsafe(l)||unsafe(r)){add('unresolved');continue;}
      const x=d.resolve(l,pc.stores),y=d.resolve(r,phone.stores);
      const xi=identity(x),yi=identity(y);
      const unique=(s:Snapshot,k:string)=>[...s.stores.cattle,...s.stores.calves].filter(row=>identity(row)===k).length===1;
      if(!x||!y||!xi||xi!==yi||!unique(pc,xi)||!unique(phone,yi)||
        [x,y].some(t=>t.deletedAt||t.cloudSyncPending===true||t.promotedAt||t.promotedCattleId||t.sourceCalfId!==undefined)||
        pc.stores[d.ledger].filter(t=>text(t.id)===text(x.id)).length!==1||
        phone.stores[d.ledger].filter(t=>text(t.id)===text(y.id)).length!==1){add('unresolved');continue;}
      findings.push({...base,status:'corroborated-review-only',
        pcTargetIndex:pc.stores[d.ledger].indexOf(x),phoneTargetIndex:phone.stores[d.ledger].indexOf(y),
        pcLocalMismatch:!!text(l[d.local])&&text(l[d.local])!==text(x.id),
        phoneLocalMismatch:!!text(r[d.local])&&text(r[d.local])!==text(y.id)});
    }
  }
  return {scope:'two-device-history-review-only' as const,canWrite:false as const,
    requiresCloudReview:true as const,findings};
}
