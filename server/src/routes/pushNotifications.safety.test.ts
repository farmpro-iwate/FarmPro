import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import type { Server } from 'node:http';
import { runWithFarm } from '../farmContext';
import { dailyPushExpiry, dailyPushTTL, getSubscribedFarmIds, pushNotificationsRouter, pushDeliveryReceiptRouter, sendPushToFarm } from './pushNotifications';
import { collectFarmAlerts, jstPushDate, runAutomaticPushAlertCheck } from '../automaticPushAlerts';

const previousRoot = process.env.FARMPRO_DATA_DIR;
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-push-regression-'));
process.env.FARMPRO_DATA_DIR = root;
const makeUser = (id: string, farmId: string, plan: string) => ({
  id, farmId, plan, active: true, role: 'owner' as 'owner' | 'member',
  farmName: 'Fixture', name: 'Fixture', email: id + '@example.invalid',
  passwordSalt: 'fixture', passwordHash: 'fixture',
});
const free = makeUser('free-user', 'free-farm', 'free');
const standard = makeUser('standard-user', 'paid-farm', 'standard');
const pro = makeUser('pro-user', 'other-farm', 'pro');
const member = { ...makeUser('member-user', 'paid-farm', 'pro'), role: 'member' as const };
const users = [free, standard, pro, member];
// Fixture only: send paths in this suite inject a transport; no external calls.
const endpoint = (id: string) => 'https://fcm.googleapis.com/fcm/send/fixture-' + id;
const subscription = (user: typeof standard, id: string) => ({
  userId: user.id, farmId: user.farmId, endpoint: endpoint(id),
  keys: { p256dh: 'fixture-key', auth: 'fixture-auth' },
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  registrationVersion: 2 as number | undefined, registrationNonce: 'a'.repeat(64) as string | undefined,
});
const day = jstPushDate().date;
const morning = new Date(day + 'T06:00:00+09:00');
const payload = { title: 'Fixture', body: 'No real notification' };
async function save(file: string, value: unknown) {
  const target = path.join(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(value));
}
async function saveUsers(rows = users) { await save('users.json', rows); }
async function saveSubscriptions(rows: ReturnType<typeof subscription>[]) {
  await save('push-subscriptions.json', { subscriptions: rows });
}

let server: Server;
let origin: string;
before(async () => {
  const app = express();
  app.use('/receipt', express.json({ limit: '1kb' }), pushDeliveryReceiptRouter);
  app.use(express.json());
  app.use('/push', (req, res, next) => {
    // Fixture authentication only. The router must independently check live
    // entitlement, not trust the cached plan in this mock auth context.
    const user = users.find(row => row.id === req.header('x-fixture-user'));
    if (!user) { res.sendStatus(401); return; }
    res.locals.authUser = { ...user, plan: 'pro' };
    next();
  }, pushNotificationsRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  origin = 'http://127.0.0.1:' + address.port;
});
beforeEach(async () => {
  for (const file of await fs.readdir(root)) await fs.rm(path.join(root, file), { recursive: true, force: true });
  await saveUsers();
});
after(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  await fs.rm(root, { recursive: true, force: true });
  if (previousRoot === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousRoot;
});
async function request(user: typeof standard, route: string, body?: object) {
  return fetch(origin + '/push' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-fixture-user': user.id, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test('Free cannot obtain keys, subscribe or test despite a stale paid client plan', async () => {
  assert.equal((await request(free, '/vapid-public-key')).status, 403);
  assert.equal((await request(free, '/subscribe', subscription(free, 'free'))).status, 403);
  assert.equal((await request(free, '/test', { delaySeconds: 10 })).status, 403);
  assert.equal((await request(standard, '/subscribe', subscription(standard, 's'))).status, 200);
  assert.equal((await request(pro, '/subscribe', subscription(pro, 'p'))).status, 200);
  assert.deepEqual((await getSubscribedFarmIds()).sort(), ['other-farm', 'paid-farm']);
  await saveUsers([free, { ...standard, plan: 'free' }, pro, member]);
  assert.deepEqual(await getSubscribedFarmIds(), ['other-farm']);
  assert.equal((await request(standard, '/test', { delaySeconds: 10 })).status, 403);
  // Another account's registered device cannot be used for a test.
  assert.equal((await request(pro, '/test', { endpoint: endpoint('s'), delaySeconds: 10 })).status, 404);
});

test('Concurrent registrations keep all devices and one owner per endpoint', async () => {
  const responses = await Promise.all([
    request(standard, '/subscribe', subscription(standard, 's1')),
    request(pro, '/subscribe', subscription(pro, 'p1')),
    request(standard, '/subscribe', subscription(standard, 's2')),
  ]);
  assert(responses.every(r => r.status === 200));
  assert.equal((await request(pro, '/subscribe', subscription(pro, 's1'))).status, 200);
  const file = JSON.parse(await fs.readFile(path.join(root, 'push-subscriptions.json'), 'utf8'));
  assert.equal(file.subscriptions.length, 3);
  assert.equal(file.subscriptions.find((s: any) => s.endpoint === endpoint('s1')).farmId, pro.farmId);
});

test('The sender excludes free, inactive, withdrawn and wrong-farm subscriptions', async () => {
  await saveUsers([free, standard, { ...pro, active: false }, member]);
  await saveSubscriptions([
    subscription(free, 'free'), subscription(standard, 's'),
    { ...subscription(pro, 'inactive'), farmId: standard.farmId },
    { ...subscription(standard, 'wrong'), farmId: pro.farmId },
    subscription(member, 'closed'),
  ]);
  await save('account-withdrawals.json', { version: 1, operations: [{
    id: 'fixture-withdrawal', userId: member.id, farmId: 'old-farm',
    actorId: member.id, status: 'completed',
    startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:00Z',
  }] });
  const delivered: string[] = [];
  const transport = async (item: { endpoint: string }) => { delivered.push(item.endpoint); };
  assert.deepEqual(await getSubscribedFarmIds(), [standard.farmId]);
  await sendPushToFarm(standard.farmId, payload, { transport });
  assert.deepEqual(delivered, [endpoint('s')]);
  assert.equal((await sendPushToFarm(pro.farmId, payload, { transport })).missing, true);
});

test('Daily device reservation survives repeated and concurrent checks; retry only explicit rate limits', async () => {
  await saveSubscriptions([subscription(standard, 'ok'), subscription(standard, 'rate'), subscription(standard, 'uncertain')]);
  const attempts = new Map<string, number>();
  const transport = async (item: { endpoint: string }) => {
    const n = (attempts.get(item.endpoint) || 0) + 1;
    attempts.set(item.endpoint, n);
    if (item.endpoint === endpoint('rate') && n === 1) throw { statusCode: 429 };
    if (item.endpoint === endpoint('uncertain')) throw new Error('unknown delivery outcome');
  };
  const first = await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport });
  assert.equal(first.sent, 1);
  assert.equal(first.pending, true);
  const results = await Promise.all([
    sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport }),
    sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport }),
  ]);
  assert.equal(results.reduce((sum, row) => sum + row.sent, 0), 1);
  assert.equal(attempts.get(endpoint('ok')), 1);
  assert.equal(attempts.get(endpoint('rate')), 2);
  assert.equal(attempts.get(endpoint('uncertain')), 1);
  const state = JSON.parse(await fs.readFile(path.join(root, 'push-daily-attempts.json'), 'utf8'));
  assert.equal(state.keys.length, 3);
  assert.deepEqual(Object.values(state.outcomes).map((x: any) => x.status).sort(), ['provider_accepted', 'provider_accepted', 'unknown']);
  assert(Object.values(state.outcomes).every((x: any) => Number.isFinite(Date.parse(x.at))));
  assert(!JSON.stringify(state).includes('fcm.googleapis.com'));
});

test('Expired devices are removed without removing a concurrent replacement', async () => {
  await saveSubscriptions([subscription(standard, 'expired'), subscription(standard, 'replace')]);
  await sendPushToFarm(standard.farmId, payload, { transport: async item => {
    if (item.endpoint === endpoint('replace')) {
      assert.equal((await request(pro, '/subscribe', subscription(pro, 'replace'))).status, 200);
    }
    throw { statusCode: 410 };
  } });
  const file = JSON.parse(await fs.readFile(path.join(root, 'push-subscriptions.json'), 'utf8'));
  assert.deepEqual(file.subscriptions.map((row: any) => [row.endpoint, row.farmId]), [[endpoint('replace'), pro.farmId]]);
});

test('JST morning gate, legacy day receipt, corrupt farm isolation and one check per day', async () => {
  await saveSubscriptions([subscription(standard, 's'), subscription(pro, 'p')]);
  const schedule = [{ id: 1, title: '予定', targetName: 'private-fixture-name', dueDate: day, status: '未完了' }];
  await save('farms/paid-farm/schedules.json', schedule);
  await save('farms/other-farm/schedules.json', schedule);
  await fs.writeFile(path.join(root, 'farms/paid-farm/schedules.json'), '{invalid');
  const delivered: string[] = [];
  const transport = async (item: { endpoint: string }, message: string) => {
    assert(!message.includes('private-fixture-name'));
    delivered.push(item.endpoint);
  };
  assert.deepEqual(jstPushDate(new Date('2026-12-20T21:00:00Z')), { date: '2026-12-21', hour: 6 });
  assert.equal(jstPushDate(new Date('2026-12-20T15:00:00Z')).hour, 0);
  assert.deepEqual(await runAutomaticPushAlertCheck(false, new Date(morning.getTime() - 1000), transport), { skipped: 'before-6-jst' });
  await save('push-alert-delivery.json', { 'other-farm': day });
  await runAutomaticPushAlertCheck(false, morning, transport);
  assert.deepEqual(delivered, []);
  await save('farms/paid-farm/schedules.json', schedule);
  await Promise.all([
    runAutomaticPushAlertCheck(false, morning, transport),
    runAutomaticPushAlertCheck(false, morning, transport),
  ]);
  assert.deepEqual(delivered, [endpoint('s')]);
  await runAutomaticPushAlertCheck(true, morning, transport);
  assert.deepEqual(delivered, [endpoint('s')]);
});

test('Dated push alerts use the same seven-day overdue visibility as the app without editing records', async () => {
  const old = new Date(morning.getTime() - 8 * 86400000);
  const recent = new Date(morning.getTime() - 7 * 86400000);
  const rows = [
    { id: 1, title: '期限超過8日', dueDate: jstPushDate(old).date, status: '未完了' },
    { id: 2, title: '期限超過7日', dueDate: jstPushDate(recent).date, status: '未完了' },
  ];
  const vaccines = rows.map(row => ({ id: row.id, vaccineName: row.title, nextDueDate: row.dueDate, status: '未接種' }));
  await save('farms/paid-farm/schedules.json', rows);
  await save('farms/paid-farm/vaccines.json', vaccines);
  const alerts = await runWithFarm(standard.farmId, collectFarmAlerts);
  assert.deepEqual(alerts.map(row => row.id).sort(), ['schedule-2', 'vaccine-2']);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'farms/paid-farm/schedules.json'), 'utf8')), rows);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'farms/paid-farm/vaccines.json'), 'utf8')), vaccines);
});

test('Two real account subscriptions receive only their own 1/2 alert counts and registration binding', async () => {
  const s = await request(standard, '/subscribe', subscription(standard, 's'));
  const p = await request(pro, '/subscribe', subscription(pro, 'p'));
  assert.equal(s.status, 200);
  assert.equal(p.status, 200);
  const sb = (await s.json()).deliveryBinding;
  const pb = (await p.json()).deliveryBinding;
  assert.match(sb, /^[a-f0-9]{64}$/);
  assert.match(pb, /^[a-f0-9]{64}$/);
  assert.notEqual(sb, pb);
  assert.deepEqual(await (await request(standard, '/status', { endpoint: endpoint('s') })).json(),
    { subscribed: true, deliveryBinding: sb });
  assert.deepEqual(await (await request(standard, '/status', { endpoint: endpoint('p') })).json(),
    { subscribed: false });
  const schedule = (id: number) => ({ id, dueDate: day, status: '未完了' });
  await save('farms/paid-farm/schedules-sync.json', [schedule(1)]);
  await save('farms/other-farm/schedules-sync.json', [schedule(1), schedule(2)]);
  const delivered: Record<string, { title: string, deliveryBinding: string }> = {};
  assert.deepEqual(await runAutomaticPushAlertCheck(false, morning, async (item, raw) => {
    const data = JSON.parse(raw);
    delivered[item.endpoint] = { title: data.title, deliveryBinding: data.deliveryBinding };
    assert(!raw.includes(item.farmId));
  }), { notifiedFarms: 2 });
  assert.deepEqual(delivered, {
    [endpoint('s')]: { title: 'FarmPro アラート 1件', deliveryBinding: sb },
    [endpoint('p')]: { title: 'FarmPro アラート 2件', deliveryBinding: pb },
  });
  let repeat = 0;
  await runAutomaticPushAlertCheck(false, morning, async () => { repeat += 1; });
  assert.equal(repeat, 0);
  const changed = await request(pro, '/subscribe', subscription(pro, 's'));
  const cb = (await changed.json()).deliveryBinding;
  assert.notEqual(cb, sb);
  assert.notEqual(cb, pb);
  assert.deepEqual(await (await request(standard, '/status', { endpoint: endpoint('s') })).json(),
    { subscribed: false });
  let stale = 0;
  assert.equal((await sendPushToFarm(pro.farmId, payload, {
    endpoint: endpoint('s'), binding: sb, transport: async () => { stale += 1; },
  })).sent, 0);
  assert.equal(stale, 0);
});

test('Registration and test routes reject unsupported endpoints without storing or dispatching them', async () => {
  const good = subscription(standard, 'good');
  assert.equal((await request(standard, '/subscribe', good)).status, 200);
  const file = path.join(root, 'push-subscriptions.json');
  const before = await fs.readFile(file, 'utf8');
  for (const target of [
    'https://example.invalid/push/fixture',
    'https://127.0.0.1/private',
    'https://169.254.169.254/private',
    'https://web.push.apple.com.attacker.invalid/fixture',
    'https://fcm.googleapis.com@localhost/private',
    'https://fcm.googleapis.com:8443/fcm/send/fixture',
  ]) {
    assert.equal((await request(standard, '/subscribe', { ...good, endpoint: target })).status, 400);
    assert.equal((await request(standard, '/test', { endpoint: target })).status, 400);
  }
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('Previously saved unsupported destinations cannot be dispatched, even with a transport, and the owner can remove them', async () => {
  const legacy = { ...subscription(standard, 'legacy'), endpoint: 'https://example.invalid/push/legacy' };
  await saveSubscriptions([legacy, subscription(pro, 'good')]);
  const before = await fs.readFile(path.join(root, 'push-subscriptions.json'), 'utf8');
  assert.deepEqual(await getSubscribedFarmIds(), [pro.farmId]);
  assert.equal((await sendPushToFarm(standard.farmId, payload, {
    transport: async () => { assert.fail('unsupported endpoint must not be dispatched'); },
  })).missing, true);
  assert.equal((await request(standard, '/test', { endpoint: legacy.endpoint })).status, 400);
  assert.deepEqual(await (await request(standard, '/status', { endpoint: legacy.endpoint })).json(), { subscribed: false });
  assert.equal(await fs.readFile(path.join(root, 'push-subscriptions.json'), 'utf8'), before);
  assert.equal((await request(pro, '/unsubscribe', { endpoint: legacy.endpoint })).status, 200);
  assert.equal(await fs.readFile(path.join(root, 'push-subscriptions.json'), 'utf8'), before);
  assert.equal((await request(standard, '/unsubscribe', { endpoint: legacy.endpoint })).status, 200);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'push-subscriptions.json'), 'utf8')).subscriptions,
    [subscription(pro, 'good')]);
});

test('Legacy registrations remain intact and silent until a current-version per-device opt-in', async () => {
  const old = { ...subscription(standard, 'legacy-paid'), registrationVersion: undefined, registrationNonce: undefined };
  const invalid = { ...subscription(standard, 'invalid-binding'), registrationNonce: 'invalid' };
  const active = subscription(pro, 'active-paid');
  await saveSubscriptions([old, invalid, active]);
  const file = path.join(root, 'push-subscriptions.json');
  const before = await fs.readFile(file, 'utf8');
  assert.deepEqual(await getSubscribedFarmIds(), [pro.farmId]);
  assert.deepEqual(await (await request(standard, '/status', { endpoint: old.endpoint })).json(), { subscribed: false });
  let deliveries = 0;
  assert.equal((await sendPushToFarm(standard.farmId, payload, {
    transport: async () => { deliveries += 1; },
  })).sent, 0);
  assert.equal(deliveries, 0);
  assert.equal((await request(standard, '/test', { endpoint: old.endpoint })).status, 404);
  assert.equal((await request(standard, '/subscribe', old)).status, 409);
  assert.equal(await fs.readFile(file, 'utf8'), before);
  const renewed = await request(standard, '/subscribe', { ...old, registrationVersion: 2 });
  assert.equal(renewed.status, 200);
  const { deliveryBinding } = await renewed.json();
  assert.match(deliveryBinding, /^[a-f0-9]{64}$/);
  assert.deepEqual(await (await request(standard, '/status', { endpoint: old.endpoint })).json(), { subscribed: true, deliveryBinding });
  assert.equal((await sendPushToFarm(standard.farmId, payload, {
    transport: async item => { assert.equal(item.endpoint, old.endpoint); deliveries += 1; },
  })).sent, 1);
  assert.equal(deliveries, 1);
  assert.equal((await request(standard, '/unsubscribe', { endpoint: invalid.endpoint })).status, 200);
  assert.equal((await request(standard, '/unsubscribe', { endpoint: old.endpoint })).status, 200);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).subscriptions, [active]);
});

test('Daily notification TTL covers the remaining JST day; test notification keeps one hour', async () => {
  assert.equal(dailyPushTTL('2026-12-27', Date.parse('2026-12-27T06:00:00+09:00')), 64800);
  assert.equal(dailyPushTTL('2026-12-27', Date.parse('2026-12-27T06:03:40+09:00')), 64580);
  assert.equal(dailyPushTTL('2026-12-27', Date.parse('2026-12-27T23:59:59+09:00')), 1);
  assert.equal(dailyPushTTL('2026-12-27', Date.parse('2026-12-28T00:00:00+09:00')), 0);
  await saveSubscriptions([subscription(standard, 's')]);
  const observed: number[] = [];
  await sendPushToFarm(standard.farmId, payload, { transport: async (_item, raw, ttl) => {
    assert.equal(JSON.parse(raw).expiresAt, undefined);
    observed.push(ttl);
  } });
  assert.deepEqual(observed, [3600]);
  const before = dailyPushTTL(day);
  if (before > 1) {
    await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport: async (_item, raw, ttl) => {
      assert.equal(JSON.parse(raw).expiresAt, dailyPushExpiry(day));
      assert(ttl <= before && ttl >= before - 2);
      observed.push(ttl);
    } });
    assert.equal(observed.length, 2);
  }
  await sendPushToFarm(standard.farmId, payload, {
    deliveryDate: '2000-01-01', transport: async () => assert.fail('past day must never dispatch'),
  });
});

test('Daily receipts distinguish expired, rejected, rate limited and accepted; do not contain raw endpoints', async () => {
  await saveSubscriptions(['expired', 'rejected', 'rate', 'ok'].map(id => subscription(standard, id)));
  const result = await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport: async item => {
    if (item.endpoint === endpoint('expired')) throw { statusCode: 410 };
    if (item.endpoint === endpoint('rejected')) throw { statusCode: 403 };
    if (item.endpoint === endpoint('rate')) throw { statusCode: 429 };
  } });
  assert.equal(result.sent, 1);
  assert.equal(result.pending, true);
  const raw = await fs.readFile(path.join(root, 'push-daily-attempts.json'), 'utf8');
  const state = JSON.parse(raw);
  assert.equal(state.keys.length, 3);
  assert.deepEqual(Object.values(state.outcomes).map((x: any) => x.status).sort(),
    ['expired_subscription', 'provider_accepted', 'provider_rejected', 'rate_limited']);
  assert(!raw.includes('fcm.googleapis.com'));
  assert(!raw.includes(standard.farmId));
  assert(!raw.includes(standard.id));
});


test('Automatic delivery has high priority, a one-use worker receipt, and a bounded diagnostic history', async () => {
  const yesterday = jstPushDate(new Date(morning.getTime() - 86400000)).date;
  const oldKey = 'b'.repeat(64);
  await save('push-daily-attempts.json', { date: yesterday, keys: [oldKey], outcomes: {
    [oldKey]: { status: 'provider_accepted', at: yesterday + 'T00:00:00Z', receiptHash: 'c'.repeat(64) },
  } });
  await saveSubscriptions([subscription(standard, 's')]);
  let token = '';
  const report = (t: string, status: string) => fetch(origin + '/receipt', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: t, status }),
  });
  await sendPushToFarm(standard.farmId, payload, { transport: async (_item, raw, _ttl, urgency) => {
    assert.equal(JSON.parse(raw).receiptToken, undefined);
    assert.equal(urgency, 'normal');
  } });
  await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport: async (_item, raw, _ttl, urgency) => {
    assert.equal(urgency, 'high');
    token = JSON.parse(raw).receiptToken;
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal((await report(token, 'shown')).status, 204); // response may precede provider result
  } });
  const file = path.join(root, 'push-daily-attempts.json');
  const original = await fs.readFile(file, 'utf8');
  assert(!original.includes(token));
  const state = JSON.parse(original);
  const row = Object.values(state.outcomes)[0] as any;
  assert.equal(row.status, 'provider_accepted');
  assert.equal(row.worker.status, 'shown');
  assert.equal(state.history[0].date, yesterday);
  assert.equal(state.history[0].outcomes[oldKey].receiptHash, undefined);
  assert.equal((await report(token, 'show_failed')).status, 204);
  assert.equal((await report('a'.repeat(64), 'shown')).status, 204);
  assert.equal((await report(token, 'arbitrary')).status, 400);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  let deliveries = 0;
  await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport: async () => { deliveries += 1; } });
  assert.equal(deliveries, 0);
});

test('Daily operational log separates Apple acceptance and worker display; only 429 is retried', async () => {
  const apple = { ...subscription(standard, 'apple'), endpoint: 'https://web.push.apple.com/fixture-apple-private' };
  const google = subscription(standard, 'google');
  await saveSubscriptions([apple, google]);
  const log: string[] = [];
  const original = console.info;
  let appleCalls = 0, googleCalls = 0;
  try {
    console.info = (...args: unknown[]) => { if (args[0] === 'PUSH_DEVICE_DIAGNOSTIC:') log.push(String(args[1])); };
    const transport = async (item: any, raw: string) => {
      if (item.endpoint === apple.endpoint) {
        appleCalls += 1;
        const token = JSON.parse(raw).receiptToken;
        const receipt = await fetch(origin + '/receipt', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, status: 'shown' }),
        });
        assert.equal(receipt.status, 204);
      } else if (++googleCalls === 1) throw { statusCode: 429 };
    };
    assert.equal((await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport })).pending, true);
    await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport });
    await sendPushToFarm(standard.farmId, payload, { deliveryDate: day, transport });
    assert.equal(appleCalls, 1);
    assert.equal(googleCalls, 2);
    const last = JSON.parse(log.at(-1)!);
    assert.equal(last.targetRows, 2);
    assert.equal(last.reservationsRecorded, 3);
    assert.equal(last.providers.apple.delivery.provider_accepted, 1);
    assert.equal(last.providers.apple.worker.shown, 1);
    assert.equal(last.providers.google.delivery.provider_accepted, 1);
    assert.equal(last.providers.google.worker.not_reported, 1);
    assert(!log.join('').includes(apple.endpoint));
    assert(!log.join('').includes(standard.farmId));
    assert(!log.join('').includes('fixture-auth'));
  } finally { console.info = original; }
});
