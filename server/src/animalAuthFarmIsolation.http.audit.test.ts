import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { once } from 'node:events';
import type { Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createToken, type AuthUser, type FarmProUser } from './authStore';
import { requireAuth } from './authMiddleware';
import { cattleRouter } from './routes/cattle';
import { calvesRouter } from './routes/calves';

/**
 * Issue #947: HTTP-level auth and farm isolation using the real requireAuth.
 * All records, users, tokens, paths and data are isolated fixtures.
 * Only GET endpoints are called. No app.ts, scheduled jobs or actual farms.
 */
const previous = {
  data: process.env.FARMPRO_DATA_DIR,
  secret: process.env.FARMPRO_AUTH_SECRET,
};
let root = '';
let server: Server;
let base = '';
const farmA = 'issue947-http-farm-a';
const farmB = 'issue947-http-farm-b';
const calfId = 'manual-calf:same-remote-id';
const cattleId = 'idn:same-remote-id';
let users: FarmProUser[];

function user(index: number): AuthUser {
  const { passwordHash: _hash, passwordSalt: _salt, ...safe } = users[index];
  return { ...safe, plan: safe.plan || 'free' };
}
async function put(relativePath: string, data: unknown) {
  const target = path.join(root, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(data), { mode: 0o600 });
}
async function raw(farm: string): Promise<string[]> {
  return Promise.all([
    fs.readFile(path.join(root, 'farms', farm, 'calves-sync.json'), 'utf8'),
    fs.readFile(path.join(root, 'farms', farm, 'cattle-record-sync.json'), 'utf8'),
  ]);
}

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-947-auth-http-'));
  process.env.FARMPRO_DATA_DIR = root;
  process.env.FARMPRO_AUTH_SECRET = 'fictional-ci-auth-secret-not-production';
  users = [farmA, farmB].map((farm, index) => ({
    id: `fixture-user-${index}`, farmId: farm, farmName: `Fixture farm ${index}`,
    name: `User ${index}`, email: `issue947-${index}@example.invalid`,
    passwordHash: 'fake-hash', passwordSalt: 'fake-salt',
    role: 'owner' as const, active: true, plan: 'pro' as const,
  }));
  await put('users.json', users);
  for (const [farm, suffix] of [[farmA, '6967'], [farmB, '1111']] as const) {
    await put(`farms/${farm}/calves-sync.json`, [{
      id: calfId, calfNumber: suffix, birthday: '2026-10-01', note: `ONLY-${suffix}`,
    }]);
    await put(`farms/${farm}/cattle-record-sync.json`, [{
      id: cattleId, earTag: suffix, name: `ONLY-${suffix}`, birthday: '2024-01-01',
    }]);
  }

  const app = express();
  app.use('/api', requireAuth);
  app.use('/api/calves', calvesRouter);
  app.use('/api/cattle', cattleRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  if (previous.data === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previous.data;
  if (previous.secret === undefined) delete process.env.FARMPRO_AUTH_SECRET;
  else process.env.FARMPRO_AUTH_SECRET = previous.secret;
  if (root) await fs.rm(root, { recursive: true, force: true });
});

function call(endpoint: '/api/calves/record-sync' | '/api/cattle/record-sync',
  index: number | null, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra };
  if (index !== null) headers.Authorization = `Bearer ${createToken(user(index))}`;
  return fetch(base + endpoint, { method: 'GET', headers });
}
const routes = [
  { path: '/api/calves/record-sync', value: 'calfNumber' },
  { path: '/api/cattle/record-sync', value: 'earTag' },
] as const;

test('issue947: GET requires valid bearer token on both animal record-sync routes', async () => {
  for (const { path: endpoint } of routes) {
    assert.equal((await call(endpoint, null)).status, 401);
    const invalid = await fetch(base + endpoint, { headers: { Authorization: 'Bearer invalid-token' } });
    assert.equal(invalid.status, 401);
  }
});

test('issue947: authenticated farm A and B receive only their own cattle and calf records even with identical sync IDs', async () => {
  const beforeA = await raw(farmA);
  const beforeB = await raw(farmB);
  const outcomes = await Promise.all(routes.flatMap(route =>
    [0, 1].map(index => call(route.path, index, {
      'X-Farm-Id': index === 0 ? farmB : farmA,
    })),
  ));
  for (let i = 0; i < outcomes.length; i++) {
    const response = outcomes[i];
    const index = i % 2;
    assert.equal(response.status, 200);
    const records = await response.json() as Record<string, string>[];
    assert.equal(records.length, 1);
    assert.equal(records[0].id, i < 2 ? calfId : cattleId);
    assert.equal(records[0][i < 2 ? 'calfNumber' : 'earTag'], index === 0 ? '6967' : '1111');
    assert.equal(JSON.stringify(records).includes(index === 0 ? 'ONLY-1111' : 'ONLY-6967'), false);
  }
  assert.deepEqual(await raw(farmA), beforeA);
  assert.deepEqual(await raw(farmB), beforeB);
});
