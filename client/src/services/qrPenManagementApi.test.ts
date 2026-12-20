import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQrManagementPen, getQrPenManagementSnapshot, moveQrManagementAnimal } from './qrPenManagementApi';
const mocks = vi.hoisted(() => ({ token: vi.fn(), user: vi.fn(), records: vi.fn(), fetch: vi.fn() }));
vi.mock('./authClient', () => ({ getAuthToken: mocks.token, getStoredAuthUser: mocks.user }));
vi.mock('../storage/repository', () => ({ getAllRecords: mocks.records }));

const pen1 = '11111111-1111-4111-8111-111111111111', pen2 = '22222222-2222-4222-8222-222222222222';
const user = { id: 'owner', farmId: 'fixture-farm', plan: 'standard', role: 'owner', active: true };
const identity = { earTag: '9001', identificationNumber: 'official-9001', name: 'さくら', birthday: '2020-01-01', sex: '雌' };
const remoteId = 'qra1_' + 'a'.repeat(64);
const remote = { ...identity, id: remoteId, syncId: 'ear:9001', kind: 'cattle', fromPenId: pen1, active: true };
const local = { ...identity, id: 77, syncId: 'ear:9001' };
const view = {
  revision: 5, pens: [
    { id: pen1, name: '第1牛房', placementCount: 1, unverifiedCount: 0 },
    { id: pen2, name: '第2牛房', placementCount: 0, unverifiedCount: 0 },
  ], animals: [remote], excludedCount: 0,
};
const response = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockReturnValue('fixture-token');
  mocks.user.mockReturnValue(user);
  mocks.records.mockImplementation(async (store: string) => store === 'cattle' ? [local] : []);
  mocks.fetch.mockImplementation(async () => response(view));
  vi.stubGlobal('fetch', mocks.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe('QR pen management API', () => {
  it('matches the physical animal on the device and posts the server ID, exact identity and expected revision only after a fresh read', async () => {
    const snapshot = await getQrPenManagementSnapshot();
    expect(snapshot.animals[0]).toMatchObject({ id: remoteId, localId: 77, canPlace: true, fromPenId: pen1 });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await moveQrManagementAnimal(snapshot, snapshot.animals[0], pen2);
    expect(mocks.records).toHaveBeenCalledTimes(4);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    const [url, options] = mocks.fetch.mock.calls[1];
    expect(url).toBe('/api/qr-management/pens/move-animal');
    expect(JSON.parse(options.body)).toEqual({ animal: { kind: 'cattle', recordId: remoteId }, expectedIdentity: identity,
      expectedRevision: 5, expectedFromPenId: pen1, toPenId: pen2 });
  });
  it('blocks ambiguous or changed device identity without sending any mutation', async () => {
    mocks.records.mockImplementation(async (store: string) => store === 'cattle' ? [local, { ...local, id: 78 }] : []);
    expect((await getQrPenManagementSnapshot()).animals).toHaveLength(0);
    mocks.records.mockImplementation(async (store: string) => store === 'cattle' ? [local] : []);
    const snapshot = await getQrPenManagementSnapshot();
    mocks.records.mockImplementation(async (store: string) => store === 'cattle' ? [{ ...local, sex: '雄' }] : []);
    await expect(moveQrManagementAnimal(snapshot, snapshot.animals[0], pen2)).rejects.toThrow('端末の個体情報が変わりました');
    expect(mocks.fetch).toHaveBeenCalledTimes(2); // only two GET requests
  });
  it('refuses a missing match, changed real ear tag, or deleted animal', async () => {
    for (const rows of [[{ ...local, earTag: '9999' }], [], [{ ...local, deletedAt: '2026-01-01' }]]) {
      mocks.records.mockImplementation(async (store: string) => store === 'cattle' ? rows : []);
      expect((await getQrPenManagementSnapshot()).animals).toHaveLength(0);
    }
  });
  it('allows releasing a terminal placed cow but never moving it to another pen', async () => {
    mocks.records.mockImplementation(async (store: string) => store === 'cattle' ? [{ ...local, lifecycle: { death: { date: '2026-01-01' } } }] : []);
    const snapshot = await getQrPenManagementSnapshot();
    expect(snapshot.animals[0].canPlace).toBe(false);
    await expect(moveQrManagementAnimal(snapshot, snapshot.animals[0], pen2)).rejects.toThrow('選び直して');
    await moveQrManagementAnimal(snapshot, snapshot.animals[0], null);
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body).toPenId).toBeNull();
  });
  it('refuses requests after farm or role changes and never creates for members', async () => {
    const snapshot = await getQrPenManagementSnapshot();
    mocks.user.mockReturnValue({ ...user, farmId: 'other-farm' });
    await expect(createQrManagementPen(snapshot, '新牛房')).rejects.toThrow('農場が変わりました');
    mocks.user.mockReturnValue({ ...user, role: 'member' });
    const member = await getQrPenManagementSnapshot();
    await expect(createQrManagementPen(member, '新牛房')).rejects.toThrow('代表アカウント');
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it('creates with the current revision, rejects duplicate names and surfaces a conflict without auto retry', async () => {
    const snapshot = await getQrPenManagementSnapshot();
    await expect(createQrManagementPen(snapshot, '第1牛房')).rejects.toThrow('重複しない');
    mocks.fetch.mockResolvedValueOnce(response({}, 409));
    await expect(createQrManagementPen(snapshot, ' 第3牛房 ')).rejects.toThrow('最新の一覧');
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toEqual({ name: '第3牛房', expectedRevision: 5 });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it('fails closed if the server denies entitlement or the farm changes while loading', async () => {
    mocks.fetch.mockResolvedValueOnce(response({}, 403));
    await expect(getQrPenManagementSnapshot()).rejects.toThrow('QR管理試用版');
    mocks.fetch.mockImplementationOnce(async () => { mocks.user.mockReturnValue({ ...user, farmId: 'other-farm' }); return response(view); });
    await expect(getQrPenManagementSnapshot()).rejects.toThrow('農場が変わりました');
    expect(mocks.records).not.toHaveBeenCalled();
  });
});

it('takes the growing stage from the matched cattle ledger and counts unmatched growing cattle without issuing',async()=>{
  mocks.records.mockImplementation(async (store:string)=>store==='cattle'?
    [{...local,stage:'育成牛'},{...local,id:88,earTag:'9002',identificationNumber:'official-9002',syncId:'ear:9002',stage:'育成牛'}]:[]);
  const snapshot=await getQrPenManagementSnapshot();
  expect(snapshot.animals).toHaveLength(1);
  expect(snapshot.animals[0]).toMatchObject({kind:'cattle',id:remoteId,stage:'育成牛',canPlace:true});
  expect(snapshot.unavailableGrowingCount).toBe(1);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});
