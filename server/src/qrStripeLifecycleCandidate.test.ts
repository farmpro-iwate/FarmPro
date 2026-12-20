import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyQrLifecycleEvent } from './qrStripeLifecycleCandidate';

const userId = '11111111-1111-4111-8111-111111111111';
const subscription = {
  id: 'sub_QrLifecycle123',
  customer: 'cus_QrLifecycle123',
  status: 'active',
  cancel_at_period_end: true,
  current_period_end: 1799700000,
  livemode: false,
  metadata: {
    farmpro_product: 'qr_management',
    farmpro_product_version: '1',
    farm_id: 'farm-qr-a',
    user_id: userId,
    billing_period: 'monthly',
  },
};
const event = {
  id: 'evt_QrUpdate123',
  type: 'customer.subscription.updated',
  created: 1797100000,
  livemode: false,
  data: { object: subscription },
};

test('identifies QR subscription updates without authorizing entitlement', () => {
  assert.deepEqual(classifyQrLifecycleEvent(event), {
    kind: 'qr-lifecycle-candidate',
    eventId: event.id, eventCreated: event.created, eventType: event.type,
    subscriptionId: subscription.id, customerId: subscription.customer,
    farmId: 'farm-qr-a', userId, period: 'monthly',
    status: 'active', cancelAtPeriodEnd: true,
    currentPeriodEnd: subscription.current_period_end, livemode: false,
  });
});

test('recognizes a deleted notification without requiring a future period', () => {
  const deleted = { ...event, type: 'customer.subscription.deleted',
    data: { object: { ...subscription, status: 'canceled',
      current_period_end: null } } };
  const result = classifyQrLifecycleEvent(deleted);
  assert.equal(result?.eventType, 'customer.subscription.deleted');
  assert.equal(result?.currentPeriodEnd, null);
  assert.equal(result?.status, 'canceled');
});

test('fails closed for unrelated or inconsistent webhook bodies', () => {
  const cases = [
    null, {},
    { ...event, type: 'invoice.paid' },
    { ...event, id: '../event' },
    { ...event, created: -1 },
    { ...event, livemode: true },
    { ...event, data: { object: { ...subscription, id: 'wrong' } } },
    { ...event, data: { object: { ...subscription, customer: 'wrong' } } },
    { ...event, data: { object: { ...subscription, cancel_at_period_end: 'true' } } },
    { ...event, data: { object: { ...subscription, status: 'not-real' } } },
    { ...event, data: { object: { ...subscription, current_period_end: 'bad' } } },
    { ...event, data: { object: { ...subscription, metadata: {} } } },
    { ...event, data: { object: { ...subscription, metadata: {
      ...subscription.metadata, farm_id: '../other' } } } },
    { ...event, data: { object: { ...subscription, metadata: {
      ...subscription.metadata, user_id: 'another' } } } },
    { ...event, data: { object: { ...subscription, metadata: {
      ...subscription.metadata, billing_period: 'weekly' } } } },
  ];
  for (const candidate of cases) assert.equal(classifyQrLifecycleEvent(candidate), null);
});

test('never treats the lifecycle notification as an active checkout', () => {
  assert.equal(classifyQrLifecycleEvent({ ...event, type: 'checkout.session.completed' }), null);
  assert.equal(classifyQrLifecycleEvent({ ...event, data: { object: {
    ...subscription, metadata: { ...subscription.metadata,
      farmpro_product: 'standard' } } } }), null);
});
