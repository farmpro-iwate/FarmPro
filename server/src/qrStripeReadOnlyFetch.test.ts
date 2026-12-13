import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchVerifiedQrStripeSubscription } from './qrStripeReadOnlyFetch';
import type { QrCheckoutCandidate } from './qrStripeCheckoutCandidate';

const now = 1797100000;
const userId = '11111111-1111-4111-8111-111111111111';
const candidate: QrCheckoutCandidate = {
  kind: 'qr-addon-checkout-candidate',
  userId, farmId: 'farm-stripe-a', subscriptionId: 'sub_QrVerify123',
  checkoutSessionId: 'cs_test_QrVerify123', expectedPriceId: 'price_QrMonthly123',
  period: 'monthly', livemode: false,
};
const metadata = {
  farmpro_product: 'qr_management', farmpro_product_version: '1',
  farm_id: candidate.farmId, user_id: userId, billing_period: 'monthly',
};
const session = {
  id: candidate.checkoutSessionId, subscription: candidate.subscriptionId,
  customer: 'cus_QrBuyer123', client_reference_id: userId,
  livemode: false, mode: 'subscription', payment_status: 'paid', currency: 'jpy', metadata,
};
const subscription = {
  id: candidate.subscriptionId, customer: session.customer, livemode: false,
  status: 'active', currency: 'jpy', collection_method: 'charge_automatically',
  cancel_at_period_end: false, current_period_end: now + 30 * 86400, metadata,
  items: { has_more: false, data: [{
    quantity: 1, price: {
      id: candidate.expectedPriceId, active: true, currency: 'jpy',
      unit_amount: 880, billing_scheme: 'per_unit', type: 'recurring',
      recurring: { interval: 'month', interval_count: 1 },
    },
  }] },
};

test('read-only Stripe preflight checks real account binding, customer, and exact price', async () => {
  const previous = process.env.FARMPRO_DATA_DIR;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qr-stripe-verify-'));
  try {
    process.env.FARMPRO_DATA_DIR = root;
    const users = [{
      id: userId, farmId: candidate.farmId, farmName: '農場A',
      name: '代表者', email: 'qr@example.invalid',
      passwordSalt: 'fixture', passwordHash: 'fixture',
      role: 'owner', plan: 'standard', active: true,
    }];
    await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(users));
    const reads: string[] = [];
    let currentSession: Record<string, unknown> = session;
    let currentSubscription: Record<string, unknown> = subscription;
    const transport: typeof fetch = async (url, init) => {
      const address = String(url);
      assert.equal(init?.method, 'GET');
      assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer sk_test_Test123');
      assert.equal(init?.redirect, 'error');
      reads.push(address);
      return new Response(JSON.stringify(address.includes('/checkout/sessions/')
        ? currentSession : currentSubscription), { status: 200 });
    };
    const verify = () => fetchVerifiedQrStripeSubscription(candidate, {
      key: 'sk_test_Test123', transport, nowSeconds: now,
    });
    const result = await verify();
    assert.equal(result?.farmId, candidate.farmId);
    assert.equal(result?.subscriptionId, candidate.subscriptionId);
    assert.equal(reads.length, 2);
    assert(reads.every(url => url.startsWith('https://api.stripe.com/v1/')));

    currentSession = { ...session, customer: 'cus_OtherCustomer' };
    assert.equal(await verify(), null);
    currentSession = session;
    currentSubscription = { ...subscription, items: {
      has_more: false, data: [{ ...subscription.items.data[0],
        price: { ...subscription.items.data[0].price, unit_amount: 1 } }],
    } };
    assert.equal(await verify(), null);
    currentSubscription = subscription;

    users[0].farmId = 'farm-other';
    await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(users));
    const before = reads.length;
    assert.equal(await verify(), null);
    assert.equal(reads.length, before, 'account mismatch must fail before Stripe access');
    assert.equal(await fetchVerifiedQrStripeSubscription(candidate, {
      key: 'sk_live_Test123', transport, nowSeconds: now,
    }), null);
    await assert.rejects(fs.stat(path.join(root, 'farms', candidate.farmId, 'qr-addon-contract.json')));
  } finally {
    if (previous === undefined) delete process.env.FARMPRO_DATA_DIR;
    else process.env.FARMPRO_DATA_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});
