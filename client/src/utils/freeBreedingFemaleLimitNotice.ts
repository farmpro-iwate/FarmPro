import type { FarmProPlanId } from '../plans/policy';
import { getFarmProPlan } from '../plans/policy';

/**
 * Match the existing createCattle plan-limit counter: all cattle ledger rows
 * with sex === '雌'. Do not use filtered/visible rows for the upgrade notice.
 * This is display-only: no billing, navigation side effect, or mutation.
 */
export function shouldShowFreeBreedingFemaleLimitNotice(
  planId: FarmProPlanId,
  cattle: ReadonlyArray<{ sex?: string }>,
): boolean {
  return planId === 'free' &&
    cattle.filter(row => row.sex === '雌').length === getFarmProPlan('free').maxBreedingFemales;
}
