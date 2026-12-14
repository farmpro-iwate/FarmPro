import type { QrCheckoutCandidate } from './qrStripeCheckoutCandidate';

/**
 * Validates Stripe subscription details returned by a trusted server-side
 * Stripe API request. Never accepts subscription details from a browser.
 * This is only verification, not contract activation or webhook fulfillment.
 */
const STRIPE_CUSTOMER = /^cus_[A-Za-z0-9]+$/;
const PRICE_ID = /^price_[A-Za-z0-9]+$/;
const MAX_TERM_SECONDS = 370 * 24 * 60 * 60;
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function exactInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export type VerifiedQrSubscription = {
  subscriptionId: string;
  customerId: string;
  farmId: string;
  userId: string;
  period: 'monthly' | 'yearly';
  currentPeriodEnd: number;
};

export function verifyQrSubscription(
  candidate: QrCheckoutCandidate,
  subscriptionInput: unknown,
  checkoutInput: unknown,
  expected: { customerId: string; amountJpy: number; nowSeconds: number },
): VerifiedQrSubscription | null {
  const subscription = object(subscriptionInput);
  const checkout = object(checkoutInput);
  if (!subscription || !checkout || !STRIPE_CUSTOMER.test(expected.customerId) ||
      !exactInt(expected.nowSeconds) || expected.nowSeconds <= 0 ||
      !exactInt(expected.amountJpy) || expected.amountJpy <= 0 ||
      !PRICE_ID.test(candidate.expectedPriceId)) return null;

  // The checkout must have been retrieved from Stripe using its session ID.
  if (checkout.id !== candidate.checkoutSessionId ||
      checkout.subscription !== candidate.subscriptionId ||
      checkout.customer !== expected.customerId ||
      checkout.client_reference_id !== candidate.userId ||
      checkout.livemode !== candidate.livemode ||
      checkout.mode !== 'subscription' ||
      checkout.payment_status !== 'paid' ||
      checkout.currency !== 'jpy') return null;
  const checkoutMetadata = object(checkout.metadata);
  if (checkoutMetadata?.farmpro_product !== 'qr_management' ||
      checkoutMetadata.farmpro_product_version !== '1' ||
      checkoutMetadata.user_id !== candidate.userId ||
      checkoutMetadata.farm_id !== candidate.farmId ||
      checkoutMetadata.billing_period !== candidate.period) return null;

  if (subscription.id !== candidate.subscriptionId ||
      subscription.customer !== expected.customerId ||
      subscription.livemode !== candidate.livemode ||
      subscription.status !== 'active' ||
      subscription.currency !== 'jpy' ||
      subscription.collection_method !== 'charge_automatically' ||
      typeof subscription.cancel_at_period_end !== 'boolean') return null;
  const metadata = object(subscription.metadata);
  if (metadata?.farmpro_product !== 'qr_management' ||
      metadata.farmpro_product_version !== '1' ||
      metadata.user_id !== candidate.userId ||
      metadata.farm_id !== candidate.farmId ||
      metadata.billing_period !== candidate.period) return null;

  const items = object(subscription.items);
  const rows = items?.data;
  if (!Array.isArray(rows) || rows.length !== 1 || items?.has_more !== false) return null;
  const item = object(rows[0]);
  const price = object(item?.price);
  const recurring = object(price?.recurring);
  const interval = candidate.period === 'monthly' ? 'month' : 'year';
  if (!price || !recurring || price.id !== candidate.expectedPriceId ||
      price.active !== true || price.currency !== 'jpy' ||
      price.unit_amount !== expected.amountJpy || price.billing_scheme !== 'per_unit' ||
      price.type !== 'recurring' || recurring.interval !== interval ||
      recurring.interval_count !== 1 ||
      item?.quantity !== 1) return null;
  const periodEnd = subscription.current_period_end;
  if (!exactInt(periodEnd) || periodEnd <= expected.nowSeconds ||
      periodEnd > expected.nowSeconds + MAX_TERM_SECONDS) return null;

  return {
    subscriptionId: candidate.subscriptionId,
    customerId: expected.customerId,
    farmId: candidate.farmId,
    userId: candidate.userId,
    period: candidate.period,
    currentPeriodEnd: periodEnd,
  };
}
