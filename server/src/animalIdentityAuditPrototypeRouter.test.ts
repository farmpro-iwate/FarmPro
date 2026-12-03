import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { once } from 'node:events';
import type { Server } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createToken, type AuthUser, type FarmProUser } from './authStore';
import { animalIdentityAuditPrototypeRouter } from './animalIdentityAuditPrototypeRouter';

const originalDir = process.env.FARMPRO_DATA_DIR;
const originalSecret = process.env.FARMPRO_AUTH_SECRET;
let temporaryDir = '';
let server: Server;
let url = '';
const farms = ['audit-fixture-A', 'audit-fixture-B'];
const users: FarmProUser[] = farms.map((farmId, index) => ({
  id: 'audit-fixture-user-' + index, farmId, farmName: 'Fixture',
  name: 'Fixture', email: 'fixture-' + index + '@example.invalid',
  passwordHash: 'unused', passwordSalt: 'unused',
  role: 'owner', active: true, plan: 'pro',
}));
const publicUser = (user: FarmProUser): AuthUser => {
  const { passwordHash: _h, passwordSalt: _s, ...fields } = user;
  return { ...fields, plan: fields.plan || 'free' };
};
async function write(relative: string, data: unknown) {
  const name = path.join(temporaryDir, relative);
  await fs.mkdir(path.dirname(name), { recursive: true });
  await fs.writeFile(name, JSON.stringify(data));
}
async function bytes(farmId: string) {
  return Promise.all(['calves-sync.json', 'cattle-record-sync.json'].map(file =>
    fs.readFile(path.join(temporaryDir, 'farms', farmId, file), 'utf8')));
}
before(async () => {
  temporaryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-947-audit-route-'));
  process.env.FARMPRO_DATA_DIR = temporaryDir;
  process.env.FARMPRO_AUTH_SECRET = 'isolated-fixture-secret';
  users.push({ ...users[0], id: 'audit-free-user', email: 'audit-free@example.invalid', plan: 'free' });
  await write('users.json', users);
  for (let i = 0; i < farms.length; i++) {
    await write('farms/' + farms[i] + '/calves-sync.json', [
      { id: 'same-calf', calfNumber: i ? '1111' : '6967', note: 'private-note',
        deletedAt: '2026-12-01T00:00:00.000Z' },
    ]);
    await write('farms/' + farms[i] + '/cattle-record-sync.json', [
      { id: 'same-cow', earTag: i ? '1111' : '6967', name: 'PRIVATE',
        birthday: '2024-01-01', acquisitionPrice: 123456 },
    ]);
  }
  const app = express();
  app.use('/audit-test', animalIdentityAuditPrototypeRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  url = 'http://127.0.0.1:' + addr.port + '/audit-test/identity-only';
});
after(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
  if (originalDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = originalDir;
  if (originalSecret === undefined) delete process.env.FARMPRO_AUTH_SECRET;
  else process.env.FARMPRO_AUTH_SECRET = originalSecret;
  if (temporaryDir) await fs.rm(temporaryDir, { recursive: true, force: true });
});
function request(user?: AuthUser) {
  return fetch(url, { headers: user ? { Authorization: 'Bearer ' + createToken(user) } : {} });
}

test('audit route denies missing token and a Free plan', async () => {
  assert.equal((await request()).status, 401);
  assert.equal((await request(publicUser(users[2]))).status, 403);
});

test('audit route restricts each owner to their farm and returns only identity fields', async () => {
  const before = await Promise.all(farms.map(bytes));
  for (let i = 0; i < farms.length; i++) {
    const response = await request(publicUser(users[i]));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const output = await response.json() as {
      counts: { calves: number; cattle: number };
      calves: Array<Record<string, unknown>>; cattle: Array<Record<string, unknown>>;
      atomicSnapshot: boolean; farmId: string; capturedAt: string;
    };
    assert.deepEqual(output.counts, { calves: 1, cattle: 1 });
    assert.equal(output.calves[0].calfNumber, i ? '1111' : '6967');
    assert.equal(output.cattle[0].earTag, i ? '1111' : '6967');
    assert.equal(output.atomicSnapshot, false);
    assert.equal(output.farmId, farms[i]);
    assert.ok(Number.isFinite(Date.parse(output.capturedAt)));
    assert.equal(output.calves[0].deletedAt, '2026-12-01T00:00:00.000Z');
    assert.equal('note' in output.calves[0], false);
    assert.equal('name' in output.cattle[0], false);
    assert.equal('acquisitionPrice' in output.cattle[0], false);
  }
  assert.deepEqual(await Promise.all(farms.map(bytes)), before);
});

test('audit route fails closed without creating a missing ledger', async () => {
  const missing = path.join(temporaryDir, 'farms', farms[0], 'calves-sync.json');
  const original = await fs.readFile(missing, 'utf8');
  const cattleBefore = await fs.readFile(path.join(temporaryDir, 'farms', farms[0], 'cattle-record-sync.json'), 'utf8');
  await fs.unlink(missing);
  try {
    assert.equal((await request(publicUser(users[0]))).status, 503);
    await assert.rejects(fs.stat(missing), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(temporaryDir, 'farms', farms[0], 'cattle-record-sync.json'), 'utf8'), cattleBefore);
  } finally {
    await fs.writeFile(missing, original);
  }
});

test('audit route refuses malformed existing ledger without changing the bytes', async () => {
  const file = path.join(temporaryDir, 'farms', farms[1], 'calves-sync.json');
  const original = await fs.readFile(file, 'utf8');
  const invalid = '{"notAnArray":true}';
  await fs.writeFile(file, invalid);
  try {
    assert.equal((await request(publicUser(users[1]))).status, 503);
    assert.equal(await fs.readFile(file, 'utf8'), invalid);
  } finally {
    await fs.writeFile(file, original);
  }
});
