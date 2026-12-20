import type { VerifiedQrSubscription } from './qrStripeSubscriptionVerification';

/**
 * Pure QR contract lifecycle reducer. No Stripe API access, no file mutations,
 * no changes to the user's Standard/Pro base subscription.
 * Only call after authenticating a Stripe webhook AND verifying the account,
 * farm, subscription and current price against Stripe server-side.
 */
export type QrContractState = {
  farmId: string;
  userId: string;
  subscriptionId: string;
  expiresAt: string | null;
  status: 'active' | 'inactive';
  endsAtPeriodEnd: boolean;
  lastEventCreated: number;
  lastEventId: string;
};

export type QrSubscriptionUpdate = {
  eventId: string;
  eventCreated: number;
  subscriptionId: string;
  customerId: string;
  farmId: string;
  userId: string;
  status: string;
  cancelAtPeriodEnd: boolean;
  periodEnd: number | null;
  livemode: boolean;
};

const EVENT_ID = /^evt_[A-Za-z0-9]+$/;
const SUB_ID = /^sub_[A-Za-z0-9]+$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;
const MAX_PERIOD = 370 * 24 * 3600;
const safeTimestamp = (n: number) => Number.isSafeInteger(n) && n > 0;

export function transitionQrSubscription(
  previous: QrContractState | null,
  update: QrSubscriptionUpdate,
  verified: Omit<VerifiedQrSubscription, 'currentPeriodEnd'> & { currentPeriodEnd: number | null },
  nowSeconds: number,
): QrContractState | null {
  if (!safeTimestamp(nowSeconds) || !safeTimestamp(update.eventCreated) ||
      !EVENT_ID.test(update.eventId) || !SUB_ID.test(update.subscriptionId) ||
      !CUSTOMER_ID.test(update.customerId) ||
      update.subscriptionId !== verified.subscriptionId ||
      update.customerId !== verified.customerId ||
      update.farmId !== verified.farmId || update.userId !== verified.userId ||
      typeof update.cancelAtPeriodEnd !== 'boolean' ||
      typeof update.livemode !== 'boolean' ||
      (update.periodEnd !== null && !safeTimestamp(update.periodEnd)) ||
      update.periodEnd !== verified.currentPeriodEnd ||
      (update.periodEnd !== null && update.periodEnd > nowSeconds + MAX_PERIOD)) return null;

  if (previous) {
    if (previous.farmId !== verified.farmId ||
        previous.userId !== verified.userId ||
        previous.subscriptionId !== verified.subscriptionId) return null;
    if (update.eventCreated < previous.lastEventCreated ||
        (update.eventCreated === previous.lastEventCreated &&
         update.eventId !== previous.lastEventId)) return null;
    if (update.eventCreated === previous.lastEventCreated &&
        update.eventId === previous.lastEventId) return previous;
  }

  const statuses = ['active', 'trialing', 'past_due', 'unpaid', 'canceled', 'incomplete', 'incomplete_expired'];
  if (!statuses.includes(update.status)) return null;

  // An active subscription ALWAYS needs a real, unexpired paid-period end.
  // A terminal state can have no Stripe period end; never invent an expiry.
  const active = update.status === 'active' &&
    update.periodEnd !== null && update.periodEnd > nowSeconds;
  if (update.periodEnd === null && update.status !== 'canceled' &&
      update.status !== 'unpaid' && update.status !== 'past_due' &&
      update.status !== 'incomplete_expired') return null;
  return {
    farmId: verified.farmId,
    userId: verified.userId,
    subscriptionId: verified.subscriptionId,
    expiresAt: update.periodEnd === null ? null : new Date(update.periodEnd * 1000).toISOString(),
    status: active ? 'active' : 'inactive',
    endsAtPeriodEnd: update.cancelAtPeriodEnd && active,
    lastEventCreated: update.eventCreated,
    lastEventId: update.eventId,
  };
}

export function qrIsUsable(state: QrContractState | null, now = Date.now()): boolean {
  return Boolean(state && state.status === 'active' &&
    typeof state.expiresAt === 'string' &&
    Number.isFinite(Date.parse(state.expiresAt)) &&
    Date.parse(state.expiresAt) > now);
}
