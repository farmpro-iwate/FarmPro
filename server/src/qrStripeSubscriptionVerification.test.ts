import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyQrSubscription } from './qrStripeSubscriptionVerification';
import type { QrCheckoutCandidate } from './qrStripeCheckoutCandidate';

const candidate: QrCheckoutCandidate = {
  kind: 'qr-addon-checkout-candidate',
  userId: '11111111-1111-4111-8111-111111111111',
  farmId: 'farm-one',
  subscriptionId: 'sub_QrTest123',
  checkoutSessionId: 'cs_test_QrTest123',
  period: 'monthly',
  expectedPriceId: 'price_QrMonth123',
  livemode: false,
};
const now = 1797100000;
const customerId = 'cus_QrCustomer123';
const expected = { customerId, amountJpy: 880, nowSeconds: now };
const checkout = {
  id: candidate.checkoutSessionId, subscription: candidate.subscriptionId,
  customer: customerId, client_reference_id: candidate.userId,
  livemode: false, mode: 'subscription', payment_status: 'paid', currency: 'jpy',
  metadata: {
    farmpro_product: 'qr_management', farmpro_product_version: '1',
    farm_id: candidate.farmId, user_id: candidate.userId, billing_period: 'monthly',
  },
};
const subscription = {
  id: candidate.subscriptionId, customer: customerId,
  livemode: false, status: 'active', currency: 'jpy',
  collection_method: 'charge_automatically', cancel_at_period_end: false,
  current_period_end: now + 30 * 86400,
  metadata: { ...checkout.metadata },
  items: { has_more: false, data: [{
    quantity: 1, price: {
      id: candidate.expectedPriceId, active: true,
      currency: 'jpy', unit_amount: 880, billing_scheme: 'per_unit',
      type: 'recurring', recurring: { interval: 'month', interval_count: 1 },
    },
  }] },
};

test('exact verified QR checkout and subscription yields a subject-bound result, not a paid feature', () => {
  assert.deepEqual(verifyQrSubscription(candidate, subscription, checkout, expected), {
    subscriptionId: candidate.subscriptionId, customerId,
    farmId: candidate.farmId, userId: candidate.userId,
    period: 'monthly', currentPeriodEnd: subscription.current_period_end,
  });
});

test('rejects wrong farm, user, customer, price, interval, quantity and lifecycle state', () => {
  const s = subscription;
  const variants: unknown[] = [
    { ...s, customer: 'cus_Attacker123' },
    { ...s, status: 'canceled' },
    { ...s, status: 'past_due' },
    { ...s, current_period_end: now - 1 },
    { ...s, current_period_end: now + 371 * 86400 },
    { ...s, metadata: { ...s.metadata, farm_id: 'farm-two' } },
    { ...s, metadata: { ...s.metadata, user_id: '22222222-2222-4222-8222-222222222222' } },
    { ...s, items: { ...s.items, has_more: true } },
    { ...s, items: { ...s.items, data: [...s.items.data, ...s.items.data] } },
    { ...s, items: { has_more: false, data: [{ ...s.items.data[0], quantity: 2 }] } },
    { ...s, items: { has_more: false, data: [{
      ...s.items.data[0], price: { ...s.items.data[0].price, id: 'price_Another' },
    }] } },
    { ...s, items: { has_more: false, data: [{
      ...s.items.data[0], price: { ...s.items.data[0].price, unit_amount: 1 },
    }] } },
    { ...s, items: { has_more: false, data: [{
      ...s.items.data[0], price: { ...s.items.data[0].price,
        recurring: { interval: 'year', interval_count: 1 } },
    }] } },
  ];
  for (const value of variants)
    assert.equal(verifyQrSubscription(candidate, value, checkout, expected), null);
});

test('rejects forged or mismatched checkout session and test/live confusion', () => {
  const cases = [
    { ...checkout, client_reference_id: '22222222-2222-4222-8222-222222222222' },
    { ...checkout, metadata: { ...checkout.metadata, farm_id: 'other-farm' } },
    { ...checkout, payment_status: 'unpaid' },
    { ...checkout, livemode: true },
    { ...checkout, customer: 'cus_Another' },
    { ...checkout, subscription: 'sub_Another' },
  ];
  for (const item of cases)
    assert.equal(verifyQrSubscription(candidate, subscription, item, expected), null);
});

test('valid yearly plan needs an actual yearly recurring price with exact price', () => {
  const yearlyCandidate: QrCheckoutCandidate = {
    ...candidate, period: 'yearly', expectedPriceId: 'price_QrYear123',
  };
  const yearlyCheckout = { ...checkout, metadata: { ...checkout.metadata, billing_period: 'yearly' } };
  const yearlySubscription = {
    ...subscription, current_period_end: now + 365 * 86400,
    metadata: { ...subscription.metadata, billing_period: 'yearly' },
    items: { has_more: false, data: [{ quantity: 1,
      price: { ...subscription.items.data[0].price, id: 'price_QrYear123',
        unit_amount: 9680, recurring: { interval: 'year', interval_count: 1 } },
    }] },
  };
  assert.equal(verifyQrSubscription(yearlyCandidate, yearlySubscription, yearlyCheckout,
    { ...expected, amountJpy: 9680 })?.period, 'yearly');
});

test('paid active subscription scheduled to cancel is verified until period end', () => {
  const scheduled = { ...subscription, cancel_at_period_end: true };
  const result = verifyQrSubscription(candidate, scheduled, checkout, expected);
  assert(result);
  assert.equal(result.currentPeriodEnd, subscription.current_period_end);
  assert.equal(verifyQrSubscription(candidate, {
    ...scheduled, current_period_end: now - 1,
  }, checkout, expected), null);
  assert.equal(verifyQrSubscription(candidate, {
    ...scheduled, status: 'canceled',
  }, checkout, expected), null);
  assert.equal(verifyQrSubscription(candidate, {
    ...scheduled, cancel_at_period_end: 'yes',
  }, checkout, expected), null);
});
