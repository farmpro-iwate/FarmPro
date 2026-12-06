import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import type { Server } from 'node:http';
import type { FarmProUser, AuthUser } from '../authStore';

// Use only isolated fictional accounts and a disposable file store.
const previousDataDir = process.env.FARMPRO_DATA_DIR;
const previousEnv = process.env.NODE_ENV;
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-paid-push-test-'));
process.env.FARMPRO_DATA_DIR = root;
process.env.NODE_ENV = 'test';
const { pushNotificationsRouter, getSubscribedFarmIds } = await import('./pushNotifications');

const users: FarmProUser[] = (['free', 'standard', 'pro'] as const).map((plan) => ({
  id: `user-${plan}`, farmId: `farm-${plan}`,
  farmName: 'Fixture', name: 'Fixture', email: `${plan}@example.invalid`,
  role: 'owner', active: true, plan, passwordSalt: 'fixture-salt', passwordHash: 'fixture-hash',
}));
async function saveUsers() {
  await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(users), 'utf8');
}
await saveUsers();
let actor: FarmProUser = users[0];
const app = express();
app.use(express.json());
app.use('/api/push-notifications', (_req, res, next) => {
  const { passwordSalt: _salt, passwordHash: _hash, ...user } = actor;
  res.locals.authUser = { ...user, plan: actor.plan || 'free' } satisfies AuthUser;
  next();
}, pushNotificationsRouter);
const server: Server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;

async function request(route: string, body: object) {
  return fetch(`${origin}/api/push-notifications${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}
const subscription = { endpoint: 'https://example.invalid/subscriptions/fixture', keys: { p256dh: 'fake-public-key', auth: 'fake-auth-key' } };

test('Free cannot subscribe, while Standard/Pro can, and downgrade disables stored subscriptions', async () => {
  actor = users[0];
  const rejected = await request('/subscribe', subscription);
  assert.equal(rejected.status, 403);
  assert.equal((await getSubscribedFarmIds()).length, 0);

  actor = users[1];
  const registered = await request('/subscribe', subscription);
  assert.equal(registered.status, 200);
  assert.deepEqual(await getSubscribedFarmIds(), ['farm-standard']);

  users[1].plan = 'free';
  await saveUsers();
  assert.deepEqual(await getSubscribedFarmIds(), [], 'downgraded farm must be excluded without deleting its subscription');
  actor = users[1];
  const rejectedTest = await request('/test', {});
  assert.equal(rejectedTest.status, 403);

  actor = users[2];
  const proSubscription = { ...subscription, endpoint: 'https://example.invalid/subscriptions/pro-fixture' };
  assert.equal((await request('/subscribe', proSubscription)).status, 200);
  assert.deepEqual(await getSubscribedFarmIds(), ['farm-pro']);

  users[2].active = false;
  await saveUsers();
  assert.deepEqual(await getSubscribedFarmIds(), [], 'inactive accounts must not receive alerts');
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await fs.rm(root, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDataDir;
  if (previousEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousEnv;
});
