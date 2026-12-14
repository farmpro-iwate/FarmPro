import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { stripeWebhookHandler, getActiveSubscriptionSummary } from './stripeWebhook';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SUB_ID = 'sub_monthly_regression_fixture';
const SECRET = 'whsec_monthly_regression';
let root: string;
let savedDir: string | undefined;
let savedSecret: string | undefined;

async function read(name: string) {
  return JSON.parse(await fs.readFile(path.join(root, name), 'utf8'));
}
async function sendEvent(type: string, object: Record<string, unknown>, eventId: string, expectedStatus = 200) {
  const body = Buffer.from(JSON.stringify({ id: eventId, type, data: { object } }));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${body.toString('utf8')}`).digest('hex');
  let status = 200;
  let payload: unknown = null;
  const req = {
    body,
    header: (name: string) => name === 'stripe-signature' ? `t=${timestamp},v1=${signature}` : '',
  } as unknown as Request;
  const res = {
    status: (value: number) => { status = value; return res; },
    json: (value: unknown) => { payload = value; return res; },
  } as unknown as Response;
  await stripeWebhookHandler(req, res);
  assert.equal(status, expectedStatus, JSON.stringify(payload));
}

beforeEach(async () => {
  savedDir = process.env.FARMPRO_DATA_DIR;
  savedSecret = process.env.STRIPE_WEBHOOK_SECRET;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-stripe-lifecycle-'));
  process.env.FARMPRO_DATA_DIR = root;
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  await fs.writeFile(path.join(root, 'users.json'), JSON.stringify([{
    id: USER_ID, farmId: 'farm-paid-regression', farmName: 'テスト農場',
    name: 'テスト', email: 'paid-fixture@example.invalid', passwordSalt: 'test', passwordHash: 'test',
    role: 'owner', active: true, plan: 'free',
  }]));
  await fs.mkdir(path.join(root, 'farms', 'farm-paid-regression'), { recursive: true });
  await fs.writeFile(path.join(root, 'farms', 'farm-paid-regression', 'cattle.json'), JSON.stringify([{ id: 'cow-retained' }]));
});
afterEach(async () => {
  if (savedDir === undefined) delete process.env.FARMPRO_DATA_DIR; else process.env.FARMPRO_DATA_DIR = savedDir;
  if (savedSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = savedSecret;
  await fs.rm(root, { recursive: true, force: true });
});

test('monthly renewal and cancel-at-period-end preserve Standard until the contract ends, retaining farm records', async () => {
  const farmPath = path.join(root, 'farms', 'farm-paid-regression', 'cattle.json');
  const originalData = await fs.readFile(farmPath, 'utf8');
  const checkout = {
    client_reference_id: USER_ID, currency: 'jpy', amount_total: 2750, subscription: SUB_ID,
  };
  await sendEvent('checkout.session.completed', checkout, 'evt_monthly_checkout');
  assert.equal((await read('users.json'))[0].plan, 'standard');
  assert.deepEqual(await getActiveSubscriptionSummary(USER_ID), {
    plan: 'standard', billing: 'monthly', status: 'active',
  });

  await sendEvent('invoice.paid', { subscription: SUB_ID }, 'evt_monthly_invoice_paid');
  await sendEvent('customer.subscription.updated', {
    id: SUB_ID, status: 'active', cancel_at_period_end: true,
  }, 'evt_monthly_cancel_scheduled');
  assert.equal((await read('users.json'))[0].plan, 'standard');
  assert.equal((await getActiveSubscriptionSummary(USER_ID))?.status, 'active');
  assert.equal(await fs.readFile(farmPath, 'utf8'), originalData);

  await sendEvent('customer.subscription.deleted', { id: SUB_ID }, 'evt_monthly_expired');
  assert.equal((await read('users.json'))[0].plan, 'free');
  assert.equal(await getActiveSubscriptionSummary(USER_ID), null);
  assert.equal(await fs.readFile(farmPath, 'utf8'), originalData);
});

test('QR add-on checkout remains unfulfilled and never changes an existing base plan', async () => {
  const farmPath = path.join(root, 'farms', 'farm-paid-regression', 'cattle.json');
  const original = await fs.readFile(farmPath, 'utf8');
  const checkout = {
    client_reference_id: USER_ID, currency: 'jpy', amount_total: 2750,
    subscription: 'sub_QrCheckoutFixture',
    metadata: { farmpro_product: 'qr_management', farmpro_product_version: '1',
      billing_period: 'monthly', farm_id: 'farm-paid-regression', user_id: USER_ID },
  };
  // Deliberately use a known base-plan amount. Product metadata must win.
  await sendEvent('checkout.session.completed', checkout, 'evt_qr_held_for_review', 500);
  assert.equal((await read('users.json'))[0].plan, 'free');
  assert.equal(await getActiveSubscriptionSummary(USER_ID), null);
  assert.equal(await fs.readFile(farmPath, 'utf8'), original);
  const eventsPath = path.join(root, 'stripeWebhookEvents.json');
  const events = await fs.readFile(eventsPath, 'utf8').then(JSON.parse).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }) as Array<{ id: string }>;
  assert.equal(events.some(row => row.id === 'evt_qr_held_for_review'), false);
  // Stripe retry must not silently activate a base subscription.
  await sendEvent('checkout.session.completed', checkout, 'evt_qr_held_for_review', 500);
  assert.equal((await read('users.json'))[0].plan, 'free');
});

test('QR subscription lifecycle notifications are retained for retry, never marked processed', async () => {
  const farmPath = path.join(root, 'farms', 'farm-paid-regression', 'cattle.json');
  const original = await fs.readFile(farmPath, 'utf8');
  const subscription = {
    id: 'sub_QrLifecycleFixture', status: 'active', cancel_at_period_end: true,
    metadata: { farmpro_product: 'qr_management', farmpro_product_version: '1',
      farm_id: 'farm-paid-regression', user_id: USER_ID, billing_period: 'monthly' },
  };
  for (const [type, suffix] of [
    ['customer.subscription.created', 'created'],
    ['customer.subscription.updated', 'updated'],
    ['customer.subscription.deleted', 'deleted'],
  ]) {
    const id = 'evt_qr_lifecycle_' + suffix;
    await sendEvent(type, subscription, id, 500);
    const events = await fs.readFile(path.join(root, 'stripeWebhookEvents.json'), 'utf8')
      .then(JSON.parse).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }) as Array<{ id: string }>;
    assert.equal(events.some(row => row.id === id), false);
  }
  assert.equal((await read('users.json'))[0].plan, 'free');
  assert.equal(await getActiveSubscriptionSummary(USER_ID), null);
  assert.equal(await fs.readFile(farmPath, 'utf8'), original);
});
