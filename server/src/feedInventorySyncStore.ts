import { validStocktakeIndividualAllocation } from './stocktakeIndividualValidation';
import { guardRecordMutation, storedRecordRevision, nextRecordRevision, type RecordRevisionConditions } from './recordRevisionGuard';
import { readJson, writeJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';

export type SyncedFeedInventoryRecord = {
  id: string;
  transactionDate?: string;
  feedName?: string;
  transactionType?: string;
  quantity?: string;
  unit?: string;
  unitPrice?: string;
  totalPrice?: string;
  supplier?: string;
  memo?: string;
  createdAt?: string;
  updatedAt?: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
  bagWeightKg?: string;
  totalWeightKg?: string;
  taxExcludedPrice?: string;
  costing?: FeedCostingSnapshot;
  pairFeedingId?: string;
  pairOperation?: string;
  pairDigest?: string;
};

import { inventoryFile as fileName, recoverFeedingPair } from './feedingPairJournal';
import type { FeedCostingSnapshot } from './feedingPairCost';
const validRevision = (...values: (string | undefined)[]) =>
  values.find(value => Boolean(value) && Number.isFinite(Date.parse(value!))) ?? '1970-01-01T00:00:00.000Z';

export function normalizeInventoryRecord(
  input: SyncedFeedInventoryRecord,
  existing?: SyncedFeedInventoryRecord,
): SyncedFeedInventoryRecord {
  return {
    ...existing,
    ...input,
    id: String(input.id || existing?.id || ''),
    transactionDate: input.transactionDate ?? existing?.transactionDate ?? '',
    feedName: input.feedName ?? existing?.feedName ?? '',
    transactionType: input.transactionType ?? existing?.transactionType ?? '入庫',
    quantity: input.quantity ?? existing?.quantity ?? '',
    unit: input.unit ?? existing?.unit ?? 'kg',
    unitPrice: input.unitPrice ?? existing?.unitPrice ?? '',
    totalPrice: input.totalPrice ?? existing?.totalPrice ?? '',
    supplier: input.supplier ?? existing?.supplier ?? '',
    memo: input.memo ?? existing?.memo ?? '',
    createdAt: input.createdAt ?? existing?.createdAt ?? '',
    updatedAt: input.updatedAt ?? existing?.updatedAt ?? '',
    deletedAt: input.deletedAt ?? existing?.deletedAt,
    cloudUpdatedAt: validRevision(input.cloudUpdatedAt, existing?.cloudUpdatedAt, input.deletedAt, existing?.deletedAt,
      input.updatedAt, existing?.updatedAt, input.createdAt, existing?.createdAt),
  };
}

export async function listSyncedFeedInventory() {
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    return records
      .map((record) => normalizeInventoryRecord(record, record))
      .sort((a, b) =>
        String(b.cloudUpdatedAt ?? '').localeCompare(String(a.cloudUpdatedAt ?? '')),
      );
  });
}

export async function syncFeedInventory(
  id: string,
  input: SyncedFeedInventoryRecord,
  conditions: RecordRevisionConditions = {},
) {
  if (!id.trim()) throw new Error('INVALID_FEED_INVENTORY_ID');

  // A PUT and a DELETE must not both read the same old array and lose one
  // another's changes. Serialize the read-modify-write within the farm.
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    const index = records.findIndex((record) => String(record.id) === id);
    const existing = index >= 0 ? records[index] : undefined;
    if (existing?.pairOperation || input.pairOperation || input.pairDigest || input.pairFeedingId) throw new Error('RECORD_REVISION_CONFLICT');
    const now = nextRecordRevision(existing);
    const synced = normalizeInventoryRecord({ ...input, id,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? existing?.updatedAt ?? now,
      cloudUpdatedAt: now,
    }, existing);

    const unchanged = guardRecordMutation(existing, { ...synced, deletedAt: input.deletedAt }, conditions);
    if (unchanged) return { ...unchanged, cloudUpdatedAt: storedRecordRevision(unchanged) };
    if (index >= 0) records[index] = synced;
    else records.push(synced);

    await writeJson(fileName, records);
    return synced;
  });
}

// Only these failures certify that the current operation has not written any rows.
export class StocktakeLedgerError extends Error {
  constructor(public readonly reason: 'STOCKTAKE_LEDGER_CHANGED' | 'STOCKTAKE_QUANTITY_MISMATCH' | 'STOCKTAKE_UNDATED_RECORD') {
    super('RECORD_REVISION_CONFLICT');
  }
}

// Stocktake writes the entire group allocation under the same farm lock as
// ordinary inventory edits. A stale ledger cannot be used for a second count.
export async function commitInventoryStocktake(input: {
  operationId: string; feedName: string; monthEnd: string; unit: string;
  actual: number; expected: Array<{id:string; revision:string}>;
  rows: SyncedFeedInventoryRecord[];
}) {
  const {operationId, feedName, monthEnd, unit, actual, expected, rows} = input;
  if (!/^[a-f0-9]{32}$/.test(operationId) || !feedName || !/^\d{4}-\d{2}-\d{2}$/.test(monthEnd) ||
      !unit || !Number.isFinite(actual) || actual < 0 || !Array.isArray(expected) || !Array.isArray(rows) ||
      rows.length < 1 || rows.length > 4) throw new Error('INVALID_STOCKTAKE');
  const targets = new Set<string>();
  let quantity = 0;
  for (const row of rows) {
    const target = row.costing?.targetType;
    const amount = Number(row.quantity);
    if (!target || !['calfGroup','growingCattleGroup','breedingCattleGroup','individual'].includes(target) || targets.has(target) ||
        row.id !== `feed-inventory:stocktake-${operationId}-${target}` ||
        row.feedName !== feedName || row.transactionDate !== monthEnd || row.unit !== unit ||
        row.transactionType !== '出庫' || row.bagWeightKg || row.totalWeightKg || row.deletedAt ||
        row.pairOperation || row.pairDigest || row.pairFeedingId ||
        !Number.isFinite(amount) || amount <= 0 || row.costing?.costUnit !== unit ||
        !Number.isFinite(row.costing?.usedQuantity) || Math.abs((row.costing?.usedQuantity ?? NaN) - amount) > 0.001) throw new Error('INVALID_STOCKTAKE');
    targets.add(target); quantity += amount;
  }
  if (!validStocktakeIndividualAllocation(rows)) throw new Error('INVALID_STOCKTAKE');
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    const existing = rows.map(row => records.find(r => r.id === row.id));
    if (existing.some(Boolean)) {
      if (existing.every((row,i) => row && !row.deletedAt &&
        guardRecordMutation(row, normalizeInventoryRecord({...rows[i], cloudUpdatedAt:row.cloudUpdatedAt},row), {ifNoneMatch:'*'})))
        return existing as SyncedFeedInventoryRecord[];
      throw new Error('RECORD_REVISION_CONFLICT');
    }
    // Match the canonical record-sync response and its client-side defaults.
    // Raw legacy rows can omit unit or transactionType; using the raw shape
    // here caused a different quantity from the ledger shown to the user.
    const feedRecords = records.filter(r => !r.deletedAt && r.feedName?.trim() === feedName);
    if (feedRecords.some(r => !/^\d{4}-\d{2}-\d{2}$/.test(r.transactionDate || '')))
      throw new StocktakeLedgerError('STOCKTAKE_UNDATED_RECORD');
    const relevant = feedRecords.filter(r => r.transactionDate! <= monthEnd)
      .map(r => normalizeInventoryRecord(r, r));
    const key = (r:{id:string;revision:string}) => JSON.stringify([r.id,r.revision]);
    if (JSON.stringify(relevant.map(r=>key({id:r.id,revision:storedRecordRevision(r)})).sort()) !== JSON.stringify(expected.map(key).sort()))
      throw new StocktakeLedgerError('STOCKTAKE_LEDGER_CHANGED');
    const { feedCostQuantity } = await import('./feedingPairCost');
    let ledger = 0;
    for (const r of relevant) {
      const normalized = feedCostQuantity({quantity:r.quantity || '', unit:r.unit || 'kg', bagWeightKg:r.bagWeightKg || '', totalWeightKg:r.totalWeightKg || ''});
      const type = r.transactionType || '入庫';
      if (normalized.costUnit === unit) ledger += normalized.quantity * (type === '出庫' ? -1 : type === '入庫' || type === '調整' ? 1 : 0);
    }
    if (Math.abs(ledger - actual - quantity) > 0.001) throw new StocktakeLedgerError('STOCKTAKE_QUANTITY_MISMATCH');
    const saved = rows.map(row => normalizeInventoryRecord({...row, cloudUpdatedAt: nextRecordRevision()}));
    await writeJson(fileName, [...records, ...saved]);
    return saved;
  });
}

/** All-or-none, explicitly reviewed recovery. The entire feed ledger revision
 * set must match; paired records receive a new pair revision in the redo journal. */
export async function commitFeedValuationRecovery(input:{
  feedName:string; unit:string; expected:Array<{id:string;revision:string}>;
  changes:Array<{id:string;usedCost:number;averageUnitCost:number}>;
}) {
  if(!input || typeof input.feedName!=='string'||!input.feedName.trim()||typeof input.unit!=='string'||
    !Array.isArray(input.expected)||!Array.isArray(input.changes)||!input.changes.length)throw new Error('INVALID_VALUATION_RECOVERY');
  return withFarmRequest(currentFarmId() || 'farm-demo',async()=>{
    await recoverFeedingPair();
    const records=await readJson<SyncedFeedInventoryRecord[]>(fileName,[]);
    const relevant=records.filter(r=>!r.deletedAt&&r.feedName?.trim()===input.feedName.trim());
    const revisionKey=(r:{id:string;revision:string})=>JSON.stringify([r.id,r.revision]);
    if(JSON.stringify(relevant.map(r=>revisionKey({id:r.id,revision:storedRecordRevision(r)})).sort())!==
       JSON.stringify(input.expected.map(revisionKey).sort()))throw new Error('RECORD_REVISION_CONFLICT');
    const {planFeedValuationRecovery}=await import('./feedingPairCost');
    const plan=planFeedValuationRecovery(relevant.map(r=>({...r,feedName:r.feedName??'',transactionDate:r.transactionDate??'',
      transactionType:r.transactionType??'',quantity:r.quantity??'',unit:r.unit??'',bagWeightKg:r.bagWeightKg??'',
      totalWeightKg:r.totalWeightKg??'',unitPrice:r.unitPrice??'',totalPrice:r.totalPrice??''})),input.feedName,input.unit);
    const summarize=(changes:typeof plan)=>changes.map(({id,costing})=>({id,usedCost:costing.usedCost,averageUnitCost:costing.averageUnitCost}));
    if(JSON.stringify(summarize(plan))!==JSON.stringify(input.changes))throw new Error('RECORD_REVISION_CONFLICT');
    const {commitFeedingPair,feedingFile}=await import('./feedingPairJournal');
    const {randomUUID,createHash}=await import('node:crypto');
    const feedings=await readJson<import('./feedingSyncStore').SyncedFeedingRecord[]>(feedingFile,[]);
    const now=new Date().toISOString(), changed:SyncedFeedInventoryRecord[]=[];
    for(const {id,costing} of plan){
      const idx=records.findIndex(r=>r.id===id), old=records[idx];
      if(!old)throw new Error('RECORD_REVISION_CONFLICT');
      let saved={...old,costing:{...costing,calculatedAt:now},unitPrice:String(costing.averageUnitCost),
        totalPrice:String(costing.usedCost),updatedAt:now,cloudUpdatedAt:nextRecordRevision(old)};
      if(old.pairOperation||old.pairFeedingId||old.pairDigest){
        const matches=feedings.filter(f=>f.id===old.pairFeedingId&&!f.deletedAt&&f.pairOperation===old.pairOperation&&
          f.amount===old.quantity&&f.unit===old.unit&&f.feedName===old.feedName&&f.feedingDate===old.transactionDate);
        if(matches.length!==1||!old.pairOperation||!old.pairFeedingId||records.filter(r=>!r.deletedAt&&r.pairFeedingId===old.pairFeedingId).length!==1)throw new Error('RECORD_REVISION_CONFLICT');
        const f=matches[0],pairOperation='valuation-recovery-'+randomUUID();
        const pairDigest=createHash('sha256').update(JSON.stringify({pairOperation,id,costing})).digest('hex');
        saved={...saved,pairOperation,pairDigest};
        feedings[feedings.indexOf(f)]={...f,pairOperation,pairDigest,cloudUpdatedAt:nextRecordRevision(f)};
      }
      records[idx]=saved;changed.push(saved);
    }
    await commitFeedingPair({feedings,inventory:records});
    return changed;
  });
}
