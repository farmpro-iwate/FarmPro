import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVerifiedQrLedgerUpdate } from './qrVerifiedLifecycleUpdateAdapter';
import type { QrLifecycleEventCandidate } from './qrStripeLifecycleCandidate';
import type { VerifiedQrLifecycleSnapshot } from './qrStripeLifecycleSnapshot';

const now = 1797100000;
const candidate: QrLifecycleEventCandidate = {
  kind: 'qr-lifecycle-candidate',
  eventId: 'evt_QrAdapter123', eventCreated: now,
  eventType: 'customer.subscription.updated',
  subscriptionId: 'sub_QrAdapter123', customerId: 'cus_QrAdapter123',
  userId: '11111111-1111-4111-8111-111111111111',
  farmId: 'farm-qr-a', period: 'monthly', status: 'active',
  cancelAtPeriodEnd: false, currentPeriodEnd: now + 2592000,
  livemode: false,
};
const verified: VerifiedQrLifecycleSnapshot = {
  subscriptionId: candidate.subscriptionId,
  customerId: candidate.customerId,
  userId: candidate.userId, farmId: candidate.farmId,
  period: 'monthly', status: 'active', cancelAtPeriodEnd: true,
  currentPeriodEnd: now + 2592000, livemode: false,
};

test('uses current Stripe snapshot, not stale event flags', () => {
  assert.deepEqual(buildVerifiedQrLedgerUpdate(candidate, verified, now), {
    eventId: candidate.eventId, eventCreated: now,
    subscriptionId: candidate.subscriptionId, customerId: candidate.customerId,
    userId: candidate.userId, farmId: candidate.farmId,
    status: 'active', cancelAtPeriodEnd: true,
    periodEnd: now + 2592000, livemode: false,
  });
});

test('maps terminal verified Stripe status to an inactive reducer update', () => {
  const inactive = buildVerifiedQrLedgerUpdate(candidate, {
    ...verified, status: 'inactive', cancelAtPeriodEnd: false,
  }, now);
  assert.equal(inactive?.status, 'canceled');
});

test('never guesses an expiration when Stripe terminal snapshot lacks one', () => {
  const update = buildVerifiedQrLedgerUpdate(candidate, {
    ...verified, status: 'inactive', currentPeriodEnd: null,
  }, now);
  assert.equal(update?.status, 'canceled');
  assert.equal(update?.periodEnd, null);
  assert.equal(buildVerifiedQrLedgerUpdate(candidate, {
    ...verified, status: 'active', currentPeriodEnd: null,
  }, now), null);
});

test('rejects different farms, owners, customers, mode or subscription', () => {
  for (const broken of [
    { ...verified, farmId: 'farm-b' },
    { ...verified, userId: '22222222-2222-4222-8222-222222222222' },
    { ...verified, customerId: 'cus_Other123' },
    { ...verified, subscriptionId: 'sub_Other123' },
    { ...verified, period: 'yearly' as const },
    { ...verified, livemode: true },
    { ...verified, currentPeriodEnd: now + 400 * 86400 },
  ]) assert.equal(buildVerifiedQrLedgerUpdate(candidate, broken, now), null);
});

test('rejects stale deletion signal when Stripe snapshot still says active', () => {
  assert.equal(buildVerifiedQrLedgerUpdate({
    ...candidate, eventType: 'customer.subscription.deleted',
    status: 'canceled',
  }, verified, now), null);
  assert.equal(buildVerifiedQrLedgerUpdate({
    ...candidate, eventType: 'customer.subscription.deleted',
    status: 'canceled',
  }, { ...verified, status: 'inactive' }, now)?.status, 'canceled');
});
