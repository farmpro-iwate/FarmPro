/**
 * QR add-on Stripe event preflight. This module NEVER grants entitlements.
 * A separate fulfillment handler must verify actual subscription price,
 * customer and account-to-farm binding with Stripe before provisioning.
 */
export type QrBillingPeriod = 'monthly' | 'yearly';
export type QrCheckoutCandidate = {
  kind: 'qr-addon-checkout-candidate';
  userId: string;
  farmId: string;
  subscriptionId: string;
  checkoutSessionId: string;
  period: QrBillingPeriod;
  expectedPriceId: string;
  livemode: boolean;
};
const USER_ID = /^[0-9a-fA-F-]{36}$/;
const FARM_ID = /^[A-Za-z0-9_-]{1,128}$/;
const STRIPE_ID = /^sub_[A-Za-z0-9]+$/;
const SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9]+$/;
const PRICE_ID = /^price_[A-Za-z0-9]+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** A candidate is NOT a payment confirmation or activation authorization. */
export function classifyQrCheckoutCandidate(
  event: unknown,
  settings: { monthlyPriceId?: string; yearlyPriceId?: string; expectedLivemode: boolean },
): QrCheckoutCandidate | null {
  const item = asRecord(event);
  if (!item || item.type !== 'checkout.session.completed') return null;
  const object = asRecord(asRecord(item.data)?.object);
  if (!object) return null;
  const metadata = asRecord(object.metadata);
  if (!metadata || metadata.farmpro_product !== 'qr_management' ||
      metadata.farmpro_product_version !== '1') return null;
  const period = metadata.billing_period;
  if (period !== 'monthly' && period !== 'yearly') return null;
  const expectedPriceId = period === 'monthly' ? settings.monthlyPriceId : settings.yearlyPriceId;
  if (!expectedPriceId || !PRICE_ID.test(expectedPriceId)) return null;
  const farmId = metadata.farm_id;
  const userId = metadata.user_id;
  if (typeof farmId !== 'string' || !FARM_ID.test(farmId) ||
      typeof userId !== 'string' || !USER_ID.test(userId) ||
      object.client_reference_id !== userId) return null;
  const subscriptionId = object.subscription;
  const checkoutSessionId = object.id;
  if (typeof subscriptionId !== 'string' || !STRIPE_ID.test(subscriptionId) ||
      typeof checkoutSessionId !== 'string' || !SESSION_ID.test(checkoutSessionId)) return null;
  if (object.mode !== 'subscription' || object.payment_status !== 'paid' ||
      object.currency !== 'jpy' || object.livemode !== settings.expectedLivemode ||
      (settings.expectedLivemode ? !checkoutSessionId.startsWith('cs_live_') :
        !checkoutSessionId.startsWith('cs_test_'))) return null;
  return {
    kind: 'qr-addon-checkout-candidate', userId, farmId, subscriptionId,
    checkoutSessionId, period, expectedPriceId, livemode: settings.expectedLivemode,
  };
}
