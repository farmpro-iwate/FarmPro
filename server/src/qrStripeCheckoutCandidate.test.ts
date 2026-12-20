import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyQrCheckoutCandidate } from './qrStripeCheckoutCandidate';

const userId = '11111111-1111-4111-8111-111111111111';
const farmId = 'farm-qr-fixture';
const settings = {
  monthlyPriceId: 'price_QRMonthly123',
  yearlyPriceId: 'price_QRYearly123',
  expectedLivemode: false,
};
const valid = {
  type: 'checkout.session.completed',
  data: { object: {
    id: 'cs_test_Abcd1234',
    subscription: 'sub_Abcd1234',
    mode: 'subscription',
    payment_status: 'paid',
    currency: 'jpy',
    livemode: false,
    client_reference_id: userId,
    metadata: { farmpro_product: 'qr_management', farmpro_product_version: '1',
      billing_period: 'monthly', farm_id: farmId, user_id: userId },
  } },
};

test('identifies a QR checkout candidate but does not grant any entitlement', () => {
  assert.deepEqual(classifyQrCheckoutCandidate(valid, settings), {
    kind: 'qr-addon-checkout-candidate',
    userId, farmId, subscriptionId: 'sub_Abcd1234',
    checkoutSessionId: 'cs_test_Abcd1234',
    period: 'monthly', expectedPriceId: settings.monthlyPriceId, livemode: false,
  });
});

test('fails closed on unknown products and all plan-like checkout events', () => {
  for (const event of [
    null, {}, { ...valid, type: 'invoice.paid' },
    { ...valid, data: { object: { ...valid.data.object, metadata: {} } } },
    { ...valid, data: { object: { ...valid.data.object, metadata: {
      ...valid.data.object.metadata, farmpro_product: 'standard' } } } },
  ]) assert.equal(classifyQrCheckoutCandidate(event, settings), null);
});

test('rejects mismatched account, mode, payment, price settings and environment', () => {
  const object = valid.data.object;
  const metadata = object.metadata;
  for (const candidate of [
    { ...object, payment_status: 'unpaid' },
    { ...object, mode: 'payment' },
    { ...object, currency: 'usd' },
    { ...object, livemode: true },
    { ...object, client_reference_id: '22222222-2222-4222-8222-222222222222' },
    { ...object, metadata: { ...metadata, user_id: 'wrong' } },
    { ...object, metadata: { ...metadata, farm_id: '../another-farm' } },
    { ...object, metadata: { ...metadata, billing_period: 'quarterly' } },
    { ...object, id: 'cs_live_Abcd1234' },
    { ...object, subscription: 'not-a-sub' },
  ]) assert.equal(classifyQrCheckoutCandidate({ ...valid, data: { object: candidate } }, settings), null);
  assert.equal(classifyQrCheckoutCandidate(valid, { ...settings, monthlyPriceId: undefined }), null);
});

test('yearly checkout requires a configured yearly Stripe price', () => {
  const event = { ...valid, data: { object: { ...valid.data.object,
    metadata: { ...valid.data.object.metadata, billing_period: 'yearly' } } } };
  const candidate = classifyQrCheckoutCandidate(event, settings);
  assert.equal(candidate?.period, 'yearly');
  assert.equal(candidate?.expectedPriceId, settings.yearlyPriceId);
});
