import type { FarmProPlanId } from '../plans/policy';
import { getFarmProPlan } from '../plans/policy';

/**
 * The message explicitly concerns breeding females, not growing cattle.
 * Legacy cattle without a stage are treated as breeding cattle in the list.
 * Count unfiltered ledger rows so search filters do not affect the notice.
 * NOTE: createCattle's existing registration guard still counts all females,
 * including growing cattle. Do not change that policy as part of this display PR.
 */
export function shouldShowFreeBreedingFemaleLimitNotice(
  planId: FarmProPlanId,
  cattle: ReadonlyArray<{ sex?: string; stage?: string }>,
): boolean {
  return planId === 'free' &&
    cattle.filter(row => row.sex === '雌' && row.stage !== '育成牛').length === getFarmProPlan('free').maxBreedingFemales;
}
