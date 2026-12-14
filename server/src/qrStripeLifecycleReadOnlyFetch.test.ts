import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchVerifiedQrLifecycleSnapshot } from './qrStripeLifecycleReadOnlyFetch';
import type { QrLifecycleEventCandidate } from './qrStripeLifecycleCandidate';

const now = 1797100000;
const userId = '11111111-1111-4111-8111-111111111111';
const candidate: QrLifecycleEventCandidate = {
  kind: 'qr-lifecycle-candidate',
  eventId: 'evt_QrFetch123', eventCreated: now,
  eventType: 'customer.subscription.updated',
  subscriptionId: 'sub_QrFetch123', customerId: 'cus_QrFetch123',
  userId, farmId: 'farm-a', period: 'monthly',
  status: 'active', cancelAtPeriodEnd: false,
  currentPeriodEnd: now + 2592000, livemode: false,
};
const metadata = {
  farmpro_product: 'qr_management', farmpro_product_version: '1',
  farm_id: candidate.farmId, user_id: userId, billing_period: 'monthly',
};
const subscription = {
  id: candidate.subscriptionId, customer: candidate.customerId, livemode: false,
  status: 'active', currency: 'jpy', collection_method: 'charge_automatically',
  cancel_at_period_end: true, current_period_end: now + 2592000, metadata,
  items: { has_more: false, data: [{
    quantity: 1, price: {
      id: 'price_QrMonthly123', currency: 'jpy', unit_amount: 880,
      billing_scheme: 'per_unit', type: 'recurring',
      recurring: { interval: 'month', interval_count: 1 },
    },
  }] },
};

test('Stripe QR lifecycle fetch reads a current verified subscription without writing records', async () => {
  const originalDataDir = process.env.FARMPRO_DATA_DIR;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-qr-lifecycle-fetch-'));
  try {
    process.env.FARMPRO_DATA_DIR = root;
    const users = [{
      id: userId, farmId: 'farm-a', farmName: 'テスト農場', name: '代表',
      email: 'qr-test@example.invalid', passwordSalt: 'fixture', passwordHash: 'fixture',
      role: 'owner', active: true, plan: 'standard',
    }];
    await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(users));
    const calls: string[] = [];
    let currentSubscription: Record<string, unknown> = subscription;
    const transport: typeof fetch = async (url, init) => {
      const address = String(url);
      calls.push(address);
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'error');
      assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer sk_test_QrFixture123');
      return new Response(JSON.stringify(currentSubscription), { status: 200 });
    };
    const verify = () => fetchVerifiedQrLifecycleSnapshot(candidate, {
      expectedMonthlyPriceId: 'price_QrMonthly123',
      key: 'sk_test_QrFixture123', transport, nowSeconds: now,
    });
    const active = await verify();
    assert.equal(active?.status, 'active');
    assert.equal(active?.cancelAtPeriodEnd, true);
    assert.equal(active?.farmId, 'farm-a');
    assert.deepEqual(calls, [
      'https://api.stripe.com/v1/subscriptions/sub_QrFetch123?expand%5B%5D=items.data.price',
    ]);
    currentSubscription = { ...subscription, status: 'canceled', current_period_end: null };
    assert.equal((await verify())?.status, 'inactive');
    currentSubscription = { ...subscription, customer: 'cus_Other123' };
    assert.equal(await verify(), null);
    currentSubscription = { ...subscription, items: { has_more: false, data: [{
      quantity: 1, price: { ...subscription.items.data[0].price, unit_amount: 1 },
    }] } };
    assert.equal(await verify(), null);
    currentSubscription = subscription;

    const readCount = calls.length;
    users[0].farmId = 'farm-b';
    await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(users));
    assert.equal(await verify(), null);
    assert.equal(calls.length, readCount, 'farm mismatch must block Stripe request');
    assert.equal(await fetchVerifiedQrLifecycleSnapshot(candidate, {
      expectedMonthlyPriceId: 'price_QrMonthly123',
      key: 'sk_live_QrFixture123', transport, nowSeconds: now,
    }), null);
    assert.equal(calls.length, readCount);
    await assert.rejects(fs.stat(path.join(root, 'farms', 'farm-a', 'qr-addon-contract.json')));
  } finally {
    if (originalDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
    else process.env.FARMPRO_DATA_DIR = originalDataDir;
    await fs.rm(root, { recursive: true, force: true });
  }
});
