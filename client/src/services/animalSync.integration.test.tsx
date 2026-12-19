import salesRouter from '../../../server/src/routes/sales';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDBFactory } from 'fake-indexeddb';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import type { Server } from 'node:http';
import { createPasswordHash, createToken, type AuthUser, type FarmProUser } from '../../../server/src/authStore';
import { requireAuth } from '../../../server/src/authMiddleware';
import { animalUidMigrationRouter } from '../../../server/src/routes/animalUidMigration';
import { cattleRouter } from '../../../server/src/routes/cattle';
import { calvingsRouter } from '../../../server/src/routes/calvings';
import { breedingsRouter } from '../../../server/src/routes/breedings';
import { treatmentsRouter } from '../../../server/src/routes/treatments';
import { calvesRouter } from '../../../server/src/routes/calves';
import type { CattleInput } from '../types/cattle';
import type { CalfInput } from '../types/calf';
import type { StoredRecord } from '../storage/types';

// Real services, IndexedDB, app resume events, authentication and record-sync HTTP.
// Only the transport boundary simulates offline / response loss and resolves URLs.
const express = createRequire(path.resolve(process.cwd(), '../server/package.json'))('express');
const nativeFetch = globalThis.fetch;
const envKeys = ['FARMPRO_DATA_DIR', 'FARMPRO_AUTH_SECRET', 'NODE_ENV'] as const;
const farmId = 'farm-animal-sync-fixture';
const otherFarmId = 'farm-animal-sync-other';
type Kind = 'cattle' | 'calves';
type Animal = StoredRecord & { animalUid?: string; name: string; cloudSyncPending?: boolean; cloudUpdatedAt?: string; syncId?: string; syncRecordId?: string };
type BrowserState = { factory: IDBFactory; storage: Array<[string, string]> };
let root = '';
let server: Server | undefined;
let origin = '';
let priorEnv: Record<string, string | undefined>;
let users: FarmProUser[];
let protectedFiles: string[];
let beforeProtected: string[];
let online = true;
let loseNextPutResponse = false;
const opened: IDBDatabase[] = [];
const requests: Array<{ method: string; pathname: string; ifMatch: string | null; ifNoneMatch: string | null; status?: number }> = [];

const cattleInput: CattleInput = {
  earTag: 'FIXTURE-COW', identificationNumber: '1234567890', name: '同期試験の牛',
  birthday: '2024-01-01', sex: '雌', sire: 'Fixture Sire', dam: 'Fixture Dam', parity: 1,
  blvStatus: '未検査', stage: '繁殖牛', note: 'one formal cattle save',
};
const calfInput: CalfInput = {
  calfNumber: 'FIXTURE-CALF', identificationNumber: '1234567891', name: '同期試験の子牛',
  birthday: '2026-08-01', sex: '雌', motherName: 'Fixture Dam', sireName: 'Fixture Sire',
  startWeight: 30, currentWeight: 80, elapsedDays: 90, milkAmount: 4, starterAmount: 1,
  feedingMethod: '人工哺育', weaningPlannedDate: '', weaningDate: '', weaningStatus: '離乳前',
  weaningWeight: 0, weaningStarterAmount: 0, milkEndDate: '', managementStatus: '育成中', note: 'one formal calf save',
};

function authUser(user: FarmProUser): AuthUser {
  const { passwordHash: _hash, passwordSalt: _salt, ...record } = user;
  return { ...record, plan: user.plan || 'free' };
}
function signIn(user: FarmProUser) {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem('farmpro.authUser', JSON.stringify(authUser(user)));
  window.localStorage.setItem('farmpro.authToken', createToken(authUser(user)));
}
function browserState(factory: IDBFactory): BrowserState {
  return { factory, storage: Object.keys(window.localStorage).map(key => [key, window.localStorage.getItem(key)!]) };
}
async function enterBrowser(state: BrowserState | undefined, user: FarmProUser) {
  cleanup();
  for (const database of opened) database.close();
  opened.length = 0;
  vi.resetModules();
  const factory = state?.factory ?? new IDBFactory();
  vi.stubGlobal('indexedDB', factory);
  signIn(user);
  if (state) {
    window.localStorage.clear();
    state.storage.forEach(([key, value]) => window.localStorage.setItem(key, value));
  }
  const repository = await import('../storage/repository');
  const cattle = await import('./api');
  const calves = await import('./calfApi');
  const treatments = await import('./treatmentApi');
  opened.push(await (await import('../storage/db')).openFarmProDatabase());
  return { factory, repository, cattle, calves, treatments };
}
type Device = Awaited<ReturnType<typeof enterBrowser>>;
const file = (kind: Kind) => `farms/${farmId}/${kind === 'cattle' ? 'cattle-record-sync.json' : 'calves-sync.json'}`;
const raw = (name: string) => fs.readFile(path.join(root, name), 'utf8');
const cloudRows = async (kind: Kind): Promise<Array<Record<string, any>>> => JSON.parse(await raw(file(kind)));
async function create(device: Device, kind: Kind): Promise<Animal> {
  return (kind === 'cattle' ? device.cattle.createCattle(cattleInput) : device.calves.createCalf(calfInput)) as Promise<Animal>;
}
async function edit(device: Device, kind: Kind, id: string | number, name: string): Promise<Animal> {
  return (kind === 'cattle'
    ? device.cattle.updateCattle(String(id), { ...cattleInput, name })
    : device.calves.updateCalf(String(id), { ...calfInput, name })) as Promise<Animal>;
}
async function pull(device: Device, kind: Kind): Promise<Animal[]> {
  if (kind === 'cattle') await device.cattle.pullNewerCattleRecordsFromCloud();
  else await device.calves.getCalfList();
  return device.repository.getAllRecords<Animal>(kind);
}
async function retry(device: Device, kind: Kind) {
  return kind === 'cattle' ? device.cattle.retryPendingCattleSync() : device.calves.retryPendingCalfSync();
}
async function mountList(kind: Kind) {
  const { AppLayout } = await import('../components/AppLayout');
  const Page = kind === 'cattle' ? (await import('../pages/CattleList')).CattleList : (await import('../pages/CalfList')).CalfList;
  window.history.replaceState(null, '', `/${kind}`);
  return render(<MemoryRouter initialEntries={[`/${kind}`]}><AppLayout><Page /></AppLayout></MemoryRouter>);
}

beforeEach(async () => {
  vi.resetModules();
  priorEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-animal-flow-'));
  process.env.FARMPRO_DATA_DIR = root;
  process.env.FARMPRO_AUTH_SECRET = 'fixture-animal-sync-secret';
  process.env.NODE_ENV = 'test';
  requests.length = 0;
  online = true;
  loseNextPutResponse = false;
  const credentials = createPasswordHash('fixture-animal-password');
  users = ['pc', 'phone', 'other', 'free'].map(device => ({
    id: `animal-${device}`, farmId: device === 'other' ? otherFarmId : farmId,
    farmName: 'Fixture Farm', name: 'Fixture User', email: `${device}@example.invalid`,
    role: 'owner', plan: device === 'free' ? 'free' : 'standard', active: true, ...credentials,
  }));
  const put = async (name: string, data: unknown) => {
    const destination = path.join(root, name);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, JSON.stringify(data), 'utf8');
  };
  await put('users.json', users);
  await put('stripeSubscriptions.json', [{ id: 'protected-contract' }]);
  await put('bank-transfer-applications.json', [{ id: 'protected-billing' }]);
  await put(file('cattle'), []);
  await put(file('calves'), []);
  await put(`farms/${farmId}/cattle.json`, [{ id: 91, name: '旧経路の保護記録' }]);
  await put(`farms/${farmId}/expenses-sync.json`, [{ id: 'protected-expense', amount: '12345' }]);
  await put(`farms/${farmId}/settlement-sync.json`, [{ settlement: { saleId: 'protected-settlement' }, expenses: [] }]);
  await put(`farms/${otherFarmId}/cattle-record-sync.json`, [{ id: 'idn:9999999999', name: '別農場の牛' }]);
  await put(`farms/${otherFarmId}/calves-sync.json`, [{ id: 'manual-calf:other', name: '別農場の子牛' }]);
  protectedFiles = ['users.json', 'stripeSubscriptions.json', 'bank-transfer-applications.json',
    `farms/${farmId}/cattle.json`, `farms/${farmId}/expenses-sync.json`, `farms/${farmId}/settlement-sync.json`,
    `farms/${otherFarmId}/cattle-record-sync.json`, `farms/${otherFarmId}/calves-sync.json`];
  beforeProtected = await Promise.all(protectedFiles.map(raw));

  const app = express();
  app.use(express.json());
  app.use('/api/animal-uid-migration', animalUidMigrationRouter);
  app.use('/api', requireAuth);
  app.use('/api/cattle', cattleRouter);
  app.use('/api/calves', calvesRouter);
  app.use('/api/treatments', treatmentsRouter);
  app.use('/api/breedings', breedingsRouter);
  app.use('/api/calvings',calvingsRouter);
  app.use('/api/sales',salesRouter);
  // Unchanged secondary readers used by the actual list UI get empty fixture histories.
  app.get('/api/operator/access', (_request: unknown, response: any) => response.json({ operator: false }));
  for (const resource of ['masters', 'expenses']) {
    app.get(`/api/${resource}/record-sync`, (_request: unknown, response: any) => response.json([]));
  }
  server = app.listen(0, '127.0.0.1') as Server;
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server failed to bind');
  origin = `http://127.0.0.1:${address.port}`;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(requested, origin);
    expect(url.origin).toBe(origin);
    const headers = new Headers(init?.headers);
    const request = { method: init?.method || 'GET', pathname: url.pathname,
      ifMatch: headers.get('If-Match'), ifNoneMatch: headers.get('If-None-Match'), status: undefined as number | undefined };
    requests.push(request);
    if (!online && /^\/api\/(?:cattle|calves)\/record-sync/.test(url.pathname)) throw new TypeError('fixture: offline');
    const response = await nativeFetch(url.href, init);
    request.status = response.status;
    if (loseNextPutResponse && request.method === 'PUT' && response.ok) {
      loseNextPutResponse = false;
      await response.arrayBuffer();
      throw new TypeError('fixture: server committed, response lost');
    }
    return response;
  });
  window.history.replaceState(null, '', '/');
});

afterEach(async () => {
  cleanup();
  for (const database of opened) database.close();
  opened.length = 0;
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  }
  server = undefined;
  if (root) {
    expect(await Promise.all(protectedFiles.map(raw))).toEqual(beforeProtected);
    expect(root.startsWith(path.join(os.tmpdir(), 'farmpro-animal-flow-'))).toBe(true);
    await fs.rm(root, { recursive: true, force: true });
  }
  root = '';
  for (const key of envKeys) {
    if (priorEnv?.[key] === undefined) delete process.env[key];
    else process.env[key] = priorEnv[key];
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

it.each(['cattle', 'calves'] as const)('%s: retries a formal offline save through real online UI, survives reload, and receives an edit from an independent browser on focus', async kind => {
  const pc = await enterBrowser(undefined, users[0]);
  online = false;
  const saved = await create(pc, kind);
  const input = kind === 'cattle' ? cattleInput : calfInput;
  expect(await pc.repository.getRecordById(kind, saved.id)).toMatchObject({ ...input, cloudSyncPending: true });
  expect(await cloudRows(kind)).toEqual([]);
  const view = await mountList(kind);
  await waitFor(() => expect(screen.queryAllByText(input.name).length).toBeGreaterThan(0));
  const pendingWarning = kind === 'cattle'
    ? /クラウド同期が完了していない牛が1頭/
    : /クラウド同期を保留している子牛が1件/;
  await waitFor(() => expect(screen.getByText(pendingWarning)).toBeInTheDocument());
  online = true;
  fireEvent(window, new Event('online'));
  await waitFor(async () => expect(await pc.repository.getRecordById(kind, saved.id)).toMatchObject({ ...input, cloudSyncPending: false }));
  await waitFor(() => expect(screen.queryByText(pendingWarning)).not.toBeInTheDocument());
  const firstCloud = await cloudRows(kind);
  expect(firstCloud).toHaveLength(1);
  expect(saved.animalUid).toMatch(/^[a-f0-9-]{36}$/);
  expect(firstCloud[0]).toMatchObject({ ...input, animalUid: saved.animalUid });
  expect(firstCloud[0]).not.toHaveProperty('animalSyncOrigin');
  expect(firstCloud[0]).not.toHaveProperty('animalSyncAttempt');
  expect(firstCloud[0]).not.toHaveProperty('cloudSyncPending');
  const successfulWrites = requests.filter(request => request.method === 'PUT' && request.status === 200);
  expect(successfulWrites).toHaveLength(1);
  expect(successfulWrites[0].ifNoneMatch).toBe('*');
  view.unmount();
  await retry(pc, kind);
  const pcState = browserState(pc.factory);

  const phone = await enterBrowser(undefined, users[1]);
  const unrelated = await phone.repository.saveRecord(kind, {
    ...input, id: 41, name: 'この端末だけの別個体', identificationNumber: '9999999998',
    ...(kind === 'cattle' ? { earTag: 'PHONE-OTHER' } : { calfNumber: 'PHONE-OTHER' }),
  });
  const rows = await pull(phone, kind);
  expect(rows).toHaveLength(2);
  const received = rows.find(row => row.identificationNumber === input.identificationNumber)!;
  expect(received).toMatchObject({ ...input, animalUid: saved.animalUid, cloudSyncPending: false });
  expect(received.id).not.toBe(saved.id);
  const phoneName = `${input.name}・スマホで編集`;
  await edit(phone, kind, received.id, phoneName);
  expect(await phone.repository.getRecordById(kind, received.id)).toMatchObject({ name: phoneName, animalUid: saved.animalUid, cloudSyncPending: false });
  expect(await phone.repository.getRecordById(kind, unrelated.id)).toEqual(unrelated);
  expect(await cloudRows(kind)).toHaveLength(1);
  expect((await cloudRows(kind))[0]).toMatchObject({ id: firstCloud[0].id, name: phoneName });

  const reloadedPc = await enterBrowser(pcState, users[0]);
  expect(await reloadedPc.repository.getRecordById(kind, saved.id)).toMatchObject({ name: input.name, cloudSyncPending: false });
  online = false;
  const pcView = await mountList(kind);
  await waitFor(() => expect(screen.queryAllByText(input.name).length).toBeGreaterThan(0));
  online = true;
  fireEvent(window, new Event('focus'));
  await waitFor(async () => expect(await reloadedPc.repository.getRecordById(kind, saved.id)).toMatchObject({ name: phoneName, cloudSyncPending: false }));
  await waitFor(() => expect(screen.queryAllByText(phoneName).length).toBeGreaterThan(0));
  pcView.unmount();
  await retry(reloadedPc, kind);
  expect((await reloadedPc.repository.getAllRecords(kind))).toHaveLength(1);
  expect(requests.filter(request => request.method === 'PUT' && request.status === 200)).toHaveLength(2);
  expect(requests.some(request => /\/api\/cattle\/\d+\/sync$/.test(request.pathname))).toBe(false);
}, 25000);

it.each(['cattle', 'calves'] as const)('%s: resolves a lost ACK by reading, keeps a competing edit pending, and never revives a cloud deletion', async kind => {
  const pc = await enterBrowser(undefined, users[0]);
  loseNextPutResponse = true;
  const saved = await create(pc, kind);
  expect(await pc.repository.getRecordById(kind, saved.id)).toMatchObject({ cloudSyncPending: true });
  const committed = await cloudRows(kind);
  expect(committed).toHaveLength(1);
  expect(committed[0].animalUid).toBe(saved.animalUid);
  const afterCommit = await raw(file(kind));
  expect(await retry(pc, kind)).toBe(1);
  expect(await raw(file(kind))).toBe(afterCommit);
  expect(requests.filter(request => request.method === 'PUT')).toHaveLength(1);
  expect(await pc.repository.getRecordById(kind, saved.id)).toMatchObject({ cloudSyncPending: false });

  online = false;
  const pendingName = 'PCに保持する未送信の編集';
  await edit(pc, kind, saved.id, pendingName);
  const pending = await pc.repository.getRecordById(kind, saved.id);
  expect(pending).toMatchObject({ name: pendingName, cloudSyncPending: true });
  online = true;
  const url = `${origin}/api/${kind}/record-sync/${encodeURIComponent(committed[0].id)}`;
  const phoneHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${createToken(authUser(users[1]))}`,
    'If-Match': JSON.stringify(committed[0].cloudUpdatedAt) };
  const edited = await nativeFetch(url, { method: 'PUT', headers: phoneHeaders,
    body: JSON.stringify({ ...committed[0], name: '別端末の正式な編集', updatedAt: new Date().toISOString() }) });
  expect(edited.status).toBe(200);
  const remote = await edited.json() as Record<string, any>;
  const otherEditBytes = await raw(file(kind));
  expect(await retry(pc, kind)).toBe(0);
  await pull(pc, kind);
  expect({ ...await pc.repository.getRecordById(kind, saved.id), syncWarning: undefined }).toEqual({ ...pending, syncWarning: undefined });
  expect(await raw(file(kind))).toBe(otherEditBytes);

  const deleted = await nativeFetch(url, { method: 'DELETE', headers: {
    Authorization: phoneHeaders.Authorization, 'If-Match': JSON.stringify(remote.cloudUpdatedAt),
  } });
  expect(deleted.status).toBe(200);
  const deletionBytes = await raw(file(kind));
  expect(await retry(pc, kind)).toBe(0);
  await pull(pc, kind);
  expect({ ...await pc.repository.getRecordById(kind, saved.id), syncWarning: undefined }).toEqual({ ...pending, syncWarning: undefined });
  expect(await raw(file(kind))).toBe(deletionBytes);
  expect((await cloudRows(kind))[0].deletedAt).toBeTruthy();
}, 20000);

it('cattle: acknowledges edits received on another device while keeping each device\'s source calf link', async () => {
  const pc = await enterBrowser(undefined, users[0]);
  const pcCalf = await pc.repository.saveRecord('calves', {
    ...calfInput, id: 11, identificationNumber: cattleInput.identificationNumber,
    managementStatus: '牛台帳へ移行済み',
  });
  const saved = await pc.cattle.createCattle({ ...cattleInput, sourceCalfId: pcCalf.id as number });
  expect(saved).toMatchObject({ cloudSyncPending: false, sourceCalfId: pcCalf.id });
  expect(await cloudRows('cattle')).toEqual([
    expect.objectContaining({ sourceCalfId: pcCalf.id, identificationNumber: cattleInput.identificationNumber }),
  ]);
  let pcState = browserState(pc.factory);

  const phone = await enterBrowser(undefined, users[1]);
  const otherCow = await phone.repository.saveRecord('cattle', {
    ...cattleInput, id: 41, earTag: 'PHONE-OTHER', identificationNumber: '9999999998', name: '別の牛',
  });
  // Numeric calf ID 11 belongs to a different animal on this device.
  const otherCalf = await phone.repository.saveRecord('calves', {
    ...calfInput, id: 11, identificationNumber: '9999999997', name: '別の子牛',
  });
  const received = (await pull(phone, 'cattle')).find(row => row.identificationNumber === cattleInput.identificationNumber)!;
  expect(received.id).toBe(42);
  expect(received.sourceCalfId).toBeUndefined();
  await edit(phone, 'cattle', received.id, 'スマホで編集した牛');
  const acknowledged = await phone.repository.getRecordById('cattle', received.id);
  expect(acknowledged).toMatchObject({ name: 'スマホで編集した牛', cloudSyncPending: false });
  expect(acknowledged?.sourceCalfId).toBeUndefined();
  expect(await phone.repository.getRecordById('cattle', otherCow.id)).toEqual(otherCow);
  expect(await phone.repository.getRecordById('calves', otherCalf.id)).toEqual(otherCalf);
  const afterPhoneEdit = await raw(file('cattle'));
  expect(await retry(phone, 'cattle')).toBe(0);
  expect(await raw(file('cattle'))).toBe(afterPhoneEdit);

  // This browser subsequently has its own verified, differently numbered calf.
  const phoneCalf = await phone.repository.saveRecord('calves', {
    ...calfInput, id: 77, identificationNumber: cattleInput.identificationNumber,
    managementStatus: '牛台帳へ移行済み',
  });
  const phoneState = browserState(phone.factory);
  const reopenedPc = await enterBrowser(pcState, users[0]);
  expect(await pull(reopenedPc, 'cattle')).toEqual([
    expect.objectContaining({ id: saved.id, name: 'スマホで編集した牛', sourceCalfId: pcCalf.id, cloudSyncPending: false }),
  ]);
  await edit(reopenedPc, 'cattle', saved.id, 'PCからの次の編集');
  pcState = browserState(reopenedPc.factory);

  const reopenedPhone = await enterBrowser(phoneState, users[1]);
  const linked = (await pull(reopenedPhone, 'cattle')).find(row => row.id === received.id)!;
  expect(linked).toMatchObject({ name: 'PCからの次の編集', sourceCalfId: phoneCalf.id, cloudSyncPending: false });
  await edit(reopenedPhone, 'cattle', linked.id, 'スマホのローカル参照を保持した編集');
  expect(await reopenedPhone.repository.getRecordById('cattle', linked.id)).toMatchObject({
    sourceCalfId: phoneCalf.id, cloudSyncPending: false,
  });
  expect(await reopenedPhone.repository.getRecordById('calves', otherCalf.id)).toEqual(otherCalf);
  const finalPc = await enterBrowser(pcState, users[0]);
  expect(await pull(finalPc, 'cattle')).toEqual([
    expect.objectContaining({ id: saved.id, name: 'スマホのローカル参照を保持した編集', sourceCalfId: pcCalf.id, cloudSyncPending: false }),
  ]);
  expect(await finalPc.repository.getRecordById('calves', pcCalf.id)).toEqual(pcCalf);
  expect(await cloudRows('cattle')).toHaveLength(1);
}, 20000);

it('calving registration keeps its offline calf queued and sends that same linked calf on resume', async () => {
  const pc = await enterBrowser(undefined, users[0]);
  const calving = {
    id: 'fixture-calving-link', cowId: 'FIXTURE-MOTHER', cowName: 'Fixture mother',
    actualCalvingDate: '2026-10-30', calfName: 'FIXTURE-BORN', calfSex: 'メス',
    birthWeightKg: 30, calvingResult: '自然分娩', memo: 'keep the original birth note',
    createdAt: '2026-10-30T00:00:00.000Z', updatedAt: '2026-10-30T00:00:00.000Z',
  };
  await pc.repository.saveRecord('calvings', calving);
  online = false;
  const { registerCalvingToCalfLedger } = await import('./calvingsApi');
  const result = await registerCalvingToCalfLedger(calving.id);
  const pending = await pc.repository.getRecordById('calves', result.calf.id);
  expect(pending).toMatchObject({ calvingId: calving.id, cloudSyncPending: true });
  expect(result.calf.animalUid).toMatch(/^[a-f0-9-]{36}$/);
  await expect(registerCalvingToCalfLedger(calving.id)).rejects.toThrow('登録済み');
  expect(pending?.animalSyncOrigin).toBeTruthy();
  expect(await pc.repository.getRecordById('calvings', calving.id)).toMatchObject({
    registeredToCalfLedger: true, calfId: String(result.calf.id),
  });
  expect(await cloudRows('calves')).toEqual([]);
  const view = await mountList('calves');
  await waitFor(() => expect(screen.getByText(/クラウド同期を保留している子牛が1件/)).toBeInTheDocument());
  online = true;
  fireEvent(window, new Event('online'));
  await waitFor(async () => expect(await pc.repository.getRecordById('calves', result.calf.id)).toMatchObject({
    cloudSyncPending: false, createdAt: pending?.createdAt, updatedAt: pending?.updatedAt,
  }));
  await waitFor(() => expect(screen.queryByText(/クラウド同期を保留している子牛が1件/)).not.toBeInTheDocument());
  view.unmount();
  await retry(pc, 'calves');
  const cloud = await cloudRows('calves');
  expect(cloud).toHaveLength(1);
  expect(cloud[0]).toMatchObject({ id: `calving:${calving.id}`, calvingId: calving.id, animalUid: result.calf.animalUid });
  expect(cloud[0].memo).toContain(calving.memo);
  const phone = await enterBrowser(undefined, users[1]);
  const received = await pull(phone, 'calves');
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ calvingId: calving.id, calfNumber: calving.calfName, animalUid: result.calf.animalUid });
  expect(received[0].note).toContain(calving.memo);
}, 25000);

it('Free keeps new cattle and calf records local through resume events without creating upload ownership', async () => {
  const device = await enterBrowser(undefined, users[3]);
  const cow = await create(device, 'cattle');
  const calf = await create(device, 'calves');
  expect(cow.animalUid).toMatch(/^[a-f0-9-]{36}$/);
  expect(calf.animalUid).toMatch(/^[a-f0-9-]{36}$/);
  expect(cow.animalUid).not.toBe(calf.animalUid);
  const view = await mountList('cattle');
  fireEvent(window, new Event('online'));
  fireEvent(window, new Event('focus'));
  await retry(device, 'cattle');
  await retry(device, 'calves');
  expect(await cloudRows('cattle')).toEqual([]);
  expect(await cloudRows('calves')).toEqual([]);
  for (const [kind, record] of [['cattle', cow], ['calves', calf]] as const) {
    const stored = await device.repository.getRecordById(kind, record.id);
    expect(stored?.animalSyncOrigin).toBeUndefined();
  }
  view.unmount();
  const calfView = await mountList('calves');
  await waitFor(() => expect(screen.queryAllByText(calfInput.name).length).toBeGreaterThan(0));
  expect(screen.queryAllByText(/クラウド同期を保留している子牛が|^同期保留$/)).toHaveLength(0);
  expect(requests.filter(request => /^\/api\/(?:cattle|calves)\/record-sync/.test(request.pathname))).toEqual([]);
  calfView.unmount();
}, 20000);

it('manual calf submission retries retain the same UID; legacy edits do not assign one', async () => {
  const device = await enterBrowser(undefined, users[3]);
  const saved = await device.calves.createCalf(calfInput, 'submission-one');
  const repeated = await device.calves.createCalf(calfInput, 'submission-one');
  expect(repeated.animalUid).toBe(saved.animalUid);
  expect(await device.repository.getAllRecords('calves')).toHaveLength(1);
  const edited = await edit(device, 'calves', saved.id, 'edited calf');
  expect(edited.animalUid).toBe(saved.animalUid);
  const old = await device.repository.saveRecord('cattle', { ...cattleInput, id: 77 });
  expect((await edit(device, 'cattle', old.id, 'legacy cow')).animalUid).toBeUndefined();
});
it.each(['cattle', 'calves'] as const)('%s: remote UID mismatch, omission and duplicate never replace a confirmed local record', async kind => {
  const pc = await enterBrowser(undefined, users[0]);
  const saved = await create(pc, kind);
  const original = await pc.repository.getRecordById(kind, saved.id);
  const [remote] = await cloudRows(kind);
  const changed = { ...remote, name: 'must not import', updatedAt: '2099-01-01T00:00:00.000Z', cloudUpdatedAt: '2099-01-01T00:00:00.000Z' };
  for (const wire of [
    [{ ...changed, animalUid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
    [{ ...changed, animalUid: undefined, deletedAt: changed.updatedAt }],
    [changed, { ...changed, id: 'different-stable-id' }],
  ]) {
    await fs.writeFile(path.join(root, file(kind)), JSON.stringify(wire));
    await pull(pc, kind);
    expect(await pc.repository.getAllRecords(kind)).toEqual([original]);
  }
});

it('migration inspection reads independent PC/phone/cloud ledgers without changing any originals', async () => {
  const pc = await enterBrowser(undefined, users[0]);
  const savedCow = await create(pc, 'cattle');
  const savedCalf = await create(pc, 'calves');
  const { captureDeviceAnimalMigrationSnapshot: pcCapture, captureCloudAnimalMigrationSnapshot: cloudCapture } = await import('./animalUidMigrationCapture');
  const pcBefore = [await pc.repository.getAllRecords('cattle'), await pc.repository.getAllRecords('calves')];
  const beforeCloud = await Promise.all([raw(file('cattle')), raw(file('calves'))]);
  // Include a pending source row and a tombstone without exporting unrelated private content.
  await pc.repository.saveRecord('calves', { id: 99, calfNumber: 'TEMP-OLD', cloudSyncPending: true,
    animalSyncOrigin: { ownerId: 'private-queue-owner' }, note: 'private note' });
  const pcAll = await pc.repository.getAllRecords('calves');
  const pcSnapshot = await pcCapture('pc', farmId);
  expect(pcSnapshot.calves).toHaveLength(2);
  expect(pcSnapshot.calves.find(row => row.id === 99)).toMatchObject({ animalSyncOrigin: true, cloudSyncPending: true });
  expect(JSON.stringify(pcSnapshot)).not.toContain('private');
  expect(await pc.repository.getAllRecords('cattle')).toEqual(pcBefore[0]);
  expect(await pc.repository.getAllRecords('calves')).toEqual(pcAll);
  const cloudSnapshot = await cloudCapture(farmId);
  expect(cloudSnapshot.cattle[0].animalUid).toBe(savedCow.animalUid);
  expect(cloudSnapshot.calves[0].animalUid).toBe(savedCalf.animalUid);
  expect(await Promise.all([raw(file('cattle')), raw(file('calves'))])).toEqual(beforeCloud);
  const phone = await enterBrowser(undefined, users[1]);
  await pull(phone, 'cattle');
  await pull(phone, 'calves');
  const { captureDeviceAnimalMigrationSnapshot: phoneCapture } = await import('./animalUidMigrationCapture');
  const phoneSnapshot = await phoneCapture('phone', farmId);
  const { planAnimalUidMigration } = await import('./animalUidMigrationPlan');
  const report = planAnimalUidMigration(farmId, [pcSnapshot, phoneSnapshot, cloudSnapshot]);
  expect(report.groups.filter(g => g.status === 'consistent-uid')).toHaveLength(2);
  expect(report.groups.filter(g => g.reasons.includes('pending-or-unconfirmed'))).toHaveLength(1);
  expect(report.canWrite).toBe(false);
  expect(await Promise.all([raw(file('cattle')), raw(file('calves'))])).toEqual(beforeCloud);
}, 20000);

it('migration inspection rejects missing cloud file without creating it, but preserves an explicit empty ledger', async () => {
  await enterBrowser(undefined, users[0]);
  const { captureCloudAnimalMigrationSnapshot } = await import('./animalUidMigrationCapture');
  const original = await captureCloudAnimalMigrationSnapshot(farmId);
  expect(original).toMatchObject({ complete: true, calves: [], cattle: [] });
  await fs.unlink(path.join(root, file('calves')));
  await expect(captureCloudAnimalMigrationSnapshot(farmId)).rejects.toThrow('未作成');
  await expect(fs.stat(path.join(root, file('calves')))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await raw(file('cattle'))).toBe('[]');
  await fs.writeFile(path.join(root, file('calves')), 'broken-json');
  await expect(captureCloudAnimalMigrationSnapshot(farmId)).rejects.toThrow('安全に読み取れません');
  expect(await raw(file('calves'))).toBe('broken-json');
});

it('migration inspection reads only authenticated farm and preserves cloud tombstones, rejects wrong local farm and Free cloud capture', async () => {
  await enterBrowser(undefined, users[0]);
  const { captureCloudAnimalMigrationSnapshot, captureDeviceAnimalMigrationSnapshot } = await import('./animalUidMigrationCapture');
  await fs.writeFile(path.join(root, file('calves')), JSON.stringify([
    { id: 'deleted-one', deletedAt: '2026-01-01', animalUid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', note: 'private' },
  ]));
  const result = await captureCloudAnimalMigrationSnapshot(farmId);
  expect(result.calves).toEqual([{ id: 'deleted-one', deletedAt: '2026-01-01', animalUid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }]);
  await expect(captureCloudAnimalMigrationSnapshot(otherFarmId)).rejects.toThrow('農場管理者');
  await expect(captureDeviceAnimalMigrationSnapshot('pc', otherFarmId)).rejects.toThrow('農場管理者');
  const other = await nativeFetch(origin + '/api/animal-uid-migration/snapshot', { headers: { Authorization: 'Bearer ' + createToken(authUser(users[2])) } });
  expect(other.status).toBe(200);
  expect(await other.json()).toMatchObject({ farmId: otherFarmId, calves: [{ id: 'manual-calf:other' }] });
  const free = await nativeFetch(origin + '/api/animal-uid-migration/snapshot', { headers: { Authorization: 'Bearer ' + createToken(authUser(users[3])) } });
  expect(free.status).toBe(403);
  const unauthenticated = await nativeFetch(origin + '/api/animal-uid-migration/snapshot');
  expect(unauthenticated.status).toBe(401);
});

it('migration authentication does not initialize an absent users file', async () => {
  const original = await raw('users.json');
  await fs.unlink(path.join(root, 'users.json'));
  try {
    const response = await nativeFetch(origin + '/api/animal-uid-migration/snapshot', { headers: { Authorization: 'Bearer ' + createToken(authUser(users[0])) } });
    expect(response.status).toBe(401);
    await expect(fs.stat(path.join(root, 'users.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await fs.writeFile(path.join(root, 'users.json'), original); }
});

it('migration device inspection does not create a missing IndexedDB or upgrade an older database', async () => {
  vi.resetModules();
  const factory = new IDBFactory();
  vi.stubGlobal('indexedDB', factory);
  signIn(users[0]);
  const { captureDeviceAnimalMigrationSnapshot } = await import('./animalUidMigrationCapture');
  const name = 'farmpro-local-farm-' + encodeURIComponent(farmId);
  await expect(captureDeviceAnimalMigrationSnapshot('pc', farmId)).rejects.toThrow('未作成');
  expect(await factory.databases()).toEqual([]);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('cattle', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  await expect(captureDeviceAnimalMigrationSnapshot('pc', farmId)).rejects.toThrow('揃っていません');
  expect(await factory.databases()).toEqual([{ name, version: 1 }]);
});

it('historical cloud inspection accounts for both legacy ledgers and both snapshot files without migrating them', async () => {
  const pc = await enterBrowser(undefined, users[0]);
  await create(pc, 'cattle');
  await create(pc, 'calves');
  const folder = path.join(root, 'farms', farmId);
  const stamp = '2026-07-01T00:00:00.000Z';
  const files: Record<string, string> = {
    'cattle.json': JSON.stringify([{ ...cattleInput, id: 77, note: 'private legacy note' }]),
    'calves.json': JSON.stringify([{ ...calfInput, id: 77 }]),
    'cloudSnapshot.json': JSON.stringify({ savedAt: stamp, snapshot: { format:'farmpro-backup', schemaVersion:4,
      appVersion:'old', exportedAt:stamp, farm:{ id:farmId, name:'private farm' }, stores:{
        cattle:[{ ...cattleInput, id: 11 }], calves:[{ ...calfInput, id: 11, cloudSyncPending:true, animalSyncAttempt:{ secret:'private queue' } }],
      } } }),
    [`cloudSnapshot-${farmId}.json`]: JSON.stringify({ savedAt: stamp, revision:1, snapshot: { format:'farmpro-backup',
      schemaVersion:5, appVersion:'new', exportedAt:stamp, farm:{ id:farmId, name:'private farm' },
      stores:{ cattle:[], calves:[{ id:90, identificationNumber:'9999999999', birthday:'2025-01-01' }] } } }),
  };
  const originalLegacy = await raw(`farms/${farmId}/cattle.json`);
  for (const [name, bytes] of Object.entries(files)) await fs.writeFile(path.join(folder,name), bytes);
  const beforeCloud = await Promise.all([raw(file('cattle')), raw(file('calves'))]);
  try {
    const { captureHistoricalCloudAnimalInspection } = await import('./animalUidMigrationCapture');
    const { auditHistoricalCloudAnimals } = await import('./animalUidHistoricalAudit');
    const capture = await captureHistoricalCloudAnimalInspection(farmId);
    expect(capture.sources).toHaveLength(8);
    expect(JSON.stringify(capture)).not.toContain('private');
    const report = auditHistoricalCloudAnimals(farmId,capture);
    expect(report.historicalRowCount).toBe(5);
    expect(report.findings.filter(f => f.status === 'corroborated-review-only')).toHaveLength(3);
    expect(report.findings.filter(f => f.reasons.includes('historical-pending'))).toHaveLength(1);
    expect(report.findings.filter(f => f.status === 'not-found-in-current')).toHaveLength(1);
    expect(report.canWrite).toBe(false);
    for (const [name, bytes] of Object.entries(files)) expect(await fs.readFile(path.join(folder,name),'utf8')).toBe(bytes);
    expect(await Promise.all([raw(file('cattle')), raw(file('calves'))])).toEqual(beforeCloud);
  } finally { await fs.writeFile(path.join(folder,'cattle.json'), originalLegacy); }
});

it('historical cloud inspection never copies a legacy snapshot and distinguishes missing, null, corrupt, and foreign data', async () => {
  await enterBrowser(undefined, users[0]);
  const folder = path.join(root, 'farms', farmId);
  const scoped = path.join(folder,`cloudSnapshot-${farmId}.json`);
  const legacy = path.join(folder,'cloudSnapshot.json');
  const { captureHistoricalCloudAnimalInspection } = await import('./animalUidMigrationCapture');
  let captured = await captureHistoricalCloudAnimalInspection(farmId);
  expect(captured.sources.filter(s => s.source === 'scoped-snapshot' || s.source === 'legacy-snapshot').every(s => s.status === 'missing')).toBe(true);
  await expect(fs.stat(scoped)).rejects.toMatchObject({ code:'ENOENT' });
  await fs.writeFile(legacy, 'null');
  captured = await captureHistoricalCloudAnimalInspection(farmId);
  expect(captured.sources.filter(s => s.source === 'legacy-snapshot').every(s => s.status === 'empty-placeholder')).toBe(true);
  const stamp = '2026-07-01T00:00:00.000Z';
  const valid = { snapshot:{ format:'farmpro-backup', schemaVersion:4, appVersion:'old', exportedAt:stamp,
    farm:{ id:farmId }, stores:{ cattle:[{ id:10, earTag:'9999' }] } } };
  await fs.writeFile(legacy, JSON.stringify(valid));
  captured = await captureHistoricalCloudAnimalInspection(farmId);
  expect(captured.sources.find(s => s.source === 'legacy-snapshot' && s.ledger === 'cattle')).toMatchObject({ status:'present', rows:[{ id:10, earTag:'9999' }] });
  expect(captured.sources.find(s => s.source === 'legacy-snapshot' && s.ledger === 'calves')?.status).toBe('missing');
  await expect(fs.stat(scoped)).rejects.toMatchObject({ code:'ENOENT' });
  await fs.writeFile(scoped,'broken-json');
  await fs.writeFile(legacy,JSON.stringify({ snapshot:{ ...valid.snapshot, farm:{ id:otherFarmId } } }));
  const foreignBytes = await fs.readFile(legacy,'utf8');
  captured = await captureHistoricalCloudAnimalInspection(farmId);
  expect(captured.sources.filter(s => s.source === 'scoped-snapshot').every(s => s.status === 'unavailable' && s.rows === undefined)).toBe(true);
  expect(captured.sources.filter(s => s.source === 'legacy-snapshot').every(s => s.status === 'farm-unverified' && s.rows === undefined)).toBe(true);
  expect(await fs.readFile(scoped,'utf8')).toBe('broken-json');
  expect(await fs.readFile(legacy,'utf8')).toBe(foreignBytes);
});

it('offline promotion is retried after source arrives; other device never adopts a numeric calf ID', async () => {
  const pc = await enterBrowser(undefined, users[0]);
  window.history.replaceState(null, '', '/');
  online = false;
  const calf = await pc.calves.createCalf(calfInput);
  const cow = await pc.calves.promoteCalf(String(calf.id));
  expect(cow.animalUid).toBe(calf.animalUid);
  expect(cow.sourceCalfSyncId).toBe((calf as Animal).syncRecordId);
  online = true;
  expect(await retry(pc,'cattle')).toBe(0);
  expect(await cloudRows('cattle')).toHaveLength(0);
  expect(await retry(pc,'calves')).toBe(1);
  expect(await retry(pc,'cattle')).toBe(1);
  expect(await cloudRows('cattle')).toHaveLength(1);
  expect(await cloudRows('calves')).toHaveLength(1);
  const phone = await enterBrowser(undefined,users[1]);
  await phone.repository.saveRecord('calves',{id:calf.id,calfNumber:'OTHER',name:'unrelated',
    identificationNumber:'9999999999',birthday:'2026-01-01'});
  let cows = await pull(phone,'cattle');
  expect(cows).toHaveLength(1);
  expect(cows[0]).not.toHaveProperty('sourceCalfId');
  const calves = await pull(phone,'calves');
  const source = calves.find(row=>row.animalUid===calf.animalUid);
  expect(source).toBeDefined();
  expect(source!.id).not.toBe(calf.id);
  cows = await pull(phone,'cattle');
  expect(cows).toHaveLength(1);
  expect(cows[0]).toMatchObject({sourceCalfId:source!.id,sourceCalfSyncId:cow.sourceCalfSyncId});
  expect(await phone.repository.getRecordById('calves',source!.id)).toMatchObject({promotedCattleId:cows[0].id,managementStatus:'牛台帳へ移行済み'});
});

it('confirmed promotion interrupted after cow save is completed on another device, without duplicate records', async () => {
  const pc = await enterBrowser(undefined,users[0]);
  window.history.replaceState(null,'','/');
  const calf = await pc.calves.createCalf(calfInput);
  const cow = await pc.cattle.createCattle({...cattleInput,earTag:calf.calfNumber,
    identificationNumber:calf.identificationNumber,name:calf.name,birthday:calf.birthday,
    stage:'育成牛',sourceCalfId:calf.id},calf.animalUid);
  expect(cow.cloudSyncPending).toBe(false);
  expect((await cloudRows('calves'))[0].managementStatus).toBe('育成中');
  const phone = await enterBrowser(undefined,users[1]);
  await phone.repository.saveRecord('cattle',{id:cow.id,earTag:'OTHER-COW',identificationNumber:'9999999999',name:'unrelated',birthday:'2024-01-01'});
  const importedCalves = await pull(phone,'calves');
  const imported = importedCalves.find(row=>row.animalUid===calf.animalUid)!;
  const importedCows = await pull(phone,'cattle');
  const target = importedCows.find(row=>row.animalUid===calf.animalUid)!;
  expect(target.id).not.toBe(cow.id);
  expect(await retry(phone,'calves')).toBe(1);
  expect((await cloudRows('calves'))[0].managementStatus).toBe('牛台帳へ移行済み');
  expect(await phone.repository.getRecordById('calves',imported.id)).toMatchObject({promotedCattleId:target.id,managementStatus:'牛台帳へ移行済み',cloudSyncPending:false});
  expect(await retry(phone,'calves')).toBe(0);
  expect(await cloudRows('cattle')).toHaveLength(1);
  expect(await cloudRows('calves')).toHaveLength(1);
  await expect(phone.calves.updateCalf(String(imported.id),calfInput)).rejects.toThrow('移行状態');
});

it('calf treatment keeps a portable link across devices and promotion, not a reused local ID or tag', async () => {
  const pc = await enterBrowser(undefined,users[0]);
  window.history.replaceState(null,'','/calves');
  const calf = await pc.calves.createCalf(calfInput);
  const input = {recordType:'投薬',targetNumber:calf.calfNumber,targetName:calf.name,
    targetCalfId:String(calf.id),targetCalfNumber:calf.calfNumber,
    symptom:'',diagnosis:'',treatmentDate:'2026-10-01',medicine:'fixture',dosage:'1',
    withdrawalEndDate:'',veterinarian:'',progress:'',note:'original history'};
  const treatment = await pc.treatments.createTreatment(input);
  expect(treatment).toMatchObject({targetAnimalUid:calf.animalUid,targetAnimalKind:'calf',cloudSyncPending:false});
  const cloudFile = `farms/${farmId}/treatments-sync.json`;
  const before = await raw(cloudFile);
  expect(JSON.parse(before)[0]).not.toHaveProperty('targetCalfId');
  expect(JSON.parse(before)[0].targetAnimalSyncId).toBe((calf as Animal).syncRecordId);
  const cow = await pc.calves.promoteCalf(String(calf.id));
  const phone = await enterBrowser(undefined,users[1]);
  await phone.repository.saveRecord('calves',{id:calf.id,calfNumber:'OTHER',name:'unrelated',birthday:'2026-01-01'});
  const history = await phone.treatments.getTreatmentList();
  expect(history).toHaveLength(1);
  const {resolveTreatmentAnimal}=await import('../components/TreatmentHistory');
  expect(resolveTreatmentAnimal(history[0],{cattle:[],calves:await phone.repository.getAllRecords('calves')})).toBeNull();
  const calves = await pull(phone,'calves');
  const cows = await pull(phone,'cattle');
  const target = cows.find(row=>row.animalUid===cow.animalUid)!;
  expect(resolveTreatmentAnimal(history[0],{cattle:cows,calves})).toMatchObject({kind:'cattle',animal:{id:target.id,animalUid:cow.animalUid}});
  expect(calves.find(row=>row.animalUid===calf.animalUid)!.id).not.toBe(calf.id);
  expect(await raw(cloudFile)).toBe(before);
  await expect(phone.treatments.updateTreatment(history[0].id,{...input,targetNumber:'OTHER',targetName:'unrelated'})).rejects.toThrow('対象牛');
  expect(await raw(cloudFile)).toBe(before);
});

it('breeding history travels across two device stores without attaching to reused display labels', async()=>{
  const pc=await enterBrowser(undefined,users[0]);
  const cow=await pc.cattle.createCattle({...cattleInput,stage:'育成牛'});
  const pcBreeding=await import('./breedingApi');
  const {toCloudBreeding}=await import('./breedingSyncProtocol');
  const form=toCloudBreeding({id:'fixture',cowEarTag:cow.earTag,cowName:cow.name,heatDate:'2026-12-01',breedingStatus:'発情確認'}) as unknown as import('../types/breeding').BreedingInput;
  const saved=await pcBreeding.createBreeding(form,String(cow.id));
  expect(saved).toMatchObject({targetAnimalUid:cow.animalUid,targetAnimalKind:'cattle',cloudSyncPending:false});
  await pc.cattle.updateCattle(String(cow.id),{...cattleInput,stage:'育成牛',earTag:'FIXTURE-RENAMED',name:'変更後'});
  const phone=await enterBrowser(undefined,users[0]);
  const cows=await pull(phone,'cattle');
  const original=cows.find(row=>row.animalUid===cow.animalUid)!;
  expect(original.earTag).toBe('FIXTURE-RENAMED');
  const phoneBreeding=await import('./breedingApi');
  const history=await phoneBreeding.getBreedingList();
  expect(history).toHaveLength(1);
  const {resolveBoundBreedingCow}=await import('./breedingAnimalLink');
  const unrelated={...original,id:999,earTag:cattleInput.earTag,name:cattleInput.name,animalUid:'bbbb2222-2222-4222-8222-222222222222',syncId:'idn:9999999999'};
  expect(resolveBoundBreedingCow(history[0],[original,unrelated])).toBe(original);
  expect(resolveBoundBreedingCow(history[0],[unrelated])).toBeUndefined();
  await expect(phoneBreeding.updateBreeding(history[0].id,{...history[0],cowEarTag:'OTHER'})).rejects.toThrow('対象牛');
  const {createCalving}=await import('./calvingsApi');
  await expect(createCalving({breedingId:String(history[0].id),cattleId:'999',cowId:cattleInput.earTag,cowName:cattleInput.name,actualCalvingDate:'2026-12-18'} as import('./calvingsApi').CalvingRecord)).rejects.toThrow('共通ID');
  expect(await phone.repository.getAllRecords('calvings')).toEqual([]);
});

it('calving and calf registration use portable links across device-local ID collisions',async()=>{
  const pc=await enterBrowser(undefined,users[0]);
  const cow=await pc.cattle.createCattle(cattleInput);
  const api=await import('./calvingsApi');
  const birth=await api.createCalving({cowId:cow.earTag,cowName:cow.name,cattleId:String(cow.id),actualCalvingDate:'2026-12-18',calfName:'CALVING-FIXTURE',calfSex:'メス',birthWeightKg:30});
  expect(birth).toMatchObject({targetAnimalUid:cow.animalUid,cloudUpdatedAt:expect.any(String)});
  const registered=await api.registerCalvingToCalfLedger(birth.id!);
  expect(registered.calving).toMatchObject({calfAnimalUid:registered.calf.animalUid,registeredToCalfLedger:true,cloudUpdatedAt:expect.any(String)});
  const rawBirth=JSON.parse(await raw(`farms/${farmId}/calvings.json`))[0];
  expect(rawBirth).toMatchObject({cattleId:'',calfId:'',calfAnimalUid:registered.calf.animalUid});
  const phone=await enterBrowser(undefined,users[0]);
  await phone.repository.saveRecord('cattle',{id:cow.id,name:'別牛',earTag:'UNRELATED',animalUid:'11111111-1111-4111-8111-111111111111',syncId:'idn:1111111111'});
  await phone.repository.saveRecord('calves',{id:registered.calf.id,name:'別子牛',calfNumber:'UNRELATED',animalUid:'22222222-2222-4222-8222-222222222222',syncRecordId:'manual-calf:unrelated'});
  const cows=await pull(phone,'cattle'),calves=await pull(phone,'calves');
  const phoneApi=await import('./calvingsApi');
  await phoneApi.pullNewerCalvingRecordsFromCloud();
  const row=await phoneApi.fetchCalving(birth.id!);
  const {resolveCalvingMother,resolveCalvingChild}=await import('./calvingAnimalLink');
  expect(resolveCalvingMother(row,cows)?.animalUid).toBe(cow.animalUid);
  expect(resolveCalvingChild(row,calves)?.animalUid).toBe(registered.calf.animalUid);
  expect(row.cattleId).not.toBe(String(cow.id));expect(row.calfId).not.toBe(String(registered.calf.id));
  await expect(phoneApi.registerCalvingToCalfLedger(birth.id!)).rejects.toThrow('登録済み');
});

it('sale sync across PC and phone remaps the calf and rejects stale writes',async()=>{
 const pc=await enterBrowser(undefined,users[0]);
 const calf=await pc.calves.createCalf(calfInput);
 const api=await import('./salesApi');
 const sale=await api.createSale({...api.emptySaleInput,targetType:'子牛',targetNumber:calf.calfNumber,targetName:calf.name,birthday:calf.birthday,calfId:String(calf.id),status:'販売済み',saleDate:'2026-12-18',salePrice:'850000'});
 const fileName=`farms/${farmId}/sales-sync.json`;
 expect(JSON.parse(await raw(fileName))[0]).toMatchObject({targetAnimalUid:calf.animalUid,calfId:'',cattleId:''});
 const savedPC=browserState(pc.factory);
 const phone=await enterBrowser(undefined,users[1]);
 await phone.repository.saveRecord('calves',{id:calf.id,calfNumber:'UNRELATED',name:'別子牛',birthday:'2026-01-01'});
 const calves=await pull(phone,'calves');
 const actual=calves.find(row=>row.animalUid===calf.animalUid)!;
 expect(actual.id).not.toBe(calf.id);
 const phoneApi=await import('./salesApi');
 const [phoneSale]=await phoneApi.getSalesList();
 expect(phoneSale.calfId).toBe(String(actual.id));
 const {matchesCompletedCalfSale}=await import('./soldCalfClassificationGuard');
 expect(matchesCompletedCalfSale(actual,phoneSale)).toBe(true);
 expect(matchesCompletedCalfSale(calves.find(row=>row.id===calf.id)!,phoneSale)).toBe(false);
 await phoneApi.updateSale(phoneSale.id,{...phoneApi.recordToInput(phoneSale),memo:'phone edit'});
 const reopened=await enterBrowser(savedPC,users[0]);
 const staleApi=await import('./salesApi');
 await expect(staleApi.updateSale(sale.id,{...staleApi.recordToInput(sale),memo:'PC stale'})).rejects.toThrow();
 expect(await reopened.repository.getRecordById('sales',sale.id)).toMatchObject({memo:''});
 expect(JSON.parse(await raw(fileName))[0].memo).toBe('phone edit');
});
