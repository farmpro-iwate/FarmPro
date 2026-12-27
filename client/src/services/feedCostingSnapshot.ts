import {
  allocateByWeight,
  inspectFeedInventoryValuation,
  defaultCalfAgeWeightSettings,
  feedCostQuantity,
  type FeedAllocationMethod,
  type FeedAllocationTargetType,
  type FeedCostAllocationItem,
  type FeedCostingSnapshot,
} from './feedCostAllocation';
import { getFeedAllocationTargets, type FeedAllocationTargetAnimal } from './feedAllocationTargets';
import { getFeedInventoryList, type FeedInventoryInput } from './feedInventoryApi';
import { linkedFeedingEnabled, isManagedLinkedFeeding } from './linkedFeedingCommit';

function allocationMethodForTarget(targetType: FeedAllocationTargetType): FeedAllocationMethod {
  if (targetType === 'farm') return 'none';
  if (targetType === 'calfGroup') return 'calfAgeWeighted';
  if (targetType === 'growingCattleGroup' || targetType === 'breedingCattleGroup') return 'equal';
  return 'individual';
}

export async function buildFeedCostingSnapshot(
  input: FeedInventoryInput,
  targetType: FeedAllocationTargetType,
  individualTarget?: FeedAllocationTargetAnimal,
): Promise<FeedCostingSnapshot> {
  if (input.transactionType !== '出庫') {
    throw new Error('原価按分は出庫記録にだけ作成できます。');
  }

  const normalizedUsage = feedCostQuantity({
    quantity: input.quantity,
    unit: input.unit,
    bagWeightKg: input.bagWeightKg,
    totalWeightKg: input.totalWeightKg,
  });

  if (normalizedUsage.quantity <= 0) {
    throw new Error('出庫量を計算できません。');
  }

  let incomplete='';
  const rows = await getFeedInventoryList(message=>{incomplete=message;});
  if((linkedFeedingEnabled()||rows.some(isManagedLinkedFeeding))&&incomplete)throw new Error(incomplete);
  const movingAverage = inspectFeedInventoryValuation(
    rows,
    input.feedName,
    normalizedUsage.costUnit,
    input.transactionDate,
  );

  // Keep the full physical movement. A missing valuation is not a zero-yen cost.
  const usedQuantity = normalizedUsage.quantity;
  const valuationIssue = incomplete ? 'sync-unconfirmed' as const
    : movingAverage.issue ?? (usedQuantity > movingAverage.quantityOnHand + 0.000001 ? 'stock-shortage' as const : undefined);
  const averageUnitCost = valuationIssue ? 0 : movingAverage.averageUnitCost ?? 0;
  const usedCost = usedQuantity * averageUnitCost;
  const allocationMethod = allocationMethodForTarget(targetType);

  let allocations: FeedCostAllocationItem[] = [];

  if (targetType !== 'farm') {
    const targets = targetType === 'individual' && individualTarget
      ? [{ ...individualTarget, weight: 1 }]
      : await getFeedAllocationTargets(targetType, input.transactionDate);
    if (targets.length === 0) {
      throw new Error(targetType === 'individual'
        ? '個体を選択してください。'
        : 'この使用先に按分できる牛がいません。');
    }

    allocations = allocateByWeight(targets, usedQuantity, usedCost).map((item) => ({
      animalType: item.animalType,
      animalId: item.animalId,
      earTag: item.earTag,
      animalName: item.animalName,
      ageDays: item.ageDays,
      weight: item.weight,
      allocatedQuantity: item.allocatedQuantity,
      allocatedCost: item.allocatedCost,
    }));
  }

  return {
    targetType,
    allocationMethod,
    costUnit: movingAverage.costUnit,
    averageUnitCost,
    usedQuantity,
    usedCost,
    ...(valuationIssue ? { valuationIssue } : {}),
    allocations,
    ageWeightSettings: targetType === 'calfGroup' ? { ...defaultCalfAgeWeightSettings } : undefined,
    calculatedAt: new Date().toISOString(),
  };
}
