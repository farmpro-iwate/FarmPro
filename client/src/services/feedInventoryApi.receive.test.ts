import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as repository from '../storage/repository';
import { getFeedInventoryList, emptyFeedInventoryInput, stocktakeLedgerVersion, prepareStocktakeCommit, commitStocktake, type FeedInventoryRecord } from './feedInventoryApi';

const session = vi.hoisted(() => ({
  user: { id: 'feed-receive-owner-a', farmId: 'feed-receive-farm-a' },
  token: 'fixture-token-a',
  plan: 'standard' as 'free' | 'standard',
}));
vi.mock('./authClient', () => ({
  getAuthToken: () => session.token,
  getStoredAuthUser: () => session.user,
}));
vi.mock('../plans/current-plan', () => ({ getCurrentFarmProPlanId: () => session.plan }));

type Row = FeedInventoryRecord & { syncRecordId?: string; cloudSyncPending?: boolean; cloudUpdatedAt?: string };
const before = '2026-01-01T01:00:00.000Z';
const later = '2026-01-02T01:00:00.000Z';
const owner = { id: 'feed-receive-owner-a', farmId: 'feed-receive-farm-a' };
const other = { id: 'feed-receive-owner-b', farmId: 'feed-receive-farm-b' };
const row = (id: string, props: Partial<Row> = {}): Row => ({
  ...emptyFeedInventoryInput, transactionDate: '2026-01-01', transactionType: '出庫',
  feedName: '検証用飼料', quantity: '20', id, createdAt: before, updatedAt: before,
  cloudUpdatedAt: before, cloudSyncPending: false, ...props,
});
const read = () => repository.getAllRecords<Row>('feedInventory');
const save = (r: Row) => repository.saveRecordPreservingTimestamps('feedInventory', r);
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  session.token = 'fixture-token-a'; session.plan = 'standard';
  for (const user of [owner, other]) {
    session.user = user;
    await repository.clearStore('feedInventory');
  }
  session.user = owner;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('feed stock receipt', () => {
  it('receives one missing movement once, and does not replace an unrelated local ID', async () => {
    const local = row('same-local-key', { syncRecordId: 'feed-inventory:other', quantity: '7' });
    await save(local);
    const remote = row('feed-inventory:same-local-key', { cloudUpdatedAt: later });
    vi.mocked(fetch).mockImplementation(async () => Response.json([remote]));
    await getFeedInventoryList();
    await getFeedInventoryList();
    const rows = await read();
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.id === local.id)).toEqual(local);
    const imported = rows.find(r => r.syncRecordId === remote.id);
    expect(imported).toMatchObject({ quantity: '20', cloudUpdatedAt: later });
    expect(imported?.id).not.toBe(local.id);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
  });

  it('updates an existing synchronized movement by sync ID only when the cloud revision advances', async () => {
    const local = row('different-device-local-key', { syncRecordId: 'feed-inventory:shared', quantity: '7' });
    await save(local);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json([row(local.syncRecordId!, { quantity: '88', cloudUpdatedAt: before })]));
    await getFeedInventoryList();
    expect(await read()).toEqual([local]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json([row(local.syncRecordId!, { quantity: '20', cloudUpdatedAt: later })]));
    await getFeedInventoryList();
    expect(await read()).toEqual([expect.objectContaining({
      id: local.id, syncRecordId: local.syncRecordId, quantity: '20', cloudUpdatedAt: later,
    })]);
  });

  it('repairs only a confirmed identical movement revision after a legacy read', async () => {
    const syncRecordId = 'feed-inventory:restored';
    const local = row('restored-device-key', { syncRecordId, transactionType: '入庫',
      quantity: '24', cloudUpdatedAt: later, memo: 'fixture', taxRate: '8' });
    await save(local);
    const remote = { ...local, id: syncRecordId, cloudUpdatedAt: before };
    vi.mocked(fetch).mockImplementation(async () => Response.json([remote]));
    const received = await getFeedInventoryList();
    expect(received).toEqual([{ ...local, cloudUpdatedAt: before }]);
    expect(stocktakeLedgerVersion(received, local.feedName, '2026-01-31'))
      .toEqual([{ id: syncRecordId, revision: before }]);
    await getFeedInventoryList();
    expect(await read()).toEqual([{ ...local, cloudUpdatedAt: before }]);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
  });

  it('commits a month-end count against original server revisions after a legacy read', async () => {
    const inRecord = row('purchase', { syncRecordId: 'feed-inventory:purchase', transactionType: '入庫',
      quantity: '40', cloudUpdatedAt: later });
    const outRecord = row('usage', { syncRecordId: 'feed-inventory:usage', quantity: '9',
      cloudUpdatedAt: later, transactionDate: '2026-01-02' });
    await save(inRecord);
    await save(outRecord);
    const outRevision = '2026-01-01T02:00:00.000Z';
    const server: Row[] = [
      { ...inRecord, id: inRecord.syncRecordId!, cloudUpdatedAt: before },
      { ...outRecord, id: outRecord.syncRecordId!, cloudUpdatedAt: outRevision },
    ];
    let commits = 0;
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') {
        const batch = JSON.parse(String(init.body)) as ReturnType<typeof prepareStocktakeCommit>;
        const expected = [{ id: inRecord.syncRecordId, revision: before },
          { id: outRecord.syncRecordId, revision: outRevision }];
        if (JSON.stringify(batch.expected) !== JSON.stringify(expected))
          return Response.json({code: 'STOCKTAKE_LEDGER_CHANGED'}, {status: 409});
        if (batch.rows.length !== 1 || batch.rows[0].costing?.targetType !== 'calfGroup' ||
            batch.rows[0].costing?.usedQuantity !== 6 || batch.actual !== 25)
          return Response.json({code: 'INVALID_STOCKTAKE'}, {status: 400});
        commits++;
        server.push(...batch.rows.map(r => ({ ...r, cloudUpdatedAt: later, cloudSyncPending: false })));
        return Response.json({ok: true});
      }
      return Response.json(server);
    });
    const received = await getFeedInventoryList();
    const batch = prepareStocktakeCommit([{ ...emptyFeedInventoryInput,
      feedName: inRecord.feedName, transactionDate: '2026-01-31', transactionType: '出庫', quantity: '6',
      costing: { targetType: 'calfGroup', allocationMethod: 'none', costUnit: 'kg',
        usedQuantity: 6, averageUnitCost: 0, usedCost: 0, allocations: [], calculatedAt: before },
    }], received, inRecord.feedName, '2026-01-31', 'kg', 25);
    await commitStocktake(batch, () => {});
    const movements = await read();
    expect(commits).toBe(1);
    expect(movements).toHaveLength(3);
    expect(movements.reduce((sum, r) => sum + Number(r.quantity) * (r.transactionType === '出庫' ? -1 : 1), 0)).toBe(25);
    expect(movements.find(r => r.id === inRecord.id)).toEqual({ ...inRecord, cloudUpdatedAt: before });
    expect(movements.find(r => r.id === outRecord.id)).toEqual({ ...outRecord, cloudUpdatedAt: outRevision });
  });

  it.each([
    ['quantity differs', { quantity: '3' }, {}],
    ['tax differs', { taxRate: '10' }, {}],
    ['business revision differs', { updatedAt: later }, {}],
    ['pending local edit', {}, { cloudSyncPending: true }],
    ['unconfirmed local receipt', {}, { cloudSyncPending: undefined }],
    ['older deletion', { deletedAt: before }, {}],
    ['invalid server revision', { cloudUpdatedAt: 'invalid' }, {}],
  ] as const)('does not repair when %s', async (_label, remoteChange, localChange) => {
    const local = row('protected', { syncRecordId: 'feed-inventory:protected', transactionType: '入庫',
      quantity: '24', cloudUpdatedAt: later, taxRate: '8', ...localChange });
    await save(local);
    const remote = { ...local, id: local.syncRecordId, cloudUpdatedAt: before,
      cloudSyncPending: false, ...remoteChange };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json([remote]));
    await getFeedInventoryList();
    expect(await read()).toEqual([local]);
  });

  it('retains a concurrent local pending edit while the cloud response is in flight', async () => {
    const local = row('pending', { syncRecordId: 'feed-inventory:pending', quantity: '3' });
    await save(local);
    const response = deferred<Response>();
    const started = deferred<void>();
    vi.mocked(fetch).mockImplementation(async () => { started.resolve(); return response.promise; });
    const receipt = getFeedInventoryList();
    await started.promise;
    await save({ ...local, quantity: '8', cloudSyncPending: true });
    response.resolve(Response.json([row(local.syncRecordId!, { quantity: '20', cloudUpdatedAt: later })]));
    await receipt;
    expect(await read()).toEqual([expect.objectContaining({ id: local.id, quantity: '8', cloudSyncPending: true })]);
  });

  it('does not import cloud records into another farm after a login switch', async () => {
    const response = deferred<Response>();
    const started = deferred<void>();
    vi.mocked(fetch).mockImplementation(async () => { started.resolve(); return response.promise; });
    const warning = vi.fn();
    const receipt = getFeedInventoryList(warning);
    await started.promise;
    session.user = other; session.token = 'fixture-token-b';
    response.resolve(Response.json([row('feed-inventory:wrong-farm', { cloudUpdatedAt: later })]));
    await receipt;
    expect(warning).toHaveBeenCalledTimes(1);
    expect(await read()).toEqual([]);
    session.user = owner; session.token = 'fixture-token-a';
    expect(await read()).toEqual([]);
  });

  it('keeps local records and signals a failed receipt, including duplicate cloud IDs', async () => {
    const local = row('keep', { syncRecordId: 'feed-inventory:keep' });
    await save(local);
    const warning = vi.fn();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await getFeedInventoryList(warning)).toEqual([local]);
    const duplicate = row('feed-inventory:duplicate', { cloudUpdatedAt: later });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json([duplicate, duplicate]));
    expect(await getFeedInventoryList(warning)).toEqual([local]);
    expect(warning).toHaveBeenCalledTimes(2);
    expect(await read()).toEqual([local]);
  });

  it('leaves device-only Free data alone and does not contact the cloud', async () => {
    session.plan = 'free';
    const local = row('free', { cloudUpdatedAt: undefined });
    await save(local);
    expect(await getFeedInventoryList()).toEqual([local]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('keeps both shortage records and stored costs unchanged on repeated list reads', async () => {
  const costing = { targetType:'farm', allocationMethod:'none', costUnit:'kg', averageUnitCost:90,
    usedQuantity:7, usedCost:630, allocations:[], calculatedAt:before } as const;
  const records = [
    row('purchase', { transactionType:'入庫', quantity:'10', transactionDate:'2026-01-01', taxExcludedPrice:'1000', totalPrice:'1000' }),
    row('out-a', { quantity:'7', transactionDate:'2026-01-02', costing:{...costing,allocations:[]} }),
    row('out-b', { quantity:'7', transactionDate:'2026-01-02', costing:{...costing,allocations:[]} }),
    row('restock', { transactionType:'入庫', quantity:'10', transactionDate:'2026-01-03', taxExcludedPrice:'1200', totalPrice:'1200' }),
  ];
  for(const record of records) await save(record);
  const original=await read();
  await getFeedInventoryList();
  await getFeedInventoryList();
  expect(await read()).toEqual(original);
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
});

it('preserves the explicit uncertain valuation received from another device', async () => {
  const remote=row('feed-inventory:uncertain',{unitPrice:'',totalPrice:'',costing:{
    targetType:'farm',allocationMethod:'none',costUnit:'kg',usedQuantity:20,averageUnitCost:0,usedCost:0,
    valuationIssue:'stock-shortage',allocations:[],calculatedAt:later
  }});
  vi.mocked(fetch).mockImplementation(async()=>Response.json([remote]));
  await getFeedInventoryList();
  await getFeedInventoryList();
  expect(await read()).toEqual([expect.objectContaining({unitPrice:'',totalPrice:'',costing:remote.costing})]);
  expect(vi.mocked(fetch).mock.calls.every(([,init])=>!init?.method)).toBe(true);
});
