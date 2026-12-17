import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { recordVerifiedQrSubscription } from './qrContractLedger';
import type { VerifiedQrSubscription } from './qrStripeSubscriptionVerification';
import type { QrSubscriptionUpdate } from './qrSubscriptionLifecycle';

const now = 1797100000;
const verified: VerifiedQrSubscription = {
  subscriptionId: 'sub_LedgerFixture123',
  customerId: 'cus_LedgerFixture123',
  farmId: 'farm-ledger-a',
  userId: '11111111-1111-4111-8111-111111111111',
  period: 'monthly',
  currentPeriodEnd: now + 30 * 86400,
};
const initial: QrSubscriptionUpdate = {
  eventId: 'evt_LedgerStart123', eventCreated: now,
  subscriptionId: verified.subscriptionId, customerId: verified.customerId,
  farmId: verified.farmId, userId: verified.userId, status: 'active',
  cancelAtPeriodEnd: false, periodEnd: verified.currentPeriodEnd, livemode: false,
};

test('QR ledger writes once in correct farm and never touches cattle or base plan records', async () => {
  const saved = process.env.FARMPRO_DATA_DIR;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qr-ledger-'));
  try {
    process.env.FARMPRO_DATA_DIR = root;
    const farmDir = path.join(root, 'farms', verified.farmId);
    await fs.mkdir(farmDir, { recursive: true });
    await fs.writeFile(path.join(farmDir, 'cattle.json'), '[{"id":11,"name":"さくら"}]');
    await fs.writeFile(path.join(root, 'stripeSubscriptions.json'), '[{"id":"base-contract"}]');
    const put = (input: QrSubscriptionUpdate) =>
      runWithFarm(verified.farmId, () => recordVerifiedQrSubscription(input, verified, now));
    assert.equal(await put(initial), 'applied');
    assert.equal(await put(initial), 'duplicate');
    assert.equal(await put({ ...initial, eventCreated: now - 1, eventId: 'evt_Old123' }), 'rejected');
    const scheduled = {
      ...initial, eventId: 'evt_Scheduled123', eventCreated: now + 1,
      cancelAtPeriodEnd: true,
    };
    assert.equal(await put(scheduled), 'applied');
    let data = JSON.parse(await fs.readFile(path.join(farmDir, 'qr-addon-contract.json'), 'utf8'));
    assert.equal(data.status, 'active');
    assert.equal(data.qrLifecycle.endsAtPeriodEnd, true);
    assert.equal(data.qrLifecycle.lastEventId, scheduled.eventId);
    assert.equal(await put({ ...scheduled, eventId: 'evt_Unpaid123', eventCreated: now + 2, status: 'unpaid' }), 'applied');
    data = JSON.parse(await fs.readFile(path.join(farmDir, 'qr-addon-contract.json'), 'utf8'));
    assert.equal(data.status, 'inactive');
    assert.equal(data.qrLifecycle.status, 'inactive');
    assert.equal(await fs.readFile(path.join(farmDir, 'cattle.json'), 'utf8'), '[{"id":11,"name":"さくら"}]');
    assert.equal(await fs.readFile(path.join(root, 'stripeSubscriptions.json'), 'utf8'), '[{"id":"base-contract"}]');
    assert.equal(await runWithFarm('farm-ledger-b', () => recordVerifiedQrSubscription(initial, verified, now)), 'rejected');
    await assert.rejects(fs.stat(path.join(root, 'farms', 'farm-ledger-b', 'qr-addon-contract.json')));
  } finally {
    if (saved === undefined) delete process.env.FARMPRO_DATA_DIR;
    else process.env.FARMPRO_DATA_DIR = saved;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('QR ledger refuses overwriting an existing bank contract or another subscription', async () => {
  const saved = process.env.FARMPRO_DATA_DIR;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qr-bank-ledger-'));
  try {
    process.env.FARMPRO_DATA_DIR = root;
    const dir = path.join(root, 'farms', verified.farmId);
    await fs.mkdir(dir, { recursive: true });
    const existing = JSON.stringify({
      version: 1, farmId: verified.farmId, status: 'active', paymentSource: 'bank-confirmed',
      providerContractId: 'bank-Qr123', expiresAt: '2028-01-01T00:00:00.000Z',
    });
    const filename = path.join(dir, 'qr-addon-contract.json');
    await fs.writeFile(filename, existing);
    assert.equal(await runWithFarm(verified.farmId,
      () => recordVerifiedQrSubscription(initial, verified, now)), 'rejected');
    assert.equal(await fs.readFile(filename, 'utf8'), existing);
  } finally {
    if (saved === undefined) delete process.env.FARMPRO_DATA_DIR;
    else process.env.FARMPRO_DATA_DIR = saved;
    await fs.rm(root, { recursive: true, force: true });
  }
});


test('QR ledger stores verified canceled contract with unknown end date without granting QR access', async () => {
  const saved = process.env.FARMPRO_DATA_DIR;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qr-null-expiry-'));
  try {
    process.env.FARMPRO_DATA_DIR = root;
    const farmDir = path.join(root, 'farms', verified.farmId);
    const stopped = {
      ...initial, eventId: 'evt_QrTerminalNoDate123',
      status: 'canceled', periodEnd: null,
    };
    const terminalVerified = { ...verified, currentPeriodEnd: null };
    assert.equal(await runWithFarm(verified.farmId, () =>
      recordVerifiedQrSubscription(stopped, terminalVerified, now)), 'applied');
    const data = JSON.parse(await fs.readFile(path.join(farmDir, 'qr-addon-contract.json'), 'utf8'));
    assert.equal(data.status, 'inactive');
    assert.equal(data.expiresAt, null);
    assert.equal(data.qrLifecycle.expiresAt, null);
    assert.equal(await runWithFarm(verified.farmId, () =>
      recordVerifiedQrSubscription(stopped, terminalVerified, now)), 'duplicate');
  } finally {
    if (saved === undefined) delete process.env.FARMPRO_DATA_DIR;
    else process.env.FARMPRO_DATA_DIR = saved;
    await fs.rm(root, { recursive: true, force: true });
  }
});
