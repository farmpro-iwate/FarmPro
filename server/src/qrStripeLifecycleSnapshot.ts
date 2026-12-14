import type { QrLifecycleEventCandidate } from './qrStripeLifecycleCandidate';
import { QR_ADDON_JPY } from './qrCheckoutPreflight';

/**
 * Independent verification of a server-retrieved Stripe subscription for
 * QR lifecycle events. No entitlement write, Stripe request, or HTTP route.
 *
 * The webhook object is NOT trusted as the current subscription snapshot.
 * An authenticated server-side caller must retrieve the subscription from
 * Stripe and check the local user's farm/owner/base-plan eligibility.
 */
export type VerifiedQrLifecycleSnapshot = {
  subscriptionId: string;
  customerId: string;
  farmId: string;
  userId: string;
  period: 'monthly' | 'yearly';
  livemode: boolean;
  status: 'active' | 'inactive';
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: number | null;
};

const ID = /^price_[A-Za-z0-9]+$/;
const MAX_PERIOD_SECONDS = 370 * 24 * 3600;
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function int(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function verifyQrLifecycleSnapshot(
  candidate: QrLifecycleEventCandidate,
  stripeSubscription: unknown,
  options: {
    expectedPriceId: string;
    nowSeconds: number;
    owner: { id: string; farmId: string; role: string; plan: string; active: boolean };
  },
): VerifiedQrLifecycleSnapshot | null {
  const sub = record(stripeSubscription);
  if (!sub || !ID.test(options.expectedPriceId) || !int(options.nowSeconds) ||
      !options.owner.active || options.owner.id !== candidate.userId ||
      options.owner.farmId !== candidate.farmId ||
      options.owner.role !== 'owner' ||
      (options.owner.plan !== 'standard' && options.owner.plan !== 'pro')) return null;

  const metadata = record(sub.metadata);
  if (sub.id !== candidate.subscriptionId ||
      sub.customer !== candidate.customerId ||
      sub.livemode !== candidate.livemode ||
      sub.currency !== 'jpy' ||
      sub.collection_method !== 'charge_automatically' ||
      typeof sub.cancel_at_period_end !== 'boolean' ||
      !metadata ||
      metadata.farmpro_product !== 'qr_management' ||
      metadata.farmpro_product_version !== '1' ||
      metadata.farm_id !== candidate.farmId ||
      metadata.user_id !== candidate.userId ||
      metadata.billing_period !== candidate.period) return null;

  const items = record(sub.items);
  if (!items || items.has_more !== false || !Array.isArray(items.data) ||
      items.data.length !== 1) return null;
  const line = record(items.data[0]);
  const price = record(line?.price);
  const recurring = record(price?.recurring);
  if (line?.quantity !== 1 || !price || !recurring ||
      price.id !== options.expectedPriceId ||
      price.currency !== 'jpy' ||
      price.unit_amount !== QR_ADDON_JPY[candidate.period] ||
      price.billing_scheme !== 'per_unit' ||
      price.type !== 'recurring' ||
      recurring.interval !== (candidate.period === 'monthly' ? 'month' : 'year') ||
      recurring.interval_count !== 1) return null;

  const status = sub.status;
  const periodEnd = sub.current_period_end;
  // Out-of-order notifications are common. A deleted event paired with an
  // active Stripe snapshot is not evidence that the current contract ended;
  // never turn this discrepancy into a grant or a revocation.
  if (candidate.eventType === 'customer.subscription.deleted' &&
      status !== 'canceled') return null;
  // A verified paid active subscription remains usable until its end date,
  // including when cancel_at_period_end has been scheduled.
  if (status === 'active') {
    if (!int(periodEnd) || periodEnd <= options.nowSeconds ||
        periodEnd > options.nowSeconds + MAX_PERIOD_SECONDS) return null;
    return {
      subscriptionId: candidate.subscriptionId, customerId: candidate.customerId,
      farmId: candidate.farmId, userId: candidate.userId,
      period: candidate.period, livemode: candidate.livemode, status: 'active',
      cancelAtPeriodEnd: sub.cancel_at_period_end as boolean,
      currentPeriodEnd: periodEnd,
    };
  }
  // A terminal/delinquent state never grants QR access. It is verified
  // separately from the active-only checkout verifier. A missing end date
  // is acceptable for a canceled subscription; no date is invented.
  if (!['canceled', 'unpaid', 'past_due', 'incomplete_expired'].includes(String(status))) return null;
  if (periodEnd != null && !int(periodEnd)) return null;
  return {
    subscriptionId: candidate.subscriptionId, customerId: candidate.customerId,
    farmId: candidate.farmId, userId: candidate.userId,
    period: candidate.period, livemode: candidate.livemode, status: 'inactive',
    cancelAtPeriodEnd: sub.cancel_at_period_end as boolean,
    currentPeriodEnd: int(periodEnd) ? periodEnd : null,
  };
}
