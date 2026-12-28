export type FeedAllocationTargetType =
  | 'farm'
  | 'calfGroup'
  | 'growingCattleGroup'
  | 'breedingCattleGroup'
  | 'individual';

export type FeedAllocationMethod =
  | 'none'
  | 'equal'
  | 'calfAgeWeighted'
  | 'individual'
  | 'manual';

export type FeedAllocationAnimalType = 'calf' | 'cattle';

export type CalfAgeWeightSettings = {
  age0To30: number;
  age31To60: number;
  age61To90: number;
  age91Plus: number;
};

export const defaultCalfAgeWeightSettings: CalfAgeWeightSettings = {
  age0To30: 1,
  age31To60: 2,
  age61To90: 3,
  age91Plus: 4,
};

export type FeedCostAllocationItem = {
  animalType: FeedAllocationAnimalType;
  animalId: string;
  earTag: string;
  animalName: string;
  ageDays?: number;
  weight: number;
  allocatedQuantity: number;
  allocatedCost: number;
};

export type FeedActualIntakeItem = {
  animalType: FeedAllocationAnimalType;
  animalId: string;
  earTag: string;
  animalName: string;
  actualQuantity: number;
  actualCost: number;
};

export type FeedActualIntakeSnapshot = {
  costUnit: string;
  averageUnitCost: number;
  totalQuantity: number;
  totalCost: number;
  items: FeedActualIntakeItem[];
  recordedAt: string;
};

export type FeedCostingSnapshot = {
  targetType: FeedAllocationTargetType;
  allocationMethod: FeedAllocationMethod;
  costUnit: string;
  averageUnitCost: number;
  usedQuantity: number;
  usedCost: number;
  /** Numeric fields are compatibility placeholders when valuationIssue is present. */
  valuationIssue?: FeedValuationIssue;
  allocations: FeedCostAllocationItem[];
  ageWeightSettings?: CalfAgeWeightSettings;
  actualIntake?: FeedActualIntakeSnapshot;
  calculatedAt: string;
};

export type FeedCostSourceRecord = {
  transactionDate: string;
  feedName: string;
  transactionType: string;
  quantity: string;
  unit: string;
  bagWeightKg: string;
  totalWeightKg: string;
  unitPrice: string;
  totalPrice: string;
  taxExcludedPrice?: string;
  createdAt?: string;
  deletedAt?: string;
  costing?: FeedCostingSnapshot;
};

export type FeedAverageCost = {
  costUnit: string;
  quantityOnHand: number;
  inventoryValue: number;
  averageUnitCost: number;
};

function numberValue(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function feedCostQuantity(record: Pick<FeedCostSourceRecord, 'quantity' | 'unit' | 'bagWeightKg' | 'totalWeightKg'>) {
  if (record.unit === '袋') {
    const totalWeight = numberValue(record.totalWeightKg);
    if (totalWeight > 0) {
      return { quantity: totalWeight, costUnit: 'kg' };
    }

    const bags = numberValue(record.quantity);
    const bagWeight = numberValue(record.bagWeightKg);
    return { quantity: bags * bagWeight, costUnit: 'kg' };
  }

  return {
    quantity: numberValue(record.quantity),
    costUnit: record.unit || 'その他',
  };
}

function recordPurchaseValue(record: FeedCostSourceRecord, normalizedQuantity: number) {
  const taxExcludedPrice = numberValue(record.taxExcludedPrice);
  if (taxExcludedPrice > 0) return taxExcludedPrice;

  const totalPrice = numberValue(record.totalPrice);
  if (totalPrice > 0) return totalPrice;

  const unitPrice = numberValue(record.unitPrice);
  return unitPrice > 0 && normalizedQuantity > 0
    ? unitPrice * normalizedQuantity
    : 0;
}

function compareRecords(a: FeedCostSourceRecord, b: FeedCostSourceRecord) {
  const dateCompare = String(a.transactionDate || '').localeCompare(String(b.transactionDate || ''));
  if (dateCompare !== 0) return dateCompare;
  return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
}

function replayMovingAverageCost(
  rows: FeedCostSourceRecord[],
  feedName: string,
  costUnit: string,
  asOfDate?: string,
) {
  let quantityOnHand = 0;
  let inventoryValue = 0;
  let ledgerQuantity = 0;
  let issue: FeedValuationIssue | null = null;

  const targetName = feedName.trim();
  const targetRows = rows
    .filter((row) => row.feedName.trim() === targetName)
    .filter((row) => !asOfDate || !row.transactionDate || row.transactionDate <= asOfDate)
    .sort(compareRecords);

  for (const row of targetRows) {
    const normalized = feedCostQuantity(row);
    if (normalized.costUnit !== costUnit || normalized.quantity === 0 ||
        (normalized.quantity < 0 && row.transactionType !== '調整')) continue;

    if (row.transactionType === '入庫' || row.transactionType === '調整' || row.transactionType === '出庫') {
      ledgerQuantity += row.transactionType === '出庫' ? -normalized.quantity : normalized.quantity;
      if (ledgerQuantity < -0.000001) issue = 'stock-shortage';
    }

    if (row.transactionType === '入庫') {
      // Quantity is a fact even when the purchase price is unknown. A blank
      // price is not a free purchase, and must not dilute the moving average.
      if(!issue && ![row.taxExcludedPrice,row.totalPrice,row.unitPrice].some(v=>
        typeof v==='string' && v.trim()!=='' && Number.isFinite(Number(v)) && Number(v)>=0))issue='cost-balance';
      const purchaseValue = recordPurchaseValue(row, normalized.quantity);
      quantityOnHand += normalized.quantity;
      inventoryValue += purchaseValue;
      continue;
    }

    if (row.transactionType === '出庫') {
      if (!issue && row.costing?.valuationIssue) issue = row.costing.valuationIssue;
      const averageUnitCost = quantityOnHand > 0 ? inventoryValue / quantityOnHand : 0;
      const usedQuantity = Math.min(normalized.quantity, Math.max(quantityOnHand, 0));
      const usedCost = row.costing?.usedCost && row.costing.usedCost > 0
        ? row.costing.usedCost
        : usedQuantity * averageUnitCost;

      // Do not treat a historical saved cost as a justification to invent
      // residual value, or silently absorb an unexplained valuation deficit.
      const remainingValue = inventoryValue - usedCost;
      quantityOnHand = Math.max(0, quantityOnHand - usedQuantity);
      if (!issue && (remainingValue < -0.5 ||
          (quantityOnHand <= 0.000001 && Math.abs(remainingValue) > 0.5))) {
        issue = 'cost-balance';
      }
      inventoryValue = Math.max(0, remainingValue);
      continue;
    }

    if (row.transactionType === '調整') {
      const averageUnitCost = quantityOnHand > 0 ? inventoryValue / quantityOnHand : 0;
      // Signed stock adjustments change valuation at the current average.
      // As with an outbound record, never create a negative valued balance.
      const adjustment = Math.max(normalized.quantity, -Math.max(quantityOnHand, 0));
      quantityOnHand = Math.max(0, quantityOnHand + adjustment);
      inventoryValue = quantityOnHand === 0 ? 0 : Math.max(0, inventoryValue + adjustment * averageUnitCost);
    }
  }

  const averageUnitCost = quantityOnHand > 0 ? inventoryValue / quantityOnHand : 0;

  return { cost: { costUnit, quantityOnHand, inventoryValue, averageUnitCost }, ledgerQuantity, issue };
}

/** Retains the legacy result for existing recorded cost workflows. */
export function calculateMovingAverageCost(
  rows: FeedCostSourceRecord[], feedName: string, costUnit: string, asOfDate?: string,
): FeedAverageCost {
  return replayMovingAverageCost(rows, feedName, costUnit, asOfDate).cost;
}

export type FeedValuationIssue = 'stock-shortage' | 'cost-balance' | 'sync-unconfirmed';

/**
 * Read-only valuation status: the signed ledger is never clamped.
 * Once a historical shortfall or unexplained value imbalance is found,
 * later purchases alone cannot certify the missing historical valuation.
 */
export function inspectFeedInventoryValuation(
  rows: FeedCostSourceRecord[], feedName: string, costUnit: string, asOfDate?: string,
) {
  const { cost, ledgerQuantity, issue } = replayMovingAverageCost(
    rows.filter(row => !row.deletedAt), feedName, costUnit, asOfDate,
  );
  return {
    costUnit,
    quantityOnHand: Math.abs(ledgerQuantity) <= 0.000001 ? 0 : ledgerQuantity,
    inventoryValue: issue ? null : cost.inventoryValue,
    averageUnitCost: issue ? null : cost.averageUnitCost,
    issue,
  };
}

/** The conservative scope of automatic-cost suspension is one feed name. */
export function feedInventoryUncertainNames(rows: FeedCostSourceRecord[]): Set<string> {
  const groups = new Map<string, { name: string; unit: string; rows: FeedCostSourceRecord[] }>();
  for (const row of rows) {
    if (row.deletedAt || typeof row.feedName !== 'string') continue;
    const name = row.feedName.trim();
    const unit = feedCostQuantity(row).costUnit;
    const key = JSON.stringify([name, unit]);
    let group = groups.get(key);
    if (!group) { group = { name, unit, rows: [] }; groups.set(key, group); }
    group.rows.push(row);
  }
  return new Set([...groups.values()].filter(group =>
    inspectFeedInventoryValuation(group.rows, group.name, group.unit).issue !== null,
  ).map(group => group.name));
}

export function calfAgeWeight(ageDays: number, settings: CalfAgeWeightSettings = defaultCalfAgeWeightSettings) {
  if (ageDays <= 30) return settings.age0To30;
  if (ageDays <= 60) return settings.age31To60;
  if (ageDays <= 90) return settings.age61To90;
  return settings.age91Plus;
}

export function allocateByWeight<T extends { weight: number }>(
  items: T[],
  totalQuantity: number,
  totalCost: number,
) {
  const totalWeight = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  if (totalWeight <= 0) {
    return items.map((item) => ({ ...item, allocatedQuantity: 0, allocatedCost: 0 }));
  }

  const roundQuantity = (value: number) => Math.round(value * 1000) / 1000;
  let quantityAssigned = 0;
  let costAssigned = 0;

  return items.map((item, index) => {
    const isLast = index === items.length - 1;
    const ratio = Math.max(0, item.weight) / totalWeight;
    const allocatedQuantity = isLast
      ? roundQuantity(totalQuantity - quantityAssigned)
      : roundQuantity(totalQuantity * ratio);
    const allocatedCost = isLast
      ? totalCost - costAssigned
      : totalCost * ratio;

    quantityAssigned += allocatedQuantity;
    costAssigned += allocatedCost;

    return {
      ...item,
      allocatedQuantity,
      allocatedCost,
    };
  });
}

/** Explicitly approved proportional change of an existing allocation.
 * Observed actual intake is never rewritten. */
export function redistributeLinkedAllocation(previous:FeedCostingSnapshot,next:FeedCostingSnapshot):FeedCostingSnapshot{
  const total=previous.allocations.reduce((n,a)=>n+a.allocatedQuantity,0);
  if(previous.actualIntake||!Number.isFinite(total)||total<=0||next.usedQuantity<=0||
      !previous.allocations.every(a=>Number.isFinite(a.allocatedQuantity)&&a.allocatedQuantity>=0))
    throw new Error('LINKED_ALLOCATION_ADJUSTMENT_INVALID');
  let assigned=0,cost=0;
  const allocations=previous.allocations.map((a,index)=>{
    const last=index===previous.allocations.length-1;
    const ratio=a.allocatedQuantity/total;
    const allocatedQuantity=last?Math.round((next.usedQuantity-assigned)*1000)/1000:Math.round(next.usedQuantity*ratio*1000)/1000;
    const allocatedCost=last?next.usedCost-cost:next.usedCost*ratio;
    if(allocatedQuantity<0||allocatedCost<-0.000001)throw new Error('LINKED_ALLOCATION_ADJUSTMENT_INVALID');
    assigned+=allocatedQuantity;cost+=allocatedCost;
    return {...a,allocatedQuantity,allocatedCost:Math.max(0,allocatedCost)};
  });
  return {...previous,...next,targetType:previous.targetType,allocationMethod:previous.allocationMethod,allocations};
}


/** All actual outbound quantity is retained; an uncertain monetary basis is never confirmed as zero. */
export function outboundValuationBasis(rows: FeedCostSourceRecord[], feedName: string, costUnit: string, date: string, quantity: number) {
  const status=inspectFeedInventoryValuation(rows,feedName,costUnit,date);
  const valuationIssue=status.issue ?? (quantity > status.quantityOnHand + 0.000001 ? 'stock-shortage' as const : undefined);
  const averageUnitCost=valuationIssue ? 0 : status.averageUnitCost ?? 0;
  return {costUnit,usedQuantity:quantity,averageUnitCost,usedCost:quantity*averageUnitCost,
    ...(valuationIssue ? {valuationIssue} : {})};
}

type RecoveryRow = FeedCostSourceRecord & {id:string; syncRecordId?:string};
export type RecoveryChange = {id:string;costing:FeedCostingSnapshot};
/** Preview only. A restock after the missing movement cannot certify its historical price.
 * Only explicitly uncertain snapshots are changed; historical confirmed values stay fixed. */
export function planFeedValuationRecovery(rows:RecoveryRow[],name:string,unit:string):RecoveryChange[] {
  const sorted=rows.filter(r=>!r.deletedAt && r.feedName.trim()===name.trim() && feedCostQuantity(r).costUnit===unit)
    .sort((a,b)=>compareRecords(a,b)||String(a.syncRecordId||a.id).localeCompare(String(b.syncRecordId||b.id)));
  const seen=new Set<string>(), working:RecoveryRow[]=[], changes:RecoveryChange[]=[];
  for(const row of sorted){
    if(seen.has(row.id)||!row.transactionDate)throw new Error('VALUATION_REVIEW_REQUIRED');
    seen.add(row.id);
    const old=row.costing;
    const quantity=feedCostQuantity(row).quantity;
    // A blank receipt price is not evidence of a free purchase.
    if(row.transactionType==='入庫'&&quantity>0&&![row.taxExcludedPrice,row.totalPrice,row.unitPrice]
      .some(v=>typeof v==='string'&&v.trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0))
      throw new Error('VALUATION_REVIEW_REQUIRED');
    if(row.transactionType==='調整'&&quantity>0){
      const before=inspectFeedInventoryValuation(working,name,unit,row.transactionDate);
      if(before.issue||before.averageUnitCost===null||before.averageUnitCost<=0)throw new Error('VALUATION_REVIEW_REQUIRED');
    }
    if(row.transactionType==='出庫' && old?.valuationIssue){
      const q=feedCostQuantity(row).quantity;
      const basis=outboundValuationBasis(working,name,unit,row.transactionDate,q);
      if(basis.valuationIssue||!Number.isFinite(q)||q<=0||basis.averageUnitCost<=0||
        old.costUnit!==unit||Math.abs(old.usedQuantity-q)>0.001||
        !Array.isArray(old.allocations)||old.actualIntake||
        old.allocations.some(a=>!Number.isFinite(a.allocatedQuantity)||a.allocatedQuantity<0)||
        (old.targetType==='farm' ? old.allocations.length!==0 :
          !old.allocations.length||Math.abs(old.allocations.reduce((sum,a)=>sum+a.allocatedQuantity,0)-q)>0.001))
        throw new Error('VALUATION_REVIEW_REQUIRED');
      const {valuationIssue:_issue,...confirmed}=old;
      const costing={...confirmed,...basis,
        allocations:old.allocations.map(a=>({...a,allocatedCost:a.allocatedQuantity*basis.averageUnitCost}))};
      changes.push({id:row.id,costing});
      working.push({...row,costing,unitPrice:String(basis.averageUnitCost),totalPrice:String(basis.usedCost)});
    }else working.push(row);
  }
  if(inspectFeedInventoryValuation(working,name,unit).issue)throw new Error('VALUATION_REVIEW_REQUIRED');
  return changes;
}

/** Automatic recovery is narrower than a reviewed recovery. Never change a
 * previously confirmed amount, unlock a different unit, or infer a zero price. */
export function planAutomaticFeedValuationRecovery(rows:RecoveryRow[],name:string,unit:string):RecoveryChange[] {
  const ordered=rows.filter(r=>!r.deletedAt&&r.feedName.trim()===name.trim())
    .sort((a,b)=>compareRecords(a,b)||String(a.syncRecordId||a.id).localeCompare(String(b.syncRecordId||b.id)));
  const changes=planFeedValuationRecovery(ordered,name,unit);
  if(!changes.length)return changes;
  const working:RecoveryRow[]=[];
  const chronology=new Set<string>();
  const reject=()=>{throw new Error('VALUATION_REVIEW_REQUIRED');};
  for(const row of ordered){
    const q=feedCostQuantity(row);
    const orderKey=JSON.stringify([q.costUnit,row.transactionDate,row.createdAt??'']);
    if(chronology.has(orderKey))reject();
    chronology.add(orderKey);
    if(!row.transactionDate||!Number.isFinite(q.quantity)||q.quantity===0||
       !['入庫','出庫','調整'].includes(row.transactionType)||
       (row.transactionType!=='調整'&&q.quantity<0))reject();
    if(row.transactionType==='入庫'&&recordPurchaseValue(row,q.quantity)<=0)reject();
    if(row.transactionType==='出庫'){
      const cost=changes.find(c=>c.id===row.id)?.costing??row.costing;
      const basis=outboundValuationBasis(working,name,q.costUnit,row.transactionDate,q.quantity);
      if(!cost||cost.valuationIssue||(cost.targetType==='calfGroup'&&cost.allocationMethod==='manual')||basis.valuationIssue||basis.averageUnitCost<=0||
        cost.costUnit!==q.costUnit||!Number.isFinite(cost.usedQuantity)||
        !Number.isFinite(cost.averageUnitCost)||!Number.isFinite(cost.usedCost)||
        Math.abs(cost.usedQuantity-q.quantity)>0.000001||
        Math.abs(cost.averageUnitCost-basis.averageUnitCost)>0.000001||
        Math.abs(cost.usedCost-basis.usedCost)>0.000001)reject();
      working.push({...row,costing:cost});
    }else working.push(row);
  }
  for(const other of new Set(ordered.map(r=>feedCostQuantity(r).costUnit))){
    if(inspectFeedInventoryValuation(working,name,other).issue)reject();
  }
  return changes;
}
