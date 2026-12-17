import assert from 'node:assert/strict';
import test from 'node:test';
import { transitionQrSubscription, qrIsUsable, type QrContractState, type QrSubscriptionUpdate } from './qrSubscriptionLifecycle';
import type { VerifiedQrSubscription } from './qrStripeSubscriptionVerification';

const now = 1797100000;
const verified: VerifiedQrSubscription = {
  subscriptionId: 'sub_QrLifecycle123',
  customerId: 'cus_QrLifecycle123',
  farmId: 'farm-test',
  userId: '11111111-1111-4111-8111-111111111111',
  period: 'monthly',
  currentPeriodEnd: now + 30 * 86400,
};
const base: QrSubscriptionUpdate = {
  eventId: 'evt_QrCreated123',
  eventCreated: now,
  subscriptionId: verified.subscriptionId,
  customerId: verified.customerId,
  farmId: verified.farmId,
  userId: verified.userId,
  status: 'active',
  cancelAtPeriodEnd: false,
  periodEnd: verified.currentPeriodEnd,
  livemode: false,
};

test('active contract may remain valid through paid period after cancellation is scheduled', () => {
  const initial = transitionQrSubscription(null, base, verified, now);
  assert(initial && qrIsUsable(initial, now * 1000));
  const scheduled = transitionQrSubscription(initial, {
    ...base, eventId: 'evt_QrCancelPending123', eventCreated: now + 10,
    cancelAtPeriodEnd: true,
  }, verified, now + 10);
  assert(scheduled && scheduled.status === 'active' && scheduled.endsAtPeriodEnd);
  assert.equal(qrIsUsable(scheduled, (verified.currentPeriodEnd - 1) * 1000), true);
  assert.equal(qrIsUsable(scheduled, verified.currentPeriodEnd * 1000), false);
});

test('unpaid, past due and canceled contracts immediately deny QR access', () => {
  const initial = transitionQrSubscription(null, base, verified, now);
  assert(initial);
  for (const status of ['unpaid', 'past_due', 'canceled', 'incomplete_expired']) {
    const next = transitionQrSubscription(initial, {
      ...base, status, eventId: 'evt_QrStop123', eventCreated: now + 1,
    }, verified, now + 1);
    assert(next && next.status === 'inactive' && !qrIsUsable(next, now * 1000));
  }
});

test('duplicate event is idempotent and stale events do not restore old access', () => {
  const initial = transitionQrSubscription(null, base, verified, now);
  assert(initial);
  assert.deepEqual(transitionQrSubscription(initial, base, verified, now), initial);
  const stopped = transitionQrSubscription(initial, {
    ...base, eventId: 'evt_QrStop234', eventCreated: now + 20, status: 'unpaid',
  }, verified, now + 20);
  assert(stopped);
  const old = transitionQrSubscription(stopped, {
    ...base, eventId: 'evt_QrOld234', eventCreated: now + 19,
  }, verified, now + 21);
  assert.equal(old, null);
  assert.equal(transitionQrSubscription(stopped, {
    ...base, eventId: 'evt_QrSameSecond234', eventCreated: now + 20,
  }, verified, now + 21), null);
});

test('rejects another farm, account, customer, subscription or invalid period', () => {
  const variations: QrSubscriptionUpdate[] = [
    { ...base, farmId: 'other-farm' },
    { ...base, userId: '22222222-2222-4222-8222-222222222222' },
    { ...base, customerId: 'cus_Another123' },
    { ...base, subscriptionId: 'sub_Another123' },
    { ...base, periodEnd: now + 371 * 86400 },
    { ...base, eventId: '../fake' },
  ];
  for (const input of variations) {
    assert.equal(transitionQrSubscription(null, input, verified, now), null);
  }
  const existing = transitionQrSubscription(null, base, verified, now) as QrContractState;
  assert.equal(transitionQrSubscription({ ...existing, farmId: 'another-farm' }, base, verified, now), null);
});


test('canceled subscription with unknown Stripe period end is inactive and not usable', () => {
  const stopped = transitionQrSubscription(null, {
    ...base, eventId: 'evt_QrNoEnd123', status: 'canceled', periodEnd: null,
  }, { ...verified, currentPeriodEnd: null }, now);
  assert.equal(stopped?.status, 'inactive');
  assert.equal(stopped?.expiresAt, null);
  assert.equal(qrIsUsable(stopped ?? null, now * 1000), false);
  assert.equal(transitionQrSubscription(null, {
    ...base, eventId: 'evt_QrInvalidActive123', status: 'active', periodEnd: null,
  }, { ...verified, currentPeriodEnd: null }, now), null);
});
