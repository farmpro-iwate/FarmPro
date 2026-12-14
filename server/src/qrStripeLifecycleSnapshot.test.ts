import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyQrLifecycleSnapshot } from './qrStripeLifecycleSnapshot';
import type { QrLifecycleEventCandidate } from './qrStripeLifecycleCandidate';

const now = 1797100000;
const candidate: QrLifecycleEventCandidate = {
  kind: 'qr-lifecycle-candidate',
  eventId: 'evt_TestQrLifecycle123', eventCreated: now,
  eventType: 'customer.subscription.updated',
  subscriptionId: 'sub_QrLifecycle123', customerId: 'cus_QrCustomer123',
  userId: '11111111-1111-4111-8111-111111111111', farmId: 'farm-a',
  period: 'monthly', status: 'active', cancelAtPeriodEnd: true,
  currentPeriodEnd: now + 30 * 86400, livemode: false,
};
const opts = {
  expectedPriceId: 'price_QrMonthly123', nowSeconds: now,
  owner: { id: candidate.userId, farmId: 'farm-a', role: 'owner', plan: 'standard', active: true },
};
const metadata = {
  farmpro_product: 'qr_management', farmpro_product_version: '1',
  farm_id: 'farm-a', user_id: candidate.userId, billing_period: 'monthly',
};
const sub = {
  id: candidate.subscriptionId, customer: candidate.customerId, livemode: false,
  status: 'active', currency: 'jpy', collection_method: 'charge_automatically',
  cancel_at_period_end: true, current_period_end: now + 30 * 86400, metadata,
  items: { has_more: false, data: [{
    quantity: 1, price: {
      id: 'price_QrMonthly123', currency: 'jpy', unit_amount: 880,
      billing_scheme: 'per_unit', type: 'recurring',
      recurring: { interval: 'month', interval_count: 1 },
    },
  }] },
};

test('verifies a currently active, scheduled-for-cancellation QR subscription', () => {
  assert.deepEqual(verifyQrLifecycleSnapshot(candidate, sub, opts), {
    subscriptionId: candidate.subscriptionId, customerId: candidate.customerId,
    farmId: 'farm-a', userId: candidate.userId, period: 'monthly',
    livemode: false, status: 'active', cancelAtPeriodEnd: true,
    currentPeriodEnd: now + 30 * 86400,
  });
});

test('validates terminal status without accidentally granting active entitlement', () => {
  const result = verifyQrLifecycleSnapshot(candidate, {
    ...sub, status: 'canceled', current_period_end: null,
  }, opts);
  assert.equal(result?.status, 'inactive');
  assert.equal(result?.currentPeriodEnd, null);
  for (const status of ['past_due', 'unpaid', 'incomplete_expired']) {
    assert.equal(verifyQrLifecycleSnapshot(candidate, {
      ...sub, status,
    }, opts)?.status, 'inactive');
  }
});

test('refuses a different user, farm, customer, price, or payment interval', () => {
  const rejects = [
    { ...sub, customer: 'cus_Attacker123' },
    { ...sub, livemode: true },
    { ...sub, metadata: { ...metadata, farm_id: 'farm-b' } },
    { ...sub, metadata: { ...metadata, user_id: '22222222-2222-4222-8222-222222222222' } },
    { ...sub, items: { ...sub.items, has_more: true } },
    { ...sub, items: { has_more: false, data: [] } },
    { ...sub, items: { has_more: false, data: [{
      quantity: 1, price: { ...sub.items.data[0].price, unit_amount: 1 },
    }] } },
    { ...sub, items: { has_more: false, data: [{
      quantity: 1, price: { ...sub.items.data[0].price,
        recurring: { interval: 'year', interval_count: 1 } },
    }] } },
    { ...sub, current_period_end: now - 1 },
  ];
  for (const row of rejects) assert.equal(verifyQrLifecycleSnapshot(candidate, row, opts), null);
  assert.equal(verifyQrLifecycleSnapshot(candidate, sub, {
    ...opts, owner: { ...opts.owner, farmId: 'farm-b' },
  }), null);
  assert.equal(verifyQrLifecycleSnapshot(candidate, sub, {
    ...opts, owner: { ...opts.owner, plan: 'free' },
  }), null);
});

test('deleted notifications do not establish entitlement by themselves', () => {
  const deleted: QrLifecycleEventCandidate = {
    ...candidate, eventType: 'customer.subscription.deleted', status: 'canceled',
    currentPeriodEnd: null,
  };
  assert.equal(verifyQrLifecycleSnapshot(deleted, { ...sub, status: 'canceled',
    current_period_end: null }, opts)?.status, 'inactive');
  assert.equal(verifyQrLifecycleSnapshot(deleted, { ...sub, status: 'active' }, opts)?.status, 'active');
  // A caller must then handle state discrepancies without blindly replaying old events.
});
