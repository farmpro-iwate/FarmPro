import { FeedIdentityUnconfirmedError } from './feedAllocationIdentity';
import {hasSaleAnimalLink,localizeSaleAnimal} from './saleAnimalLink';
import { getRecordById, getAllRecords } from '../storage/repository';
import {
  getCalfProductionCost,
  getCalfProductionCostBreakdown,
  type CalfProductionCostBreakdown,
} from './calfProductionCost';
import {
  getCattleSaleProductionCost,
  getCattleSaleProductionCostBreakdown,
  type CattleSaleProductionCostBreakdown,
} from './cattleSaleProductionCost';
import { saveSaleCostFields, type SaleRecord } from './salesApi';

export type SaleProductionCostBreakdown = (CattleSaleProductionCostBreakdown | CalfProductionCostBreakdown) & {
  adjustment?: number;
};

export type SaleRecordWithCostSnapshot = SaleRecord & {
  productionCostSnapshot?: number;
  profitSnapshot?: number;
  costSnapshotAt?: string;
  productionCostBreakdownSnapshot?: SaleProductionCostBreakdown;
};

export type SaleCostSnapshot = {
  productionCost: number;
  profit: number;
  breakdown?: SaleProductionCostBreakdown;
};

function optionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function mergeResolvedAnimalLink(
  current: SaleRecordWithCostSnapshot,
  resolved: SaleRecordWithCostSnapshot,
): SaleRecordWithCostSnapshot {
  if(hasSaleAnimalLink(current))return current;
  return {
    ...current,
    calfId: current.calfId || resolved.calfId,
    cattleId: current.cattleId || resolved.cattleId,
    calvingId: current.calvingId || resolved.calvingId,
    motherCowId: current.motherCowId || resolved.motherCowId,
  };
}

function readSnapshot(record: SaleRecordWithCostSnapshot): SaleCostSnapshot | null {
  const productionCost = optionalNumber(record.productionCostSnapshot);
  const profit = optionalNumber(record.profitSnapshot);
  if (productionCost === null || profit === null) return null;
  return {
    productionCost,
    profit,
    breakdown: record.productionCostBreakdownSnapshot,
  };
}

/** Existing historical cost only. No recalculation, persistence or cloud writes. */
export function readSaleCostSnapshotForList(record: SaleRecord): SaleCostSnapshot | null {
  return readSnapshot(record as SaleRecordWithCostSnapshot);
}

function reconcileCalfBreakdown(
  record: SaleRecordWithCostSnapshot,
  breakdown: SaleProductionCostBreakdown | undefined,
  productionCost: number,
): SaleProductionCostBreakdown | undefined {
  if (!breakdown || record.targetType !== '子牛') return breakdown;

  const calfBreakdown = breakdown as CalfProductionCostBreakdown & { adjustment?: number };
  const baseTotal = Math.round(
    Number(calfBreakdown.acquisition || 0) +
    Number(calfBreakdown.feed || 0) +
    Number(calfBreakdown.medical || 0) +
    Number(calfBreakdown.breeding || 0) +
    Number(calfBreakdown.other || 0) +
    Number(calfBreakdown.farmCommon || 0),
  );
  const adjustment = Math.round(productionCost - baseTotal);

  return {
    ...calfBreakdown,
    adjustment,
    total: Math.round(productionCost),
  };
}

function breakdownNeedsReconciliation(
  before: SaleProductionCostBreakdown | undefined,
  after: SaleProductionCostBreakdown | undefined,
) {
  if (!before || !after) return false;
  return Number(before.total || 0) !== Number(after.total || 0) ||
    Number((before as SaleProductionCostBreakdown & { adjustment?: number }).adjustment || 0) !==
      Number((after as SaleProductionCostBreakdown & { adjustment?: number }).adjustment || 0);
}

async function calculateCurrentCostUnchecked(record: SaleRecordWithCostSnapshot): Promise<SaleCostSnapshot | null> {
  if (record.status !== '販売済み') return null;
  if(hasSaleAnimalLink(record))record=localizeSaleAnimal(record,await getAllRecords('calves'),await getAllRecords('cattle'));

  const animalId = record.targetType === '子牛' ? record.calfId : record.targetType === '成牛' ? record.cattleId : '';
  if (!animalId) return null;

  const salePrice = Number(record.salePrice);
  if (!Number.isFinite(salePrice)) return null;

  if (record.targetType === '成牛') {
    const breakdown = await getCattleSaleProductionCostBreakdown(animalId, record.targetNumber);
    return {
      productionCost: breakdown.total,
      profit: Math.round(salePrice - breakdown.total),
      breakdown,
    };
  }

  if (record.targetType === '子牛') {
    const rawBreakdown = await getCalfProductionCostBreakdown(animalId, record.targetNumber);
    const breakdown = reconcileCalfBreakdown(record, rawBreakdown, rawBreakdown.total);
    return {
      productionCost: rawBreakdown.total,
      profit: Math.round(salePrice - rawBreakdown.total),
      breakdown,
    };
  }

  const productionCost = await getCattleSaleProductionCost(animalId, record.targetNumber);
  return {
    productionCost: Math.round(productionCost),
    profit: Math.round(salePrice - productionCost),
  };
}

// Feed identity uncertainty is not a failed sale save. No incomplete cost
// snapshot is written; callers may continue the already-confirmed sale flow.
async function calculateCurrentCost(record: SaleRecordWithCostSnapshot): Promise<SaleCostSnapshot | null> {
  try {
    return await calculateCurrentCostUnchecked(record);
  } catch (error) {
    if (error instanceof FeedIdentityUnconfirmedError) return null;
    throw error;
  }
}

async function persistSnapshot(
  current: SaleRecordWithCostSnapshot,
  snapshot: SaleCostSnapshot,
  keepSnapshotDate: boolean,
) {
  await saveSaleCostFields(current, {
    productionCostSnapshot: snapshot.productionCost,
    profitSnapshot: snapshot.profit,
    productionCostBreakdownSnapshot: snapshot.breakdown ?? current.productionCostBreakdownSnapshot,
    costSnapshotAt: keepSnapshotDate && current.costSnapshotAt
      ? current.costSnapshotAt
      : new Date().toISOString(),
  });


}

export async function getOrCreateSaleCostSnapshot(record: SaleRecord): Promise<SaleCostSnapshot | null> {
  const typed = record as SaleRecordWithCostSnapshot;
  const existingSnapshot = readSnapshot(typed);
  if (existingSnapshot) {
    if ((typed.targetType === '成牛' || typed.targetType === '子牛') && !existingSnapshot.breakdown) {
      const current = await getRecordById<SaleRecordWithCostSnapshot>('sales', record.id);
      if (!current) return existingSnapshot;
      const linkedCurrent = mergeResolvedAnimalLink(current, typed);
      const calculated = await calculateCurrentCost(linkedCurrent);
      if (!calculated) return existingSnapshot;

      if (existingSnapshot.productionCost === 0 && calculated.productionCost > 0) {
        await persistSnapshot(linkedCurrent, calculated, false);
        return calculated;
      }

      // A breakdown calculated today cannot prove which expenses were in an
      // earlier fixed snapshot. Do not attach today's provenance to old costs.
      const { includedExpenseIds: _currentExpenseIds, includedExpenseAmounts: _currentExpenseAmounts,
        ...historicalBreakdown } = calculated.breakdown ?? {};
      const breakdown = reconcileCalfBreakdown(linkedCurrent,
        calculated.breakdown ? historicalBreakdown as SaleProductionCostBreakdown : undefined,
        existingSnapshot.productionCost);
      await persistSnapshot(linkedCurrent, {
        productionCost: existingSnapshot.productionCost,
        profit: existingSnapshot.profit,
        breakdown,
      }, true);
      return {
        ...existingSnapshot,
        breakdown,
      };
    }

    if (typed.targetType === '子牛' && existingSnapshot.breakdown) {
      const reconciled = reconcileCalfBreakdown(typed, existingSnapshot.breakdown, existingSnapshot.productionCost);
      if (breakdownNeedsReconciliation(existingSnapshot.breakdown, reconciled)) {
        const current = await getRecordById<SaleRecordWithCostSnapshot>('sales', record.id);
        if (current) {
          await persistSnapshot(current, {
            productionCost: existingSnapshot.productionCost,
            profit: existingSnapshot.profit,
            breakdown: reconciled,
          }, true);
        }
      }
      return {
        ...existingSnapshot,
        breakdown: reconciled,
      };
    }

    return existingSnapshot;
  }

  const calculated = await calculateCurrentCost(typed);
  if (!calculated) return null;

  const current = await getRecordById<SaleRecordWithCostSnapshot>('sales', record.id);
  if (!current) return calculated;

  const linkedCurrent = mergeResolvedAnimalLink(current, typed);
  await persistSnapshot(linkedCurrent, calculated, false);
  return calculated;
}

export async function refreshSaleProfitFromFixedCost(saleId: string): Promise<SaleCostSnapshot | null> {
  let current = await getRecordById<SaleRecordWithCostSnapshot>('sales', saleId);
  if(current&&hasSaleAnimalLink(current))current=localizeSaleAnimal(current,await getAllRecords('calves'),await getAllRecords('cattle'));
  if (!current || current.status !== '販売済み') return null;

  const salePrice = Number(current.salePrice);
  if (!Number.isFinite(salePrice)) return null;

  const existingSnapshot = readSnapshot(current);
  if (!existingSnapshot) {
    return getOrCreateSaleCostSnapshot(current);
  }

  let breakdown = existingSnapshot.breakdown;
  if (!breakdown) {
    try {
      if (current.targetType === '成牛' && current.cattleId) {
        breakdown = await getCattleSaleProductionCostBreakdown(current.cattleId, current.targetNumber);
      } else if (current.targetType === '子牛' && current.calfId) {
        breakdown = await getCalfProductionCostBreakdown(current.calfId, current.targetNumber);
      }
    } catch (error) {
      // Historical fixed cost remains authoritative. A new breakdown cannot
      // be attached until the current individual feed costs are confirmed.
      if (!(error instanceof FeedIdentityUnconfirmedError)) throw error;
    }
    if (breakdown) {
      const { includedExpenseIds: _currentExpenseIds, includedExpenseAmounts: _currentExpenseAmounts,
        ...historicalBreakdown } = breakdown;
      breakdown = historicalBreakdown;
    }
  }
  breakdown = reconcileCalfBreakdown(current, breakdown, existingSnapshot.productionCost);

  const refreshed = {
    productionCost: existingSnapshot.productionCost,
    profit: Math.round(salePrice - existingSnapshot.productionCost),
    breakdown,
  };

  await persistSnapshot(current, refreshed, true);
  return refreshed;
}

export async function clearSaleCostSnapshot(saleId: string): Promise<void> {
  const current = await getRecordById<SaleRecordWithCostSnapshot>('sales', saleId);
  if (!current) return;

  await saveSaleCostFields(current, {
    productionCostSnapshot: undefined,
    profitSnapshot: undefined,
    productionCostBreakdownSnapshot: undefined,
    costSnapshotAt: undefined,
  });


}
