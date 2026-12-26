import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { createPasswordHash, createToken, type AuthUser, type FarmProUser } from '../authStore';
import { requireAuth } from '../authMiddleware';
import { reportsRouter } from './reports';

const previousCwd = process.cwd();
const keys = ['FARMPRO_DATA_DIR', 'FARMPRO_AUTH_SECRET', 'NODE_ENV'] as const;
const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
let root = '', origin = '', server: Server;
let tokens: string[] = [];
const farm = 'report-fixture-a', other = 'report-fixture-b';
const date = new Date().toISOString().slice(0, 10);
const at = new Date().toISOString();
const write = async (name: string, data: unknown) => {
  const file = path.join(root, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
};
const scoped = (f: string, name: string) => `runtime/farms/${f}/${name}`;
const fixture = (id: string, fields: object = {}) => ({ id, createdAt: at, updatedAt: at, ...fields });
const call = (route: string, method = 'GET', body?: unknown, user = 0, headers: Record<string,string> = {}) =>
  fetch(origin + '/api' + route, { method, headers: { 'Content-Type': 'application/json', ...(user < 0 ? {} : { Authorization: 'Bearer ' + tokens[user] }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const summary = async (user = 0) => {
  const res = await call('/reports/summary', 'GET', undefined, user);
  assert.equal(res.status, 200);
  return res.json() as Promise<any>;
};

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-report-test-'));
  process.chdir(root);
  Object.assign(process.env, { FARMPRO_DATA_DIR: path.join(root, 'runtime'), FARMPRO_AUTH_SECRET: 'report-fixture-only', NODE_ENV: 'test' });
  const users: FarmProUser[] = [farm, farm, other, 'report-fixture-empty'].map((farmId, i) => ({
    id: 'report-user-' + i, farmId, plan: 'pro', farmName: 'Fixture', name: 'Fixture', email: 'report-' + i + '@example.invalid',
    role: 'owner', active: true, ...createPasswordHash('fixture-only'),
  }));
  tokens = users.map(user => createToken(user as AuthUser));
  await write('runtime/users.json', users);
  const files = ['cattle-record-sync.json', 'calves-sync.json', 'breedings.json', 'vaccines-sync.json', 'treatments-sync.json', 'schedules-sync.json', 'feedings-sync.json', 'feed-inventory-sync.json', 'feeding-guide-sync.json'];
  for (const file of files) {
    const fields = file === 'calves-sync.json' ? { name: '架空A', birthday: '2026-01-01' } : {};
    await write(scoped(farm, file), [fixture('live-' + file, fields), fixture('removed-' + file, { deletedAt: at })]);
    await write(scoped(other, file), [fixture('other-' + file, { name: '架空B' })]);
  }
  await write(scoped(farm, 'sales-sync.json'), [
    fixture('sale-a', { targetType: 'その他', status: '販売済み', saleDate: date, salePrice: '100000' }),
    fixture('planned', { status: '出荷予定', saleDate: date, salePrice: '999999' }),
    fixture('removed-sale', { status: '販売済み', saleDate: date, salePrice: '555555', deletedAt: at }),
  ]);
  await write(scoped(other, 'sales-sync.json'), [fixture('sale-b', { status: '販売済み', saleDate: date, salePrice: '300000' })]);
  await write(scoped(farm, 'expenses-sync.json'), [
    fixture('expense-a', { paymentDate: date, amount: '20000' }),
    fixture('removed-expense', { paymentDate: date, amount: '777777', deletedAt: at }),
  ]);
  await write(scoped(other, 'expenses-sync.json'), [fixture('expense-b', { paymentDate: date, amount: '1000' })]);
  // Shared legacy sample must never appear in authenticated reports.
  await write('src/data/sales.json', [{ id: 'unowned', status: '販売済み', saleDate: date, amount: 987654321 }]);
  await write('src/data/calves.json', [{ id: 'unowned-calf', name: 'Unowned' }]);
  const app = express(); app.use(express.json()); app.use('/api', requireAuth);
  app.use('/api/reports', reportsRouter);
  app.use('/api/sales', (await import('./sales')).default);
  app.use('/api/expenses', (await import('./expenses')).default);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  origin = 'http://127.0.0.1:' + address.port;
});
after(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  process.chdir(previousCwd);
  for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  if (root) await fs.rm(root, { recursive: true, force: true });
});

test('reports isolate authenticated farms, count only live records and exclude unsold sales from revenue', async () => {
  assert.equal((await call('/reports/summary','GET',undefined,-1)).status,401);
  const a = await summary(), b = await summary(2), empty = await summary(3);
  for (const field of ['cattleCount','calfCount','breedingCount','vaccineCount','treatmentCount','scheduleCount','feedingCount','feedInventoryCount','feedingGuideCount','expenseCount']) {
    assert.equal(a[field],1,field); assert.equal(empty[field],0,field);
  }
  assert.equal(a.salesCount,2);
  assert.equal(a.salesTotal,100000); assert.equal(a.expenseTotal,20000); assert.equal(a.balanceTotal,80000);
  assert.equal(a.feedingAlerts.details.length,1); assert.equal(a.feedingAlerts.details[0].calfName,'架空A');
  assert.equal(b.salesTotal,300000); assert.equal(b.expenseTotal,1000); assert.equal(empty.salesTotal,0);
  assert.equal(empty.feedingAlerts.details.length,0);
  assert.equal(a.monthlyBalance.salesTotal,a.salesTotal); assert.equal(a.yearlyBalance.expenseTotal,a.expenseTotal);
});

test('same-farm second session sees corrected sales and expense totals, then deletion; other farm unchanged', async () => {
  const legacy = await fs.readFile(path.join(root,'src/data/sales.json'),'utf8');
  const sale = await call('/sales/record-sync/sale-a','PUT',{salePrice:'120000',updatedAt:at});
  assert.equal(sale.status,200,await sale.clone().text());
  const expense = await call('/expenses/record-sync/expense-a','PUT',{amount:'30000',updatedAt:at});
  assert.equal(expense.status,200,await expense.clone().text());
  const a = await summary(1); assert.equal(a.balanceTotal,90000); assert.equal(a.monthlyBalance.balanceTotal,90000);
  assert.equal((await call('/sales/record-sync/sale-a','DELETE')).status,200);
  assert.equal((await call('/expenses/record-sync/expense-a','DELETE')).status,200);
  const after = await summary(1); assert.equal(after.salesTotal,0); assert.equal(after.expenseTotal,0);
  assert.equal((await summary(2)).balanceTotal,299000);
  assert.equal(await fs.readFile(path.join(root,'src/data/sales.json'),'utf8'),legacy);
});

test('malformed source returns an explicit failure, not a misleading zero report', async () => {
  await fs.writeFile(path.join(root, scoped(farm,'sales-sync.json')), '{broken');
  assert.equal((await call('/reports/summary')).status,503);
  assert.equal((await summary(2)).balanceTotal,299000);
});
