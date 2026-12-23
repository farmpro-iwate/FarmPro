import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, getRecordById, saveRecordPreservingTimestamps } from '../storage/repository';
import * as repository from '../storage/repository';
import * as database from '../storage/db';
import { attachFeedBarcode, createMaster, getMasterListForPageOpen, updateMaster, restoreMissingMasters, type MasterSyncReview } from './masterApi';
import type { Master } from '../types/master';

const environment = vi.hoisted(() => ({ plan: 'standard', token: 'fixture-token', farmId: 'fixture-master-farm' }));
vi.mock('../plans/current-plan', () => ({ getCurrentFarmProPlanId: () => environment.plan }));
vi.mock('../plans/policy', () => ({ getFarmProPlan: () => ({ multiDeviceSync: environment.plan !== 'free' }) }));
vi.mock('./authClient', () => ({ getAuthToken: () => environment.token,
  getStoredAuthUser: () => ({ id: 'fixture-user', farmId: environment.farmId, plan: environment.plan }) }));

type Stored = Master & { syncId?: string; cloudUpdatedAt?: string; masterSyncFreeEditPending?: true; masterSyncPending?: true; [key: string]: unknown };
type Cloud = Omit<Stored, 'id'> & { id: string; legacyId?: number; deletedAt?: string };
const input = { category: 'feed' as const, name: 'fixture feed', note: 'A' };
const future = '2099-01-01T00:00:00.000Z';
const originalDate = '2020-01-01T00:00:00.000Z';
const marker = 'masterSyncFreeEditPending';
const unrelated = ['cattle', 'calves', 'breedings', 'calvings', 'supplyInventory', 'expenses'] as const;
let cloud: Cloud | undefined;
let requests: { method: string; body?: Cloud }[];
let rejectPut: boolean;
let delayPut: Promise<void> | undefined;
let delayGet: Promise<void> | undefined;
let alterAck: ((record: Cloud) => Cloud) | undefined;

beforeEach(async () => {
  environment.plan = 'standard'; environment.token = 'fixture-token'; environment.farmId = 'fixture-master-farm';
  cloud = undefined; requests = []; rejectPut = false; delayPut = undefined; delayGet = undefined; alterAck = undefined;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const store of ['masters', ...unrelated] as const) await clearStore(store);
  for (const store of unrelated) await saveRecordPreservingTimestamps(store, {
    id: `protected-${store}`, memo: 'unchanged', createdAt: originalDate, updatedAt: originalDate,
  });
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Cloud : undefined;
    requests.push({ method, ...(body ? { body } : {}) });
    if (method === 'GET' && String(url) === '/api/masters/record-sync') {
      const response = Response.json(cloud ? [cloud] : []);
      if (delayGet) await delayGet;
      return response;
    }
    if (method === 'PUT' && String(url).startsWith('/api/masters/record-sync/')) {
      if (rejectPut) return Response.json({ message: 'fixture rejection' }, { status: 409 });
      cloud = { ...body!, cloudUpdatedAt: new Date().toISOString() };
      const response = Response.json(alterAck ? alterAck(cloud) : cloud);
      if (delayPut) await delayPut;
      return response;
    }
    throw new Error(`Unexpected ${method} ${String(url)}`);
  }));
});

afterEach(async () => {
  environment.plan = 'standard'; environment.farmId = 'fixture-master-farm'; environment.token = 'fixture-token';
  for (const store of unrelated) expect(await getAllRecords(store)).toEqual([{
    id: `protected-${store}`, memo: 'unchanged', createdAt: originalDate, updatedAt: originalDate,
  }]);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

async function acknowledged(): Promise<Stored> {
  const created = await createMaster(input);
  const saved = await getRecordById<Stored>('masters', created.id);
  const record: Stored = { ...saved!, createdAt: '2020-01-01T00:00:00.000Z',
    unknownBusiness: { price: '00012.50', values: [null, 'kept'] } };
  await saveRecordPreservingTimestamps('masters', record);
  requests = [];
  return record;
}

describe('master Free edits survive later cloud reads', () => {
  it.each(['create', 'update'] as const)('does not send or write a %s started in a different plan/account context', async operation => {
    for (const change of ['plan', 'farm', 'token'] as const) {
      environment.plan = 'standard'; environment.farmId = 'fixture-master-farm'; environment.token = 'fixture-token';
      await clearStore('masters');
      const original = await acknowledged(); environment.plan = 'free';
      const open = database.openFarmProDatabase; let armed = true;
      const spy = vi.spyOn(database, 'openFarmProDatabase').mockImplementation(async () => {
        const db = await open();
        if (armed) {
          armed = false;
          if (change === 'plan') environment.plan = 'standard';
          else if (change === 'farm') environment.farmId = 'different-farm';
          else environment.token = 'different-token';
        }
        return db;
      });
      const action = operation === 'create' ? createMaster({ ...input, name: 'different master' }) :
        updateMaster(original.id, { ...input, note: 'started in Free' });
      await expect(action).rejects.toThrow();
      spy.mockRestore();
      expect(requests).toEqual([]);
      if (change === 'farm') expect(await getAllRecords('masters')).toEqual([]);
      environment.plan = 'standard'; environment.farmId = 'fixture-master-farm'; environment.token = 'fixture-token';
      expect(await getAllRecords('masters')).toEqual([original]);
    }
  });

  it.each(['update', 'delete'] as const)('preserves Free C when the peer %s has a later timestamp', async change => {
    const original = await acknowledged(); environment.plan = 'free';
    await updateMaster(original.id, { ...input, note: 'Free C' });
    const edited = await getRecordById<Stored>('masters', original.id);
    expect(requests).toEqual([]);
    cloud = { ...cloud!, note: 'peer B', updatedAt: future, ...(change === 'delete' ? { deletedAt: future } : {}) };
    const peer = structuredClone(cloud);
    environment.plan = 'standard';
    expect(await getMasterListForPageOpen()).toEqual([edited]);
    expect(await getRecordById('masters', original.id)).toEqual(edited);
    expect(cloud).toEqual(peer);
    expect(requests.every(request => request.method === 'GET')).toBe(true);
  });

  it('keeps the edit after a failed explicit save, then clears only its protection after an accepted save', async () => {
    const original = await acknowledged(); environment.plan = 'free';
    await updateMaster(original.id, { ...input, note: 'Free C' });
    environment.plan = 'pro'; rejectPut = true;
    await updateMaster(original.id, { ...input, note: 'explicit C' });
    const pending = await getRecordById<Stored>('masters', original.id);
    cloud = { ...cloud!, note: 'peer later', updatedAt: future };
    expect(await getMasterListForPageOpen()).toEqual([pending]);
    rejectPut = false;
    await updateMaster(original.id, { ...input, note: 'confirmed C' });
    const confirmed = await getRecordById<Stored>('masters', original.id);
    expect(confirmed).toMatchObject({ id: original.id, syncId: original.syncId, note: 'confirmed C',
      createdAt: original.createdAt, unknownBusiness: original.unknownBusiness });
    expect(confirmed).not.toHaveProperty(marker);
    expect(requests.filter(request => request.method === 'PUT').every(request => !(marker in request.body!))).toBe(true);
    cloud = { ...cloud!, note: 'next ordinary peer edit', updatedAt: future };
    expect((await getMasterListForPageOpen())[0].note).toBe('next ordinary peer edit');
  });

  it.each(['edit', 'delete'] as const)('does not let a late paid acknowledgement undo a subsequent local %s', async action => {
    const original = await acknowledged();
    let release!: () => void; delayPut = new Promise(resolve => { release = resolve; });
    const pending = updateMaster(original.id, { ...input, note: 'paid B' });
    await vi.waitFor(() => expect(requests.some(request => request.method === 'PUT')).toBe(true));
    environment.plan = 'free';
    await updateMaster(original.id, { ...input, note: 'Free C after B request' });
    if (action === 'delete') await repository.deleteRecord('masters', original.id);
    const edited = await getRecordById<Stored>('masters', original.id);
    environment.plan = 'standard';
    release(); await pending;
    expect(await getRecordById('masters', original.id)).toEqual(edited);
  });

  it.each(['update', 'delete'] as const)('checks the current original after a delayed cloud %s response', async action => {
    const original = await acknowledged();
    cloud = { ...cloud!, note: 'peer B', updatedAt: future, ...(action === 'delete' ? { deletedAt: future } : {}) };
    let release!: () => void; delayGet = new Promise(resolve => { release = resolve; });
    let snapshotTaken!: () => void; const snapshot = new Promise<void>(resolve => { snapshotTaken = resolve; });
    const read = repository.getAllRecords;
    vi.spyOn(repository, 'getAllRecords').mockImplementation(async (...args) => {
      const rows = await read(...args);
      if (args[0] === 'masters') snapshotTaken();
      return rows as never;
    });
    const pending = getMasterListForPageOpen(); await snapshot;
    environment.plan = 'free';
    await updateMaster(original.id, { ...input, note: 'Free C after read started' });
    const edited = await getRecordById<Stored>('masters', original.id);
    environment.plan = 'standard';
    release(); await pending;
    expect(await getRecordById('masters', original.id)).toEqual(edited);
  });

  it.each(['tombstone', 'id', 'content'] as const)('keeps Free protection when a 200 ACK has invalid %s', async kind => {
    const original = await acknowledged(); environment.plan = 'free';
    await updateMaster(original.id, { ...input, note: 'Free C' });
    environment.plan = 'standard';
    alterAck = record => kind === 'tombstone' ? { ...record, deletedAt: future } :
      kind === 'id' ? { ...record, id: 'different-id' } : { ...record, note: 'unaccepted value' };
    await updateMaster(original.id, { ...input, note: 'explicit C' });
    const pending = await getRecordById<Stored>('masters', original.id);
    expect(pending).toMatchObject({ note: 'explicit C', [marker]: true, unknownBusiness: original.unknownBusiness });
    cloud = { ...cloud!, note: 'peer B', updatedAt: future, deletedAt: future };
    expect(await getMasterListForPageOpen()).toEqual([pending]);
  });

  it('keeps Free-only creation and editing local, including a same-name peer on upgrade', async () => {
    environment.plan = 'free';
    const local = await createMaster(input); await updateMaster(local.id, { ...input, note: 'local C' });
    const edited = await getRecordById<Stored>('masters', local.id);
    expect(requests).toEqual([]);
    cloud = { ...input, id: 'master:feed:fixture%20feed', active: true, note: 'same-name peer',
      createdAt: future, updatedAt: future, cloudUpdatedAt: future };
    environment.plan = 'standard';
    expect(await getMasterListForPageOpen()).toEqual([edited]);
    expect(requests.every(request => request.method === 'GET')).toBe(true);
  });
});

describe('master batch receive identity safety', () => {
  const seed = (id: number, name: string, syncId: string): Stored => ({
    id, category: 'feed', name, syncId, active: true,
    createdAt: originalDate, updatedAt: originalDate,
  });
  const remote = (id: string, name: string, legacyId: number): Cloud => ({
    id, category: 'feed', name, legacyId, active: true,
    createdAt: future, updatedAt: future, cloudUpdatedAt: future,
  });
  function receive(rows: Cloud[]) {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(rows)));
  }

  it('imports every new row when a preferred ID overlaps the fallback sequence, and repeated pulls are idempotent', async () => {
    const existing = [seed(1, 'fixture existing A', 'existing-a'), seed(2, 'fixture existing B', 'existing-b')];
    for (const row of existing) await saveRecordPreservingTimestamps('masters', row);
    receive([remote('new-a', 'fixture new A', 3), remote('new-b', 'fixture new B', 1),
      remote('new-c', 'fixture new C', 3)]);
    await getMasterListForPageOpen();
    const rows = await getAllRecords<Stored>('masters');
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map(row => row.id)).size).toBe(5);
    expect(rows.map(row => row.syncId).sort()).toEqual(['existing-a', 'existing-b', 'new-a', 'new-b', 'new-c']);
    for (const row of existing) expect(await getRecordById('masters', row.id)).toEqual(row);
    await getMasterListForPageOpen();
    expect(await getAllRecords<Stored>('masters')).toEqual(rows);
  });

  it.each(['update', 'delete'] as const)('preserves ambiguous existing sync IDs during remote %s', async action => {
    const existing = [seed(1, 'fixture first', 'ambiguous'), seed(2, 'fixture second', 'ambiguous')];
    for (const row of existing) await saveRecordPreservingTimestamps('masters', row);
    receive([{ ...remote('ambiguous', 'fixture first', 1), ...(action === 'delete' ? { deletedAt: future } : {}) }]);
    await getMasterListForPageOpen();
    expect(await getAllRecords<Stored>('masters')).toEqual(existing);
  });

  it('does not replace a different existing sync ID just because its name matches', async () => {
    const existing = seed(1, 'fixture same name', 'original-id');
    await saveRecordPreservingTimestamps('masters', existing);
    receive([remote('different-id', existing.name, 1)]);
    await getMasterListForPageOpen();
    expect(await getAllRecords<Stored>('masters')).toEqual([existing]);
  });

  it('does not arbitrarily merge ambiguous names or duplicate remote identities', async () => {
    const existing = [seed(1, 'fixture same name', 'first'), seed(2, 'fixture same name', 'second')];
    for (const row of existing) await saveRecordPreservingTimestamps('masters', row);
    receive([remote('first', 'fixture same name', 1), remote('duplicate', 'fixture new A', 3),
      remote('duplicate', 'fixture new B', 4)]);
    await getMasterListForPageOpen();
    expect(await getAllRecords<Stored>('masters')).toEqual(existing);
  });
});

describe('master record receipt and explicit create-only recovery', () => {
  const seed = (id: number, name: string, syncId: string, extra: Partial<Stored> = {}): Stored => ({
    id, category: 'feed', name, syncId, active: true, cloudUpdatedAt: originalDate,
    createdAt: originalDate, updatedAt: originalDate, ...extra,
  });
  const remote = (id: string, name: string, extra: Partial<Cloud> = {}): Cloud => ({
    id, category: 'feed', name, active: true, createdAt: originalDate, updatedAt: originalDate,
    cloudUpdatedAt: originalDate, ...extra,
  });
  let cloudRows: Cloud[];
  let posts: Cloud[];
  let refusePost: boolean;
  beforeEach(() => {
    cloudRows = []; posts = []; refusePost = false;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if ((!init?.method || init.method === 'GET') && String(url) === '/api/masters/record-sync') return Response.json(cloudRows);
      if (init?.method === 'POST' && String(url) === '/api/masters/record-sync/create-only') {
        const row = JSON.parse(String(init.body)) as Cloud;
        posts.push(row);
        if (refusePost) return Response.json({ message: 'conflict' }, { status: 409 });
        const saved = { ...row, cloudUpdatedAt: future };
        cloudRows.push(saved);
        return Response.json(saved);
      }
      throw new Error('unexpected request');
    }));
  });

  async function readReview() {
    let review: MasterSyncReview | undefined;
    await getMasterListForPageOpen(undefined, value => { review = value; });
    return review!;
  }

  it('only proposes acknowledged unique missing local records and never uploads during receipt', async () => {
    const missing = seed(1, 'missing', 'missing-id');
    const duplicate1 = seed(2, 'duplicate', 'duplicate-id');
    const duplicate2 = seed(3, 'duplicate', 'duplicate-id');
    const tombstone = seed(4, 'old name','deleted-id', { masterSyncFreeEditPending: true });
    const protectedRow = seed(5, 'pending local', 'pending-id', { masterSyncPending: true });
    const sameName = seed(6, 'same name','local-id');
    const unverified = seed(7, 'unknown','unknown-id',{cloudUpdatedAt:undefined});
    const local = [missing,duplicate1,duplicate2,tombstone,protectedRow,sameName,unverified];
    for (const row of local) await saveRecordPreservingTimestamps('masters', row);
    cloudRows = [remote('different-id','same name'), remote('deleted-id','old name',{deletedAt:future})];
    const review = await readReview();
    expect(review.candidates).toEqual([expect.objectContaining({id:1,name:'missing',syncId:'missing-id'})]);
    expect(review.held).toBe(6);
    expect(posts).toEqual([]);
    expect(await getAllRecords<Stored>('masters')).toEqual(local);
    const count = await restoreMissingMasters(review.candidates);
    expect(count).toBe(1);
    expect(posts).toEqual([expect.objectContaining({id:'missing-id',name:'missing',legacyId:1})]);
    expect(await getRecordById('masters',1)).toEqual({...missing,cloudUpdatedAt:future});
    expect((await readReview()).candidates).toEqual([]);
    expect(await getAllRecords<Stored>('masters')).toHaveLength(7);
  });

  it('rejects a stale review when a peer creates or tombstones a row, or the local record changes', async () => {
    const local = seed(1,'missing','missing-id');
    await saveRecordPreservingTimestamps('masters',local);
    const review = await readReview();
    cloudRows = [remote('different-id','missing',{deletedAt:future})];
    await expect(restoreMissingMasters(review.candidates)).rejects.toThrow(/同期状態/);
    cloudRows=[];
    await saveRecordPreservingTimestamps('masters',{...local,note:'edited'});
    await expect(restoreMissingMasters(review.candidates)).rejects.toThrow(/同期状態/);
    expect(posts).toEqual([]);
  });

  it('halts on a server create-only conflict without overwriting or removing local rows', async () => {
    const original = [seed(1,'missing A','missing-a'),seed(2,'missing B','missing-b')];
    for (const row of original) await saveRecordPreservingTimestamps('masters',row);
    const review = await readReview();
    refusePost=true;
    await expect(restoreMissingMasters(review.candidates)).rejects.toThrow(/0件/);
    expect(posts).toHaveLength(1);
    expect(await getAllRecords('masters')).toEqual(original);
  });

  it('uses a warning without recovery candidates when the cloud read fails', async () => {
    const local=seed(1,'local only','local-id');
    await saveRecordPreservingTimestamps('masters',local);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status:503}));
    const review=await readReview();
    expect(review.error).toBeTruthy();
    expect(review.candidates).toEqual([]);
    expect(await getAllRecords('masters')).toEqual([local]);
    expect(posts).toEqual([]);
  });
});

it('preserves an unacknowledged paid master edit from subsequent cloud reloads', async () => {
  const original=await acknowledged();
  rejectPut=true;
  await updateMaster(original.id,{...input,note:'paid pending'});
  const pending=await getRecordById<Stored>('masters',original.id);
  expect(pending?.masterSyncPending).toBe(true);
  cloud={...cloud!,note:'remote value',updatedAt:future};
  expect(await getMasterListForPageOpen()).toEqual([pending]);
  expect(requests.filter(row=>row.method==='PUT').every(row=>!('masterSyncPending' in row.body!))).toBe(true);
});


it('stores JAN separately and refuses duplicate JAN on the current device; legacy code is preserved', async () => {
  const barcode = '4901234567894';
  const created = await createMaster({ ...input, code: 'FEED-1', barcode });
  expect(cloud?.barcode).toBe(barcode);
  expect(cloud?.code).toBe('FEED-1');
  const saved = await getRecordById<Stored>('masters', created.id);
  expect(saved?.barcode).toBe(barcode);
  // Simulate receiving on a separate device with no local master row.
  await clearStore('masters');
  const received = await getMasterListForPageOpen('feed');
  expect(received[0]).toMatchObject({ barcode, code: 'FEED-1' });
  environment.plan = 'free';
  await expect(createMaster({ ...input, name: 'different name', barcode })).rejects.toThrow(/JAN/);
  await expect(createMaster({ ...input, name: 'invalid barcode', barcode: '4901234567890' })).rejects.toThrow(/JAN/);
  expect(await getAllRecords('masters')).toHaveLength(1);
  const edited = await updateMaster(received[0].id, {...input, code: 'FEED-2'});
  expect(edited.barcode).toBe(barcode);
  expect(edited.code).toBe('FEED-2');
});

it('attaches JAN without losing existing content and never replaces an assigned JAN', async () => {
  const original = await acknowledged();
  const attached = await attachFeedBarcode(original.id, original.name, '4901234567894');
  expect(attached).toMatchObject({ barcode: '4901234567894', note: original.note, unknownBusiness: original.unknownBusiness });
  expect(cloud?.barcode).toBe('4901234567894');
  await expect(attachFeedBarcode(original.id, original.name, '00000017')).rejects.toThrow(/状態が変わりました/);
  expect((await getRecordById<Stored>('masters', original.id))?.barcode).toBe('4901234567894');
});

it('preserves manufacturer code through cloud receipt and prevents duplicate on device', async () => {
  const created = await createMaster({...input,code:'INTERNAL',barcode:'*322248*'});
  expect(created.barcode).toBe('CODE39:322248');
  expect(cloud?.barcode).toBe('CODE39:322248');
  await clearStore('masters');
  const received = await getMasterListForPageOpen('feed');
  expect(received[0]).toMatchObject({barcode:'CODE39:322248',code:'INTERNAL'});
  environment.plan = 'free';
  await expect(createMaster({...input,name:'different name',barcode:'CODE39:322248'})).rejects.toThrow(/バーコード/);
  expect(await getAllRecords('masters')).toHaveLength(1);
});
