import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { pushNotificationsRouter, sendPushToFarm, unsubscribePushForAccount } from './routes/pushNotifications';

const endpointA = 'https://fcm.googleapis.com/fcm/send/fixture-a';
const endpointB = 'https://fcm.googleapis.com/fcm/send/fixture-b';
const endpointC = 'https://fcm.googleapis.com/fcm/send/fixture-c';
const accountA = { userId: 'user-a', farmId: 'farm-a' };
const accountB = { userId: 'user-b', farmId: 'farm-b' };
const stamp = '2026-12-21T00:00:00.000Z';
function row(account: typeof accountA, endpoint: string) {
  return { ...account, endpoint, expirationTime: null, keys: { p256dh: 'fixture', auth: 'fixture' }, createdAt: stamp, updatedAt: stamp, registrationNonce: 'b'.repeat(64) };
}

test('unsubscribe is account/endpoint scoped, idempotent and prevents future sends', async () => {
  const old = process.env.FARMPRO_DATA_DIR;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-push-stop-'));
  process.env.FARMPRO_DATA_DIR = root;
  const file = path.join(root, 'push-subscriptions.json');
  const initial = [row(accountA, endpointA), row(accountA, endpointB), row(accountB, endpointC)];
  await fs.writeFile(file, JSON.stringify({ subscriptions: initial }));
  await fs.writeFile(path.join(root, 'users.json'), JSON.stringify([
    { id: accountA.userId, farmId: accountA.farmId, role: 'owner', plan: 'standard', active: true },
    { id: accountB.userId, farmId: accountB.farmId, role: 'owner', plan: 'pro', active: true },
  ]));
  const read = async () => JSON.parse(await fs.readFile(file, 'utf8')).subscriptions;
  try {
    await unsubscribePushForAccount(accountA, endpointC);
    assert.deepEqual(await read(), initial);
    await unsubscribePushForAccount(accountA, endpointA);
    await unsubscribePushForAccount(accountA, endpointA);
    assert.deepEqual(await read(), [initial[1], initial[2]]);
    const delivered: string[] = [];
    assert.equal((await sendPushToFarm(accountA.farmId, { title: 'test', body: 'test' }, {
      transport: async item => { delivered.push(item.endpoint); },
    })).sent, 1);
    assert.deepEqual(delivered, [endpointB]);
    assert.equal((await sendPushToFarm(accountA.farmId, { title: 'test', body: 'test' }, {
      endpoint: endpointA, transport: async () => { throw Error('must not send'); },
    })).sent, 0);
    // Same endpoint reassigned to a different account while old removal pending.
    await fs.writeFile(file, JSON.stringify({ subscriptions: [row(accountB, endpointA)] }));
    await unsubscribePushForAccount(accountA, endpointA);
    assert.deepEqual(await read(), [row(accountB, endpointA)]);

    // Route-level test: Free account may remove its own endpoint, but
    // cannot remove a different account's or send notifications.
    await fs.writeFile(path.join(root, 'users.json'), JSON.stringify([
      { id: accountA.userId, farmId: accountA.farmId, role: 'owner', plan: 'free', active: true },
      { id: accountB.userId, farmId: accountB.farmId, role: 'owner', plan: 'pro', active: true },
    ]));
    await fs.writeFile(file, JSON.stringify({ subscriptions: initial }));
    const app = express();
    app.use(express.json());
    app.use((_req, res, next) => {
      res.locals.authUser = { id: accountA.userId, farmId: accountA.farmId } as any;
      next();
    });
    app.use(pushNotificationsRouter);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const base = 'http://127.0.0.1:' + addr.port;
      const post = (p: string, endpoint: unknown) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }) });
      assert.equal((await post('/unsubscribe', 'invalid')).status, 400);
      assert.deepEqual(await (await post('/status', endpointA)).json(), { subscribed: false });
      assert.deepEqual(await (await post('/unsubscribe', endpointC)).json(), { unsubscribed: true });
      assert.deepEqual(await read(), initial);
      assert.deepEqual(await (await post('/unsubscribe', endpointA)).json(), { unsubscribed: true });
      assert.deepEqual(await read(), [initial[1], initial[2]]);
    } finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
  } finally {
    if (old === undefined) delete process.env.FARMPRO_DATA_DIR; else process.env.FARMPRO_DATA_DIR = old;
    await fs.rm(root, { recursive: true, force: true });
  }
});
