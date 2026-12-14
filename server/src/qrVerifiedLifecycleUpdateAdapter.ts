import type { QrLifecycleEventCandidate } from './qrStripeLifecycleCandidate';
import type { VerifiedQrLifecycleSnapshot } from './qrStripeLifecycleSnapshot';
import type { QrSubscriptionUpdate } from './qrSubscriptionLifecycle';

/**
 * Convert verified Stripe snapshots to updates accepted by the existing
 * strictly validated ledger reducer. This adapter does not mutate a ledger.
 *
 * IMPORTANT: terminal snapshots without currentPeriodEnd are intentionally
 * refused. The current reducer requires a positive periodEnd and must be
 * redesigned for null end dates before such events can be applied safely.
 */
export function buildVerifiedQrLedgerUpdate(
  candidate: QrLifecycleEventCandidate,
  verified: VerifiedQrLifecycleSnapshot,
  nowSeconds: number,
): QrSubscriptionUpdate | null {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds <= 0 ||
      !Number.isSafeInteger(candidate.eventCreated) || candidate.eventCreated <= 0 ||
      candidate.subscriptionId !== verified.subscriptionId ||
      candidate.customerId !== verified.customerId ||
      candidate.farmId !== verified.farmId ||
      candidate.userId !== verified.userId ||
      candidate.period !== verified.period ||
      candidate.livemode !== verified.livemode ||
      (verified.currentPeriodEnd !== null &&
        (!Number.isSafeInteger(verified.currentPeriodEnd) ||
         verified.currentPeriodEnd <= 0 ||
         verified.currentPeriodEnd > nowSeconds + 370 * 24 * 3600))) return null;
  // Only terminal/inactive snapshots may omit Stripe's period end.
  if (verified.currentPeriodEnd === null && verified.status !== 'inactive') return null;
  if (candidate.eventType === 'customer.subscription.deleted' &&
      verified.status !== 'inactive') return null;
  if (verified.status !== 'active' && verified.status !== 'inactive') return null;
  return {
    eventId: candidate.eventId,
    eventCreated: candidate.eventCreated,
    subscriptionId: verified.subscriptionId,
    customerId: verified.customerId,
    farmId: verified.farmId,
    userId: verified.userId,
    // Use the CURRENT server-retrieved Stripe status, not the webhook's stale
    // potentially out-of-order status.
    status: verified.status === 'active' ? 'active' : 'canceled',
    cancelAtPeriodEnd: verified.cancelAtPeriodEnd,
    periodEnd: verified.currentPeriodEnd,
    livemode: verified.livemode,
  };
}
