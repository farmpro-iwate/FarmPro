import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { createPasswordHash, createToken, type AuthUser, type FarmProUser } from '../authStore';
import { requireAuth } from '../authMiddleware';

const routes = { 'feed-inventory': 'feedInventory.json', feedings: 'feedings.json',
  'feeding-guide': 'feedingGuide.json', 'feeding-alert-actions': 'feedingAlertActions.json',
  calvings: 'calvings.json', sales: 'sales.json', expenses: 'expenses.json' };
const beforeCwd = process.cwd();
const keys = ['FARMPRO_DATA_DIR', 'FARMPRO_AUTH_SECRET', 'NODE_ENV'] as const;
const beforeEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const original = JSON.stringify([{ id: 'unowned-fixture', memo: 'must remain unchanged' }]);
const marker = 'unowned-fixture';
let root: string, server: Server, origin: string, tokens: string[];

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-legacy-isolation-'));
  process.chdir(root);
  process.env.FARMPRO_DATA_DIR = path.join(root, 'runtime');
  process.env.FARMPRO_AUTH_SECRET = 'isolated-legacy-test-secret';
  process.env.NODE_ENV = 'test';
  await fs.mkdir(path.join(root, 'src/data'), { recursive: true });
  await fs.mkdir(path.join(root, 'runtime'), { recursive: true });
  for (const filename of [...Object.values(routes), 'calves.json']) await fs.writeFile(path.join(root, 'src/data', filename), original);
  const credentials = createPasswordHash('synthetic-password');
  const users: FarmProUser[] = ['farm-a', 'farm-b'].map((farmId, i) => ({ id: `owner-${i}`, farmId, farmName: 'Synthetic farm', name: 'Synthetic user', email: `owner-${i}@example.invalid`, role: 'owner', active: true, plan: 'standard', ...credentials }));
  await fs.writeFile(path.join(root, 'runtime/users.json'), JSON.stringify(users));
  tokens = users.map(user => createToken(user as AuthUser));
  const app = express(); app.use(express.json()); app.use('/api', requireAuth);
  app.use('/api/feed-inventory', (await import('./feedInventory')).feedInventoryRouter);
  app.use('/api/feedings', (await import('./feedings')).feedingsRouter);
  app.use('/api/feeding-guide', (await import('./feedingGuide')).feedingGuideRouter);
  app.use('/api/feeding-alert-actions', (await import('./feedingAlertActions')).feedingAlertActionsRouter);
  app.use('/api/calvings', (await import('./calvings')).calvingsRouter);
  app.use('/api/sales', (await import('./sales')).default);
  app.use('/api/expenses', (await import('./expenses')).default);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string'); origin = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  server?.closeAllConnections(); if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  try { for (const filename of [...Object.values(routes), 'calves.json']) assert.equal(await fs.readFile(path.join(root, 'src/data', filename), 'utf8'), original); }
  finally { process.chdir(beforeCwd); for (const key of keys) { if (beforeEnv[key] === undefined) delete process.env[key]; else process.env[key] = beforeEnv[key]; } if (root) await fs.rm(root, { recursive: true, force: true }); }
});
const call = (route: string, method: string, user: number) => fetch(origin + '/api/' + route, {
  method, headers: { 'Content-Type': 'application/json', ...(user < 0 ? {} : { Authorization: `Bearer ${tokens[user]}` }) },
  ...(['POST', 'PUT'].includes(method) ? { body: JSON.stringify({ id: marker, memo: 'must not change' }) } : {}),
});
for (const [route, file] of Object.entries(routes)) test(`${route}: both farms cannot read or modify an unowned legacy file; current sync stays available`, async () => {
  for (const user of [0, 1]) {
    for (const [suffix, method] of [['', 'GET'], ['', 'HEAD'], ['', 'POST'], [`/${marker}`, 'GET'], [`/${marker}`, 'PUT'], [`/${marker}`, 'DELETE']]) {
      const response = await call(route + suffix, method, user);
      assert.equal(response.status, 410, `${route} ${method} ${suffix}`);
      assert(!((await response.text()).includes(marker)));
    }
    const current = await call(route + '/record-sync', 'GET', user);
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), []);
  }
  assert.equal((await call(route, 'GET', -1)).status, 401);
  assert.equal(await fs.readFile(path.join(root, 'src/data', file), 'utf8'), original);
});
test('legacy derived views and calf registration cannot bypass isolation', async () => {
  for (const user of [0, 1]) {
    for (const [route, method] of [['feeding-guide/nearest/30','GET'], ['calvings/summary','GET'], [`calvings/${marker}/register-calf`, 'POST']]) {
      assert.equal((await call(route, method, user)).status, 410);
    }
    assert.equal((await call('expenses/settlement-adjustments','GET',user)).status, 200);
  }
});
