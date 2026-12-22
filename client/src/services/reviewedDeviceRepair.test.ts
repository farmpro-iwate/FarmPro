/* @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFarmProBackup } from '../storage/backup';
import { deleteWithdrawnFarmDatabase, openFarmProDatabase } from '../storage/db';
import type { StoredRecord } from '../storage/types';
import { applyReviewedDeviceRepair, getBeforeReviewedDeviceRepairBackup, previewReviewedDeviceRepair } from './reviewedDeviceRepair';
import { exactRepairStores, repairSourceHash } from './reviewedDeviceRepairPlan';

vi.mock('./animalRecordSyncSafety', () => ({
  withAnimalSync: async (_store: string, action: () => Promise<unknown>) => action(),
  withAnimalSyncRequest: async (action: (signal: AbortSignal) => Promise<unknown>) => action(new AbortController().signal),
}));
const farmId = 'example-farm-repair';
const revision = '2026-01-02T00:00:00.000Z';
const local: StoredRecord = {
  id: 'local-feed', syncRecordId: 'example-feed', cloudSyncPending: true,
  transactionType: '出庫', transactionDate: '2026-01-02',
  costing: { calculatedAt: revision, allocations: [] },
};
const remote = { ...local, id: 'example-feed', cloudUpdatedAt: revision, cloudSyncPending: false };
const auth = { id: 'example-user', farmId, farmName: 'Example', name: 'Example', role: 'owner', active: true, plan: 'standard' };
async function writeOne(store: 'feedInventory' | 'expenses' | 'metadata', row: StoredRecord) {
  const db = await openFarmProDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore(store).put(row);
  });
}
async function plan(format: 'farmpro-reviewed-device-repair-v1' | 'farmpro-reviewed-device-repair-v2' = 'farmpro-reviewed-device-repair-v1') {
  const before = await createFarmProBackup('test');
  return JSON.stringify({ format, farmId,
    sourceSha256: await repairSourceHash(before.stores, format),
    actions: [{kind: 'feed', syncId: 'example-feed', localId: 'local-feed', revision}],
  });
}
function mockRead(beforeReturn?: () => Promise<unknown>) {
  const request = vi.fn(async (_url: string, options: RequestInit) => {
    expect(options.method).toBe('GET');
    if (beforeReturn) await beforeReturn();
    return { ok: true, json: async () => [remote] };
  });
  vi.stubGlobal('fetch', request);
  return request;
}
describe('reviewed repair with actual IndexedDB and farm-scoped archive', () => {
  beforeEach(async () => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('__APP_VERSION__', 'test');
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify(auth));
    window.localStorage.setItem('farmpro.authToken', 'example-token');
    const db = await openFarmProDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['feedInventory','expenses','metadata'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.objectStore('feedInventory').clear();
      tx.objectStore('expenses').clear();
      tx.objectStore('metadata').clear();
      tx.objectStore('feedInventory').put(local);
      tx.objectStore('expenses').put({ id: 'expense-1', amount: 100 });
    });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('preview is read-only; commit re-reads live cloud and keeps the verified original', async () => {
    const request = mockRead();
    const raw = await plan();
    const before = await createFarmProBackup('test');
    expect((await previewReviewedDeviceRepair(raw)).changes).toHaveLength(1);
    expect(exactRepairStores((await createFarmProBackup('test')).stores)).toBe(exactRepairStores(before.stores));
    expect(getBeforeReviewedDeviceRepairBackup()).toBeNull();
    expect(await applyReviewedDeviceRepair(raw, true)).toBe(1);
    const after = await createFarmProBackup('test');
    expect(after.stores.feedInventory).toEqual([{ ...local, cloudUpdatedAt: revision, cloudSyncPending: false }]);
    expect(after.stores.expenses).toEqual(before.stores.expenses);
    expect(getBeforeReviewedDeviceRepairBackup()?.stores).toEqual(before.stores);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([path]) => path === '/api/feed-inventory/record-sync')).toBe(true);
    await expect(applyReviewedDeviceRepair(raw, true)).rejects.toThrow('保存時点と異なります');
  });
  it('v2 tolerates startup timestamps changing between download, preview and apply, with exact backup and no other writes', async () => {
    const original = { id: 'farm-settings', farmName: 'Example', updatedAt: '2026-01-01T00:00:00.000Z', cloudUpdatedAt: revision };
    await writeOne('metadata', original);
    const raw = await plan('farmpro-reviewed-device-repair-v2');
    const reloaded = { id: 'farm-settings', farmName: 'Example', updatedAt: revision };
    await writeOne('metadata', reloaded);
    const request = mockRead();
    expect((await previewReviewedDeviceRepair(raw)).changes).toHaveLength(1);
    const newest = { ...reloaded, updatedAt: '2026-01-03T00:00:00.000Z' };
    await writeOne('metadata', newest);
    const before = await createFarmProBackup('test');
    expect(await applyReviewedDeviceRepair(raw, true)).toBe(1);
    expect((await createFarmProBackup('test')).stores.metadata).toEqual(before.stores.metadata);
    expect(getBeforeReviewedDeviceRepairBackup()?.stores).toEqual(before.stores);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('v2 still stops for a real settings edit before touching the cloud', async () => {
    await writeOne('metadata', { id: 'farm-settings', farmName: 'Example', updatedAt: revision });
    const raw = await plan('farmpro-reviewed-device-repair-v2');
    await writeOne('metadata', { id: 'farm-settings', farmName: 'Changed', updatedAt: revision });
    const request = mockRead();
    await expect(previewReviewedDeviceRepair(raw)).rejects.toThrow('保存時点と異なります');
    expect(request).not.toHaveBeenCalled();
    expect((await createFarmProBackup('test')).stores.feedInventory).toEqual([local]);
  });
  it('same farm with different stored records is rejected with context guidance before preview or apply can read cloud', async () => {
    const raw = await plan('farmpro-reviewed-device-repair-v2');
    await writeOne('expenses', { id: 'other-context-expense', amount: 50 });
    const before = await createFarmProBackup('test');
    const request = mockRead();
    await expect(previewReviewedDeviceRepair(raw)).rejects.toThrow('別の保存領域');
    await expect(applyReviewedDeviceRepair(raw, true)).rejects.toThrow('経費2');
    expect(request).not.toHaveBeenCalled();
    expect(getBeforeReviewedDeviceRepairBackup()).toBeNull();
    expect(exactRepairStores((await createFarmProBackup('test')).stores)).toBe(exactRepairStores(before.stores));
  });
  it('v2 keeps exact transaction protection even when a timestamp changes during cloud read and retries using the same plan', async () => {
    const original = { id: 'farm-settings', farmName: 'Example', updatedAt: revision };
    await writeOne('metadata', original);
    const raw = await plan('farmpro-reviewed-device-repair-v2');
    const newest = { ...original, updatedAt: '2026-01-03T00:00:00.000Z' };
    mockRead(() => writeOne('metadata', newest));
    await expect(applyReviewedDeviceRepair(raw, true)).rejects.toThrow('確認後に端末の記録が変わりました');
    expect((await createFarmProBackup('test')).stores.feedInventory).toEqual([local]);
    // Archive must use the exact (not normalized) hash to avoid colliding
    // with the retained pre-attempt backup after a legitimate timestamp change.
    mockRead();
    expect(await applyReviewedDeviceRepair(raw, true)).toBe(1);
    expect(getBeforeReviewedDeviceRepairBackup()?.stores.metadata).toEqual([newest]);
  });
  it('rejects a write from another tab between original read and commit', async () => {
    const raw = await plan();
    mockRead(() => writeOne('expenses', { id: 'expense-1', amount: 200 }));
    await expect(applyReviewedDeviceRepair(raw, true)).rejects.toThrow('確認後に端末の記録が変わりました');
    const after = await createFarmProBackup('test');
    expect(after.stores.feedInventory).toEqual([local]);
    expect(after.stores.expenses).toEqual([{ id: 'expense-1', amount: 200 }]);
  });
  it('cannot skip explicit confirmation or use another farm or member account', async () => {
    const raw = await plan(), request = mockRead();
    await expect(applyReviewedDeviceRepair(raw, false)).rejects.toThrow('確認が必要');
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({ ...auth, role: 'member' }));
    await expect(previewReviewedDeviceRepair(raw)).rejects.toThrow('農場管理者');
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({ ...auth, farmId: 'other-farm' }));
    await expect(previewReviewedDeviceRepair(raw)).rejects.toThrow('農場管理者');
    expect(request).not.toHaveBeenCalled();
  });
  it('fails closed when the local archive cannot be written', async () => {
    const raw = await plan(); mockRead();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await expect(applyReviewedDeviceRepair(raw, true)).rejects.toThrow('quota');
    expect((await createFarmProBackup('test')).stores.feedInventory).toEqual([local]);
  });
  it('withdrawal clears only the new archives for the withdrawn farm', async () => {
    const raw = await plan(); mockRead();
    await applyReviewedDeviceRepair(raw, true);
    const otherKey = 'farmpro.beforeReviewedDeviceRepair.other-farm.other-user.latest';
    window.localStorage.setItem(otherKey, 'other');
    await deleteWithdrawnFarmDatabase(auth.id, farmId);
    expect(Object.keys(window.localStorage).some(k => k.startsWith('farmpro.beforeReviewedDeviceRepair.' + farmId + '.'))).toBe(false);
    expect(window.localStorage.getItem(otherKey)).toBe('other');
  });
});
