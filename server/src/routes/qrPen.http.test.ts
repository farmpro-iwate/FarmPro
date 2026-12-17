import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { runWithFarm } from '../farmContext';
import { qrPenRouter } from './qrPen';
import { digestQrToken } from '../qrToken';

// Isolated HTTP integration tests; never start app.ts or touch production data.
const previousDataDir = process.env.FARMPRO_DATA_DIR;
let temporaryDataDir = '';
let server: Server;
let origin = '';
const farmA = 'qr-test-farm-a';
const farmB = 'qr-test-farm-b';
type Actor = { id: string; farmId: string; plan: 'free' | 'standard' | 'pro'; role: 'owner' | 'member' };
const ownerA: Actor = { id: 'owner-a', farmId: farmA, plan: 'standard', role: 'owner' };
const ownerB: Actor = { id: 'owner-b', farmId: farmB, plan: 'pro', role: 'owner' };
const memberA: Actor = { ...ownerA, id: 'member-a', role: 'member' };
const actors: Record<string, Actor> = { 'owner-a': ownerA, 'owner-b': ownerB, 'member-a': memberA, free: { ...ownerA, id: 'free', plan: 'free' } };
const fixturePath = (farm: string, name: string) => path.join(temporaryDataDir, 'farms', farm, name);
async function putFixture(farm: string, name: string, data: unknown) {
  const target = fixturePath(farm, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(data), 'utf8');
}
const sakuraIdentity = { earTag: '9001', identificationNumber: 'official-9001', name: 'さくら', birthday: '2020-01-01', sex: '雌' };
const hanaIdentity = { earTag: '2022', identificationNumber: 'official-2022', name: 'はな', birthday: '2026-01-02', sex: '雄' };
const contract = (farmId: string, expiresAt = '2099-01-01T00:00:00.000Z') => ({
  version: 1, farmId, status: 'active', paymentSource: 'stripe',
  providerContractId: 'sub_qr_fixture', expiresAt,
});
const request = (actor: string | null, url: string, method = 'GET', body?: unknown) =>
  fetch(origin + '/api/qr-management' + url, {
    method,
    headers: { ...(actor ? { 'X-Test-Actor': actor } : {}), 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

before(async () => {
  temporaryDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-qr-http-'));
  process.env.FARMPRO_DATA_DIR = temporaryDataDir;
  await putFixture(farmA, 'cattle.json', [
    { id: 11, earTag: '9001', identificationNumber: 'official-9001', name: 'さくら',
      birthday: '2020-01-01', sex: '雌' },
  ]);
  await putFixture(farmA, 'calves.json', [
    { id: 21, calfNumber: 'TEMP-021', identificationNumber: '',
      name: '子牛', birthday: '2026-01-01', sex: '雌', managementStatus: '育成中' },
    { id: 22, calfNumber: '2022', identificationNumber: 'official-2022', name: 'はな', birthday: '2026-01-02', sex: '雄', managementStatus: '育成中' },
    { id: 23, calfNumber: '2023', identificationNumber: 'official-2023', name: '販売済', birthday: '2026-01-03', sex: '雌', managementStatus: '販売済み' },
  ]);
  await putFixture(farmB, 'cattle.json', [
    { id: 11, earTag: 'B-11', identificationNumber: 'official-b', name: '別農場の牛',
      birthday: '2021-01-01', sex: '雌' },
  ]);
  await putFixture(farmB, 'calves.json', []);
  const app = express();
  app.use(express.json());
  app.use('/api/qr-management', (req, res, next) => {
    const actor = actors[String(req.header('X-Test-Actor') || '')];
    if (!actor) { res.status(401).json({ message: 'Login required' }); return; }
    res.locals.authUser = actor as typeof res.locals.authUser;
    runWithFarm(actor.farmId, next);
  }, qrPenRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  origin = 'http://127.0.0.1:' + address.port;
});
after(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (previousDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDataDir;
  if (temporaryDataDir) await fs.rm(temporaryDataDir, { recursive: true, force: true });
});

test('missing login, missing paid addon, Free and expired contract cannot access pens', async () => {
  assert.equal((await request(null, '/pens')).status, 401);
  assert.equal((await request('owner-a', '/pens')).status, 403);
  await putFixture(farmA, 'qr-addon-contract.json', contract(farmA));
  assert.equal((await request('free', '/pens')).status, 403);
  await putFixture(farmA, 'qr-addon-contract.json', contract(farmA, '2020-01-01T00:00:00.000Z'));
  assert.equal((await request('owner-a', '/pens')).status, 403);
  await putFixture(farmA, 'qr-addon-contract.json', contract(farmA));
  assert.equal((await request('owner-a', '/pens')).status, 200);
});

test('farm contracts and pen rosters remain separate even with same record IDs', async () => {
  await putFixture(farmB, 'qr-addon-contract.json', contract(farmB));
  assert.equal((await request('member-a', '/pens', 'POST', { name: '不可', expectedRevision: 0 })).status, 403);
  const created = await request('owner-a', '/pens', 'POST', { name: '第1牛房', expectedRevision: 0 });
  assert.equal(created.status, 201);
  const a = await created.json() as { pens: Array<{ id: string; name: string }>; revision: number };
  assert.equal(a.revision, 1);
  assert.equal(a.pens[0].name, '第1牛房');
  const ownB = await request('owner-b', '/pens');
  assert.equal(ownB.status, 200);
  const b = await ownB.json() as { pens: unknown[]; revision: number };
  assert.deepEqual(b.pens, []);
  assert.equal(b.revision, 0);
  assert.equal((await request('owner-b', '/pens/' + a.pens[0].id + '/animals')).status, 404);
  const forbiddenContract = contract(farmB);
  await putFixture(farmA, 'qr-addon-contract.json', forbiddenContract);
  assert.equal((await request('owner-a', '/pens')).status, 403);
  await putFixture(farmA, 'qr-addon-contract.json', contract(farmA));
});

test('validated movement reports real animal identities, rejects duplicates, stale revision and TEMP IDs', async () => {
  const list = await (await request('owner-a', '/pens')).json() as { pens: Array<{ id: string }>; revision: number };
  const penId = list.pens[0].id;
  const move = (animal: { kind: string; recordId: string }, revision: number, from: string | null, to: string | null) =>
    request('owner-a', '/pens/move-animal', 'POST', {
      animal, expectedIdentity: sakuraIdentity, expectedRevision: revision, expectedFromPenId: from, toPenId: to,
    });
  assert.equal((await request('member-a', '/pens/move-animal', 'POST', {
    animal: { kind: 'cattle', recordId: '11' }, expectedRevision: 1, expectedFromPenId: null, toPenId: penId,
  })).status, 403);
  assert.equal((await move({ kind: 'cattle', recordId: '9999' }, 1, null, penId)).status, 404);
  assert.equal((await move({ kind: 'calf', recordId: 'TEMP-021' }, 1, null, penId)).status, 400);
  const accepted = await move({ kind: 'cattle', recordId: '11' }, 1, null, penId);
  assert.equal(accepted.status, 200);
  const updated = await accepted.json() as { revision: number; placements: Array<{ penId: string }> };
  assert.equal(updated.revision, 2);
  assert.equal(updated.placements.length, 1);
  assert.equal((await move({ kind: 'cattle', recordId: '11' }, 1, null, penId)).status, 409);
  assert.equal((await move({ kind: 'cattle', recordId: '11' }, 2, null, penId)).status, 409);
  const detail = await request('owner-a', '/pens/' + penId + '/animals');
  assert.equal(detail.status, 200);
  const data = await detail.json() as { animals: Array<{ id: number; name: string; earTag: string }>; revision: number };
  assert.deepEqual(data.animals.map(a => [a.id, a.name, a.earTag]), [[11, 'さくら', '9001']]);
  assert.equal(data.revision, 2);
  assert.equal(detail.headers.get('cache-control'), 'no-store');
  assert.equal((await request('owner-b', '/pens/' + penId + '/animals')).status, 404);
  const cattleBytes = await fs.readFile(fixturePath(farmA, 'cattle.json'), 'utf8');
  assert.equal(JSON.parse(cattleBytes)[0].name, 'さくら');
});

test('management view safely creates, assigns, moves and unassigns confirmed animals without touching the ledgers', async () => {
  const loadView = async () => {
    const response = await request('owner-a', '/pens/management');
    assert.equal(response.status, 200);
    return response.json() as Promise<{ revision: number; pens: Array<{ id: string; name: string; placementCount: number; unverifiedCount: number }>;
      animals: Array<{ kind: string; id: number; name: string; fromPenId: string | null }>; excludedCount: number }>;
  };
  const initial = await loadView();
  assert.deepEqual(initial.animals.map(a => a.name).sort(), ['さくら', 'はな']);
  assert.ok(initial.excludedCount >= 1); // TEMP-only calf is never selectable.
  assert.equal((await request('free', '/pens/management')).status, 403);
  const foreign = await (await request('owner-b', '/pens/management')).json() as { animals: Array<{ name: string }> };
  assert.deepEqual(foreign.animals.map(a => a.name), ['別農場の牛']);
  const originalId = initial.pens[0].id;
  const cattleBefore = await fs.readFile(fixturePath(farmA, 'cattle.json'), 'utf8');
  const calvesBefore = await fs.readFile(fixturePath(farmA, 'calves.json'), 'utf8');
  const create = await request('owner-a', '/pens', 'POST', { name: '第2牛房', expectedRevision: initial.revision });
  assert.equal(create.status, 201);
  const second = await loadView();
  const secondId = second.pens.find(p => p.name === '第2牛房')!.id;
  const move = (kind: string, recordId: string, from: string | null, to: string | null, identity: unknown, revision: number) =>
    request('owner-a', '/pens/move-animal', 'POST', {
      animal: { kind, recordId }, expectedIdentity: identity, expectedRevision: revision,
      expectedFromPenId: from, toPenId: to,
    });
  assert.equal((await move('cattle', '11', originalId, secondId, { ...sakuraIdentity, sex: '雄' }, second.revision)).status, 409);
  assert.equal((await move('cattle', '011', originalId, secondId, sakuraIdentity, second.revision)).status, 400);
  assert.equal((await move('cattle', '11', originalId, secondId, undefined, second.revision)).status, 400);
  assert.equal((await move('calf', '23', null, secondId, { earTag: '2023', identificationNumber: 'official-2023', name: '販売済',
    birthday: '2026-01-03', sex: '雌' }, second.revision)).status, 409);
  assert.equal((await move('calf', '22', null, secondId, hanaIdentity, second.revision)).status, 200);
  const assigned = await loadView();
  assert.equal(assigned.animals.find(a => a.name === 'はな')?.fromPenId, secondId);
  assert.equal((await move('cattle', '11', originalId, secondId, sakuraIdentity, second.revision)).status, 409);
  assert.equal((await move('cattle', '11', originalId, secondId, sakuraIdentity, assigned.revision)).status, 200);
  const moved = await loadView();
  assert.equal(moved.pens.find(p => p.id === secondId)?.placementCount, 2);
  // Reused numeric ID must never expose a different animal as the placed cow.
  const priorCattle = JSON.parse(cattleBefore) as Array<Record<string, unknown>>;
  await putFixture(farmA, 'cattle.json', [{ ...priorCattle[0], name: '別個体', identificationNumber: 'different-9001' }]);
  try {
    const conflict = await loadView();
    assert.equal(conflict.animals.some(a => a.id === 11 && a.kind === 'cattle'), false);
    assert.equal(conflict.pens.find(p => p.id === secondId)?.unverifiedCount, 1);
    const detail = await (await request('owner-a', '/pens/' + secondId + '/animals')).json() as { animals: Array<{ name: string }>; unavailableCount: number };
    assert.deepEqual(detail.animals.map(a => a.name), ['はな']);
    assert.equal(detail.unavailableCount, 1);
    assert.equal((await move('cattle', '11', secondId, null, { ...sakuraIdentity, name: '別個体', identificationNumber: 'different-9001' }, moved.revision)).status, 409);
  } finally { await fs.writeFile(fixturePath(farmA, 'cattle.json'), cattleBefore); }
  const confirmed = await loadView();
  assert.equal((await move('cattle', '11', secondId, null, sakuraIdentity, confirmed.revision)).status, 200);
  const unassigned = await loadView();
  assert.equal(unassigned.animals.find(a => a.name === 'さくら')?.fromPenId, null);
  assert.equal(await fs.readFile(fixturePath(farmA, 'cattle.json'), 'utf8'), cattleBefore);
  assert.equal(await fs.readFile(fixturePath(farmA, 'calves.json'), 'utf8'), calvesBefore);
});

test('QR token resolver enforces add-on, farm membership, revoked status and current pen', async () => {
  const token = 'fpqr1_' + 'A'.repeat(43);
  const record = {
    farmId: farmA, kind: 'pen', recordId: (await (await request('owner-a', '/pens')).json() as {
      pens: Array<{ id: string }>;
    }).pens[0].id,
    tokenDigest: digestQrToken(token), createdAt: '2026-12-13T00:00:00.000Z',
  };
  const call = (actor: string, raw: unknown) => request(actor, '/resolve', 'POST', { token: raw });
  await putFixture(farmA, 'qr-tokens.json', [record]);
  assert.equal((await call('free', token)).status, 403);
  assert.equal((await call('owner-b', token)).status, 404);
  assert.equal((await call('owner-a', 'bad-token')).status, 404);
  const valid = await call('owner-a', token);
  assert.equal(valid.status, 200);
  assert.deepEqual(await valid.json(), { kind: 'pen', penId: record.recordId });
  assert.equal((await call('owner-a', 123)).status, 400);

  await putFixture(farmA, 'qr-tokens.json', [{ ...record, revokedAt: '2026-12-13T01:00:00.000Z' }]);
  assert.equal((await call('owner-a', token)).status, 404);
  await putFixture(farmA, 'qr-tokens.json', [record, { ...record }]);
  assert.equal((await call('owner-a', token)).status, 404);
  await putFixture(farmA, 'qr-tokens.json', [{ ...record, farmId: farmB }]);
  assert.equal((await call('owner-a', token)).status, 503);
  await putFixture(farmA, 'qr-tokens.json', [record]);
});

test('individual QR returns verified identity fields without server record IDs', async () => {
  const token = 'fpqr1_' + 'B'.repeat(43);
  await putFixture(farmA, 'qr-tokens.json', [{
    farmId: farmA, kind: 'cattle', recordId: '11',
    tokenDigest: digestQrToken(token), createdAt: '2026-12-13T00:00:00.000Z',
  }]);
  const response = await request('owner-a', '/resolve', 'POST', { token });
  assert.equal(response.status, 200);
  const data = await response.json() as { kind: string; animal: Record<string, unknown> };
  assert.equal(data.kind, 'cattle');
  assert.equal(data.animal.earTag, '9001');
  assert.equal(data.animal.name, 'さくら');
  assert.equal('id' in data.animal, false);
  assert.equal('recordId' in data.animal, false);
  assert.equal('farmId' in data.animal, false);
  assert.equal((await request('owner-b', '/resolve', 'POST', { token })).status, 404);
});

test('only owner can rotate a real pen QR; old QR becomes unusable', async () => {
  const roster = await (await request('owner-a', '/pens')).json() as { pens: Array<{ id: string }> };
  const penId = roster.pens[0].id;
  const issue = (actor: string, kind: string, recordId: string) =>
    request(actor, '/labels/rotate', 'POST', { kind, recordId });
  assert.equal((await issue('member-a', 'pen', penId)).status, 403);
  assert.equal((await issue('free', 'pen', penId)).status, 403);
  assert.equal((await issue('owner-a', 'pen', 'not-a-pen')).status, 400);
  assert.equal((await issue('owner-a', 'cattle', '9999')).status, 404);
  const first = await issue('owner-a', 'pen', penId);
  assert.equal(first.status, 201);
  const firstLabel = await first.json() as { token: string; kind: string };
  assert.equal(firstLabel.kind, 'pen');
  assert.equal(firstLabel.token.startsWith('fpqr1_'), true);
  const second = await issue('owner-a', 'pen', penId);
  assert.equal(second.status, 201);
  const nextLabel = await second.json() as { token: string };
  assert.notEqual(firstLabel.token, nextLabel.token);
  assert.equal((await request('owner-a', '/resolve', 'POST', { token: firstLabel.token })).status, 404);
  assert.equal((await request('owner-a', '/resolve', 'POST', { token: nextLabel.token })).status, 200);
  const saved = JSON.stringify(JSON.parse(await fs.readFile(fixturePath(farmA, 'qr-tokens.json'), 'utf8')));
  assert.equal(saved.includes(firstLabel.token), false);
  assert.equal(saved.includes(nextLabel.token), false);
  assert.equal(saved.includes(digestQrToken(nextLabel.token)), true);
  assert.equal((await request('owner-b', '/resolve', 'POST', { token: nextLabel.token })).status, 404);
  assert.equal((await request('member-a', '/labels/revoke', 'POST', { kind: 'pen', recordId: penId })).status, 403);
  const revoked = await request('owner-a', '/labels/revoke', 'POST', { kind: 'pen', recordId: penId });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { revoked: 1 });
  assert.equal((await request('owner-a', '/resolve', 'POST', { token: nextLabel.token })).status, 404);
});

test('a calf QR requires an actual animal and can be revoked without modifying calf data', async () => {
  const before = await fs.readFile(fixturePath(farmA, 'calves.json'), 'utf8');
  const issued = await request('owner-a', '/labels/rotate', 'POST', { kind: 'calf', recordId: '21' });
  assert.equal(issued.status, 201);
  const { token } = await issued.json() as { token: string };
  const resolved = await request('owner-a', '/resolve', 'POST', { token });
  assert.equal(resolved.status, 200);
  const result = await resolved.json() as { kind: string; animal: { name: string } };
  assert.equal(result.kind, 'calf');
  assert.equal(result.animal.name, '子牛');
  assert.equal((await request('owner-a', '/labels/revoke', 'POST', { kind: 'calf', recordId: '21' })).status, 200);
  assert.equal((await request('owner-a', '/resolve', 'POST', { token })).status, 404);
  assert.equal(await fs.readFile(fixturePath(farmA, 'calves.json'), 'utf8'), before);
});
