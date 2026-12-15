import type { FarmProPlanId } from '../plans/policy';
import { getFarmProPlan } from '../plans/policy';

/**
 * A breeding female is a female in the breeding ledger (legacy stage omitted
 * is treated as breeding). Growing females are not part of this plan quota.
 * Use the same counter for both registration validation and the notice.
 * Count unfiltered ledger rows so search filters do not affect the notice.
 */
export function countBreedingFemales(
  cattle: ReadonlyArray<{ sex?: string; stage?: string }>,
): number {
  return cattle.filter(row => row.sex === '雌' && row.stage !== '育成牛').length;
}

export function isBreedingFemale(input: { sex?: string; stage?: string }): boolean {
  return input.sex === '雌' && input.stage !== '育成牛';
}

export function shouldShowFreeBreedingFemaleLimitNotice(
  planId: FarmProPlanId,
  cattle: ReadonlyArray<{ sex?: string; stage?: string }>,
): boolean {
  return planId === 'free' &&
    countBreedingFemales(cattle) === getFarmProPlan('free').maxBreedingFemales;
}
