/* @vitest-environment node */
import { describe, expect, it } from 'vitest';
import type { FarmProBackup } from '../storage/backup';
import type { StoredRecord } from '../storage/types';
import { exactRepairStores, repairSourceHash, parseReviewedDeviceRepairPlan, planReviewedDeviceRepair, type RepairCloud, type ReviewedDeviceRepairPlan } from './reviewedDeviceRepairPlan';

const revision = '2026-01-02T00:00:00.000Z';
const older = '2026-01-01T00:00:00.000Z';
export function repairFixture() {
  const calf: StoredRecord = {
    id: 1, syncRecordId: 'example-calf', cloudUpdatedAt: revision,
    createdAt: older, updatedAt: revision, calvingId: 'example-calving',
    calfNumber: '1234567890', identificationNumber: '1234567890', sex: 'female',
    managementStatus: '育成中', birthday: '2025-12-01', name: 'test',
  };
  const oldCalf = { ...calf, id: 2, cloudUpdatedAt: older, updatedAt: older, name: 'old' };
  const master: StoredRecord = {
    id: 10, syncId: 'example-master', cloudUpdatedAt: revision, name: 'test master', category: 'test', active: true, autoCalculateWithdrawal: true,
  };
  const oldMaster: StoredRecord = { ...master, id: 11, cloudUpdatedAt: older, code: 'test-code' };
  delete oldMaster.autoCalculateWithdrawal;
  const feed: StoredRecord = {
    id: 'local-feed', syncRecordId: 'example-feed', cloudSyncPending: true,
    transactionType: '出庫', transactionDate: '2026-01-02',
    costing: { calculatedAt: older, allocations: [{animalType: 'calf', animalId: '1', earTag: '1234567890', animalName: 'test', allocatedCost: 100}] },
  };
  const stores = Object.fromEntries(['settings','masters','cattle','calves','breedings','calvings','treatments','vaccines','blvTests','schedules','activityRecords','feedings','feedingGuide','feedingAlertActions','feedInventory','supplyInventory','fatteningTransitions','sales','expenses','photos','metadata'].map(k => [k, []])) as unknown as FarmProBackup['stores'];
  stores.calves = [calf, oldCalf]; stores.masters = [master, oldMaster]; stores.feedInventory = [feed];
  stores.expenses = [{ id: 'expense-1', amount: 100, calfId: 1 }];
  const plan: ReviewedDeviceRepairPlan = {
    format: 'farmpro-reviewed-device-repair-v1', farmId: 'example-farm', sourceSha256: 'a'.repeat(64),
    actions: [
      { kind: 'calf', keepId: 1, obsoleteId: 2, syncId: 'example-calf', revision },
      { kind: 'master', keepId: 10, obsoleteId: 11, syncId: 'example-master', revision },
      { kind: 'feed', localId: 'local-feed', syncId: 'example-feed', revision },
    ],
  };
  const cloud: RepairCloud = {
    calves: [{ ...calf, id: 'example-calf' }],
    masters: [{ ...master, id: 'example-master', code: 'test-code' }],
    feedInventory: [{ ...feed, id: 'example-feed', cloudUpdatedAt: revision, cloudSyncPending: false }],
  };
  return { stores, plan, cloud };
}
describe('reviewed device repair plan', () => {
  it('changes only the targeted local duplicates and an exact acknowledged feed entry, retaining all original input', () => {
    const { stores, plan, cloud } = repairFixture();
    const before = exactRepairStores(stores);
    const changes = planReviewedDeviceRepair(stores, plan, cloud);
    expect(changes.map(c => [c.store, c.before.id, c.after?.id])).toEqual([
      ['calves', 2, undefined], ['masters', 11, undefined], ['masters', 10, 10], ['feedInventory', 'local-feed', 'local-feed'],
    ]);
    expect(changes[2].after).toEqual({ ...stores.masters[0], code: 'test-code' });
    expect(changes[3].after).toEqual({ ...stores.feedInventory[0], cloudUpdatedAt: revision, cloudSyncPending: false });
    expect(exactRepairStores(stores)).toBe(before);
  });
  it('preserves the exact original calf when only the duplicate and feed ACK are needed', () => {
    const { stores, plan, cloud } = repairFixture();
    plan.actions = plan.actions.filter(a => a.kind !== 'master');
    expect(planReviewedDeviceRepair(stores, plan, cloud)).toHaveLength(2);
  });
  it.each([
    ['cloud revision changes', (f: ReturnType<typeof repairFixture>): void => { f.cloud.calves[0].cloudUpdatedAt = older; }],
    ['different canonical contents', (f: ReturnType<typeof repairFixture>): void => { f.cloud.calves[0].name = 'different'; }],
    ['duplicate no longer older', (f: ReturnType<typeof repairFixture>): void => { f.stores.calves[1].cloudUpdatedAt = revision; }],
    ['cloud tombstone', (f: ReturnType<typeof repairFixture>): void => { f.cloud.calves[0].deletedAt = older; }],
    ['animal identity already assigned', (f: ReturnType<typeof repairFixture>): void => { f.stores.calves[1].animalUid = 'different'; }],
    ['expense points at obsolete row', (f: ReturnType<typeof repairFixture>): void => { f.stores.expenses[0].calfId = 2; }],
    ['master still referenced', (f: ReturnType<typeof repairFixture>): void => { f.stores.treatments.push({ id: 4, medicineMasterId: 11 }); }],
    ['master fields conflict', (f: ReturnType<typeof repairFixture>): void => { f.stores.masters[1].code = 'different'; }],
    ['feed cost differs', (f: ReturnType<typeof repairFixture>): void => { f.cloud.feedInventory[0].costing = { allocations: [] }; }],
    ['another pending local update', (f: ReturnType<typeof repairFixture>): void => { f.stores.expenses[0].cloudSyncPending = true; }],
    ['linked supply queue', (f: ReturnType<typeof repairFixture>): void => { f.stores.metadata.push({ id: 'supply-linked-sync:example' }); }],
    ['ambiguous cloud duplicates', (f: ReturnType<typeof repairFixture>): void => { f.cloud.calves.push({ ...f.cloud.calves[0] }); }],
  ] as const)('blocks %s without altering inputs', (_label, modify) => {
    const f = repairFixture(); modify(f);
    const before = exactRepairStores(f.stores);
    expect(() => planReviewedDeviceRepair(f.stores, f.plan, f.cloud)).toThrow();
    expect(exactRepairStores(f.stores)).toBe(before);
  });
  it('rejects arbitrary values or duplicate actions in the instruction file', () => {
    const { plan } = repairFixture();
    expect(parseReviewedDeviceRepairPlan(JSON.stringify(plan))).toEqual(plan);
    expect(() => parseReviewedDeviceRepairPlan(JSON.stringify({ ...plan, replacement: {} }))).toThrow();
    expect(() => parseReviewedDeviceRepairPlan(JSON.stringify({ ...plan, actions: [...plan.actions, plan.actions[0]] }))).toThrow();
  });
  it('canonicalizes order but detects changed values and ID types', () => {
    const { stores } = repairFixture();
    const before = exactRepairStores(stores);
    stores.calves.reverse();
    expect(exactRepairStores(stores)).toBe(before);
    stores.calves[0].id = String(stores.calves[0].id);
    expect(exactRepairStores(stores)).not.toBe(before);
  });
});

describe('v2 reviewed plan source integrity', () => {
  const v2 = 'farmpro-reviewed-device-repair-v2';
  it('tolerates ONLY canonical farm-settings bookkeeping timestamps seen during startup, preserving the exact snapshot', async () => {
    const { stores, plan } = repairFixture();
    stores.metadata.push({ id: 'farm-settings', updatedAt: older, cloudUpdatedAt: older, createdAt: older, farmName: 'example', productionCostSettingsConfirmed: true });
    const original = exactRepairStores(stores);
    const exact = await repairSourceHash(stores);
    const reviewed = await repairSourceHash(stores, v2);
    expect(exactRepairStores(stores)).toBe(original);
    const reloaded = structuredClone(stores);
    reloaded.metadata[0].updatedAt = revision;
    delete reloaded.metadata[0].cloudUpdatedAt;
    expect(await repairSourceHash(reloaded, v2)).toBe(reviewed);
    expect(await repairSourceHash(reloaded)).not.toBe(exact);
    expect(exactRepairStores(reloaded)).not.toBe(original);
    expect(parseReviewedDeviceRepairPlan(JSON.stringify({ ...plan, format: v2, sourceSha256: reviewed })).format).toBe(v2);
    expect(() => parseReviewedDeviceRepairPlan(JSON.stringify({ ...plan, format: 'other' }))).toThrow();
  });
  it.each([
    ['createdAt', (stores: FarmProBackup['stores']) => { stores.metadata[0].createdAt = revision; }],
    ['farm name', (stores: FarmProBackup['stores']) => { stores.metadata[0].farmName = 'other'; }],
    ['business setting', (stores: FarmProBackup['stores']) => { stores.metadata[0].productionCostSettingsConfirmed = false; }],
    ['other metadata timestamp', (stores: FarmProBackup['stores']) => { stores.metadata[1].updatedAt = revision; }],
    ['malformed timestamp', (stores: FarmProBackup['stores']) => { stores.metadata[0].updatedAt = 'invalid'; }],
    ['sync queue', (stores: FarmProBackup['stores']) => { stores.metadata.push({ id: 'linked-sync', pending: ['x'] }); }],
    ['calf revision', (stores: FarmProBackup['stores']) => { stores.calves[0].cloudUpdatedAt = older; }],
    ['expense value', (stores: FarmProBackup['stores']) => { stores.expenses[0].amount = 101; }],
  ] as const)('still rejects changed %s', async (_label, modify) => {
    const { stores } = repairFixture();
    stores.metadata = [
      { id: 'farm-settings', createdAt: older, updatedAt: older, cloudUpdatedAt: older, farmName: 'example', productionCostSettingsConfirmed: true },
      { id: 'unrelated-meta', updatedAt: older },
    ];
    const hash = await repairSourceHash(stores, v2);
    modify(stores);
    expect(await repairSourceHash(stores, v2)).not.toBe(hash);
  });
});
