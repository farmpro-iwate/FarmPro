import { createHash } from 'node:crypto';
import { readJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';
import { normalizeFeedingRecord, type SyncedFeedingRecord } from './feedingSyncStore';
import { normalizeInventoryRecord, type SyncedFeedInventoryRecord } from './feedInventorySyncStore';
import { commitFeedingPair, recoverFeedingPair, feedingFile, inventoryFile } from './feedingPairJournal';
import { storedRecordRevision, nextRecordRevision } from './recordRevisionGuard';
import { inspectFeedInventoryValuation, outboundValuationBasis, feedCostQuantity, redistributeLinkedAllocation, type FeedCostSourceRecord, type FeedCostingSnapshot } from './feedingPairCost';

type PairInput = {
  operationId: string;
  operation: 'save' | 'delete' | 'allocate' | 'reprice';
  feeding: SyncedFeedingRecord;
  inventory: { id: string };
  feedingRevision: string | null;
  inventoryRevision: string | null;
  costing?: FeedCostingSnapshot;
  allocationAdjustment?: 'preserve-ratio';
  expectedCost?: Pick<FeedCostingSnapshot,'usedQuantity'|'usedCost'|'costUnit'|'averageUnitCost'|'valuationIssue'>;
};
const conflict = () => { throw new Error('RECORD_REVISION_CONFLICT'); };
const invalid = () => { throw new Error('INVALID_FEEDING_PAIR'); };
const validId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 300 && !/[\r\n\[\]]/.test(v);
const validRevision = (v: unknown) => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
function checkRevision(row: {id:string;cloudUpdatedAt?:string;updatedAt?:string;createdAt?:string;deletedAt?:string}|undefined, revision:string|null) {
  if (revision === null ? Boolean(row) : (!row || storedRecordRevision(row) !== revision)) conflict();
}
function costRow(row: SyncedFeedInventoryRecord): FeedCostSourceRecord {
  return { ...row, transactionDate: row.transactionDate ?? '', feedName: row.feedName ?? '',
    transactionType: row.transactionType ?? '', quantity: row.quantity ?? '', unit: row.unit ?? '',
    bagWeightKg: row.bagWeightKg ?? '', totalWeightKg: row.totalWeightKg ?? '',
    unitPrice: row.unitPrice ?? '', totalPrice: row.totalPrice ?? '' };
}

const finiteNonnegative = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const close = (a: number,b: number,tolerance=0.000001) => Math.abs(a-b)<=tolerance;
function sameCostBasis(a: FeedCostingSnapshot,b: FeedCostingSnapshot) {
  return a.valuationIssue===b.valuationIssue && a.costUnit===b.costUnit && close(a.usedQuantity,b.usedQuantity) &&
    close(a.usedCost,b.usedCost) && close(a.averageUnitCost,b.averageUnitCost);
}
function chronologicalInventory(a:SyncedFeedInventoryRecord,b:SyncedFeedInventoryRecord){
  return String(a.transactionDate||'').localeCompare(String(b.transactionDate||'')) ||
    String(a.createdAt||'').localeCompare(String(b.createdAt||'')) || a.id.localeCompare(b.id);
}
function repriceCosting(costing:FeedCostingSnapshot,averageUnitCost:number,now:string):FeedCostingSnapshot {
  return {...costing,averageUnitCost,usedCost:costing.usedQuantity*averageUnitCost,
    allocations:costing.allocations.map(a=>({...a,allocatedCost:a.allocatedQuantity*averageUnitCost})),
    actualIntake:costing.actualIntake?{...costing.actualIntake,averageUnitCost,
      totalCost:costing.actualIntake.totalQuantity*averageUnitCost,
      items:costing.actualIntake.items.map(a=>({...a,actualCost:a.actualQuantity*averageUnitCost}))}:undefined,
    calculatedAt:now};
}
function validateAllocation(c: FeedCostingSnapshot, base: FeedCostingSnapshot) {
  if (!c || !['farm','calfGroup','growingCattleGroup','breedingCattleGroup','individual'].includes(c.targetType) ||
    !['none','equal','calfAgeWeighted','individual','manual'].includes(c.allocationMethod) ||
    ![c.usedQuantity,c.usedCost,c.averageUnitCost].every(finiteNonnegative) || !sameCostBasis(c,base) ||
    !Array.isArray(c.allocations) || c.allocations.length>10000) invalid();
  const keys=new Set<string>();
  for(const a of c.allocations){
    if(!a || !['calf','cattle'].includes(a.animalType)||!validId(a.animalId)||
       ![a.weight,a.allocatedQuantity,a.allocatedCost].every(finiteNonnegative)||
       keys.has(a.animalType+':'+a.animalId)) invalid();
    keys.add(a.animalType+':'+a.animalId);
  }
  if(c.targetType==='farm' || c.allocationMethod==='none') {
    if(c.targetType!=='farm'||c.allocationMethod!=='none'||c.allocations.length) invalid();
  } else if(!c.allocations.length ||
    !close(c.allocations.reduce((sum,a)=>sum+a.allocatedQuantity,0),c.usedQuantity,0.0011) ||
    !close(c.allocations.reduce((sum,a)=>sum+a.allocatedCost,0),c.usedCost,Math.max(0.0011,c.averageUnitCost*0.0011))) invalid();
  // Preserve a separately recorded actual-intake snapshot; an allocation edit
  // must not silently erase or rewrite it.
  if(JSON.stringify(c.actualIntake??null)!==JSON.stringify(base.actualIntake??null)) conflict();
}

export async function getFeedingPairSnapshot() {
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    return {
      feedings: (await readJson<SyncedFeedingRecord[]>(feedingFile, [])).map(row=>normalizeFeedingRecord(row,row)),
      inventory: (await readJson<SyncedFeedInventoryRecord[]>(inventoryFile, [])).map(row=>normalizeInventoryRecord(row,row)),
    };
  });
}

export async function syncFeedingPair(input: PairInput) {
  if (!input || !validId(input.operationId) || !['save','delete','allocate','reprice'].includes(input.operation)
      || !validId(input.feeding?.id) || !validId(input.inventory?.id)
      || !validRevision(input.feedingRevision) || !validRevision(input.inventoryRevision)) invalid();
  const feedingId = input.feeding.id;
  const localId = feedingId.startsWith('feeding:') ? feedingId.slice(8) : feedingId;
  if (!validId(localId)) invalid();
  const marker = '[feeding:' + localId + ']';
  const inventoryId = input.inventory.id;
  const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const feedings = await readJson<SyncedFeedingRecord[]>(feedingFile, []);
    const inventory = await readJson<SyncedFeedInventoryRecord[]>(inventoryFile, []);
    const feedingRows = feedings.filter(row=>row.id===feedingId);
    const inventoryRows = inventory.filter(row=>row.id===inventoryId);
    if (feedingRows.length>1 || inventoryRows.length>1) conflict();
    const oldF = feedingRows[0], oldI = inventoryRows[0];
    // Allow response-loss retries only for exactly the same committed pair.
    if (oldF?.pairOperation === input.operationId || oldI?.pairOperation === input.operationId) {
      if (oldF?.pairOperation === input.operationId && oldI?.pairOperation === input.operationId &&
          oldF.pairDigest === digest && oldI.pairDigest === digest) return { feeding: oldF, inventory: oldI };
      conflict();
    }
    // Admission is authoritative on the server, including old tabs. Exact
    // committed retries and maintenance of existing complete pairs still work.
    const alreadyManaged = Boolean(oldF?.pairOperation && oldF.pairOperation === oldI?.pairOperation && oldI?.pairFeedingId === feedingId);
    if (process.env.FARMPRO_LINKED_FEEDING_CREATION !== 'true' && !alreadyManaged) throw new Error('LINKED_FEEDING_CREATION_DISABLED');
    checkRevision(oldF,input.feedingRevision);
    checkRevision(oldI,input.inventoryRevision);
    const isLink = (row: SyncedFeedInventoryRecord) => row.pairFeedingId !== undefined
      ? row.pairFeedingId === feedingId : row.memo?.startsWith('飼料給与連動 ' + marker + ' ');
    const links = inventory.filter(row=>!row.deletedAt && isLink(row));
    if (links.some(row=>row.id!==inventoryId) || (oldI && !isLink(oldI))) conflict();
    if (!oldI && inventoryId !== 'feed-inventory:feeding-inventory:' + localId) invalid();
    if (oldF?.deletedAt || oldI?.deletedAt) conflict();
    const now = new Date().toISOString();
    const common = { pairOperation: input.operationId, pairDigest: digest };
    let nextF: SyncedFeedingRecord, nextI: SyncedFeedInventoryRecord;
    if (input.operation==='delete') {
      if (!oldF || !oldI) conflict();
      nextF = { ...oldF, id:feedingId, ...common, deletedAt:now, cloudUpdatedAt:nextRecordRevision(oldF) };
      nextI = { ...oldI, id:inventoryId, ...common, pairFeedingId:feedingId, deletedAt:now, cloudUpdatedAt:nextRecordRevision(oldI) };
    } else if (input.operation==='reprice') {
      if(!oldF || !oldI || !oldI.costing || !oldF.pairOperation || oldF.pairOperation!==oldI.pairOperation ||
          oldI.transactionType!=='出庫' || !input.expectedCost) conflict();
      const original=oldI.costing!;
      const prior=inventory.filter(row=>!row.deletedAt && chronologicalInventory(row,oldI)<0)
        .sort(chronologicalInventory).map(costRow);
      const average=inspectFeedInventoryValuation(prior,oldI.feedName||'',original.costUnit,oldI.transactionDate);
      if(original.valuationIssue||average.issue||average.averageUnitCost===null||original.usedQuantity>average.quantityOnHand+0.000001)throw new Error('RECORD_REVISION_CONFLICT');
      const expected=input.expectedCost!;
      const repriced=repriceCosting(original,average.averageUnitCost,now);
      if(![expected.usedQuantity,expected.usedCost,expected.averageUnitCost].every(finiteNonnegative) ||
         !sameCostBasis(repriced,{...repriced,...expected}) || average.averageUnitCost<=0) conflict();
      nextF={...oldF,...common,cloudUpdatedAt:nextRecordRevision(oldF)};
      nextI={...oldI,...common,costing:repriced,unitPrice:String(average.averageUnitCost),totalPrice:String(repriced.usedCost),
        updatedAt:now,cloudUpdatedAt:nextRecordRevision(oldI)};
    } else if (input.operation==='allocate') {
      if(!oldF || !oldI || !oldI.costing || !oldF.pairOperation || oldF.pairOperation!==oldI.pairOperation) conflict();
      validateAllocation(input.costing!,oldI.costing!);
      nextF={...oldF,...common,cloudUpdatedAt:nextRecordRevision(oldF)};
      nextI={...oldI,...common,costing:input.costing,updatedAt:now,cloudUpdatedAt:nextRecordRevision(oldI)};
    } else {
      const f = input.feeding;
      if (typeof f.feedName!=='string' || !f.feedName.trim() || typeof f.amount!=='string' ||
          !Number.isFinite(Number(f.amount)) || Number(f.amount)<=0 ||
          typeof f.unit!=='string' || !['kg','袋','ロール','束','個','その他'].includes(f.unit) ||
          typeof f.feedingDate!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(f.feedingDate) || f.deletedAt) invalid();
      // Preserve user-entered estimate fields; the authoritative *actual*
      // inventory cost is calculated here from the same moving-average rule.
      nextF = normalizeFeedingRecord({...f,id:feedingId, ...common,
        createdAt:oldF?.createdAt || f.createdAt || now,updatedAt:f.updatedAt || now},oldF);
      nextF.cloudUpdatedAt=nextRecordRevision(oldF);
      const stock = inventory.filter(row=>!row.deletedAt && row.id!==inventoryId).map(costRow);
      const latest = stock.filter(row=>row.feedName.trim()===f.feedName!.trim() && row.unit==='袋' && Number(row.bagWeightKg)>0)
        .sort((a,b)=>b.transactionDate.localeCompare(a.transactionDate) || String(b.createdAt||'').localeCompare(String(a.createdAt||'')))[0];
      const bagWeightKg = f.unit==='袋' ? (oldI?.bagWeightKg || latest?.bagWeightKg || '') : '';
      const totalWeightKg = f.unit==='袋' && Number(bagWeightKg)>0 ? String(Number(f.amount)*Number(bagWeightKg)) : '';
      const normalized = feedCostQuantity({quantity:f.amount!,unit:f.unit!,bagWeightKg,totalWeightKg});
      if(normalized.quantity<=0)invalid();
      const basis=outboundValuationBasis(stock,f.feedName!,normalized.costUnit,f.feedingDate!,normalized.quantity);
      if(oldI?.costing?.valuationIssue && !basis.valuationIssue){
        Object.assign(basis,{valuationIssue:oldI.costing.valuationIssue,averageUnitCost:0,usedCost:0});
      }
      const {usedQuantity,usedCost,averageUnitCost}=basis;
      // A local-only purchase or another terminal's stock change must not silently
      // replace the actual cost the operator just recorded.
      if (input.expectedCost && (input.expectedCost.costUnit !== normalized.costUnit || input.expectedCost.valuationIssue!==basis.valuationIssue ||
          !Number.isFinite(input.expectedCost.usedQuantity) || !Number.isFinite(input.expectedCost.usedCost) ||
          !Number.isFinite(input.expectedCost.averageUnitCost) ||
          Math.abs(input.expectedCost.usedQuantity-usedQuantity)>0.000001 ||
          Math.abs(input.expectedCost.usedCost-usedCost)>0.000001 ||
          Math.abs(input.expectedCost.averageUnitCost-averageUnitCost)>0.000001)) conflict();
      let cost:FeedCostingSnapshot={targetType:'farm',allocationMethod:'none',...basis,allocations:[],calculatedAt:now};
      // A description-only edit must never reset individual allocations.
      const previousCost=oldI?.costing;
      if(previousCost && (previousCost.allocations?.length || previousCost.actualIntake)) {
        if(oldI.feedName!==f.feedName || oldI.transactionDate!==f.feedingDate || oldI.unit!==f.unit) conflict();
        if(!sameCostBasis(cost,previousCost) || oldI.quantity!==f.amount){
          if(input.allocationAdjustment!=='preserve-ratio'||previousCost.actualIntake||oldI.quantity===f.amount) conflict();
          try {cost=redistributeLinkedAllocation(previousCost,cost);} catch {conflict();}
        }else Object.assign(cost,previousCost);
      }
      const memo=['飼料給与連動',marker,'対象:'+(f.target||''),...(f.purpose?['目的:'+f.purpose]:[]),...(f.memo?['メモ:'+f.memo]:[])].join(' ');
      nextI=normalizeInventoryRecord({id:inventoryId, ...common,pairFeedingId:feedingId,transactionDate:f.feedingDate,
        feedName:f.feedName,transactionType:'出庫',quantity:f.amount,unit:f.unit,bagWeightKg,totalWeightKg,
        unitPrice:averageUnitCost>0?String(averageUnitCost):'',totalPrice:usedCost>0?String(usedCost):'',
        supplier:'',memo, costing:cost,
        createdAt:oldI?.createdAt || now, updatedAt:now,cloudUpdatedAt:nextRecordRevision(oldI)},oldI);
    }
    await commitFeedingPair({feedings:[...feedings.filter(row=>row.id!==feedingId),nextF],
      inventory:[...inventory.filter(row=>row.id!==inventoryId),nextI]});
    return {feeding:nextF,inventory:nextI};
  });
}
