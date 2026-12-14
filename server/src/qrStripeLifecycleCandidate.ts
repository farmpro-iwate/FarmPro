/**
 * Untrusted Stripe QR lifecycle event shape validation.
 *
 * Call only AFTER webhook signature verification. Even a successful match is
 * NOT permission to update a QR contract: Stripe subscription/customer,
 * actual price, farm and account ownership must be verified independently.
 */
export type QrLifecycleEventCandidate = {
  kind: 'qr-lifecycle-candidate';
  eventId: string;
  eventCreated: number;
  eventType: 'customer.subscription.created' | 'customer.subscription.updated' | 'customer.subscription.deleted';
  subscriptionId: string;
  customerId: string;
  userId: string;
  farmId: string;
  period: 'monthly' | 'yearly';
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: number | null;
  livemode: boolean;
};

const EVENT_ID = /^evt_[A-Za-z0-9]+$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]+$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;
const USER_ID = /^[0-9a-fA-F-]{36}$/;
const FARM_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TYPES = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
]);
const STATUSES = new Set([
  'active', 'trialing', 'past_due', 'unpaid', 'canceled',
  'incomplete', 'incomplete_expired', 'paused',
]);

function record(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : null;
}
function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function classifyQrLifecycleEvent(input: unknown): QrLifecycleEventCandidate | null {
  const event = record(input);
  if (!event || typeof event.type !== 'string' || !TYPES.has(event.type) ||
      typeof event.id !== 'string' || !EVENT_ID.test(event.id) ||
      !timestamp(event.created) || typeof event.livemode !== 'boolean') return null;
  const subscription = record(record(event.data)?.object);
  const metadata = record(subscription?.metadata);
  if (!subscription || !metadata ||
      metadata.farmpro_product !== 'qr_management' ||
      metadata.farmpro_product_version !== '1') return null;
  const { id, customer, status, cancel_at_period_end: cancelFlag,
    current_period_end: currentPeriodEnd, livemode } = subscription;
  const userId = metadata.user_id;
  const farmId = metadata.farm_id;
  const period = metadata.billing_period;
  if (typeof id !== 'string' || !SUBSCRIPTION_ID.test(id) ||
      typeof customer !== 'string' || !CUSTOMER_ID.test(customer) ||
      typeof userId !== 'string' || !USER_ID.test(userId) ||
      typeof farmId !== 'string' || !FARM_ID.test(farmId) ||
      (period !== 'monthly' && period !== 'yearly') ||
      typeof status !== 'string' || !STATUSES.has(status) ||
      typeof cancelFlag !== 'boolean' ||
      typeof livemode !== 'boolean' || livemode !== event.livemode) return null;

  // A deleted notification can lack a usable future period end. The exact
  // terminal state must later be checked against Stripe/server ledger.
  const end = timestamp(currentPeriodEnd) ? currentPeriodEnd : null;
  if (event.type !== 'customer.subscription.deleted' && end === null) return null;
  if (currentPeriodEnd !== undefined && currentPeriodEnd !== null &&
      !timestamp(currentPeriodEnd)) return null;
  return {
    kind: 'qr-lifecycle-candidate',
    eventId: event.id,
    eventCreated: event.created,
    eventType: event.type as QrLifecycleEventCandidate['eventType'],
    subscriptionId: id,
    customerId: customer,
    farmId,
    userId,
    period,
    status,
    cancelAtPeriodEnd: cancelFlag,
    currentPeriodEnd: end,
    livemode,
  };
}
