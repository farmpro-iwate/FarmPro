import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FarmProBackup } from '../storage/backup';
import type { StoredRecord } from '../storage/types';
import { FARM_PRO_STORE_NAMES } from '../storage/db';
import { getDeviceSyncPreview, pullCloudToLocal } from './deviceSync';

// Red regression specification: data in a record-sync pending queue is NOT
// equivalent to a safely acknowledged cloud record, even if a snapshot's
// business payload compares equal. No production store or sync API is written.
const mocks = vi.hoisted(() => ({
  create: vi.fn(), restore: vi.fn(), download: vi.fn(),
}));
vi.mock('../storage/backup', async original => ({
  ...await original<typeof import('../storage/backup')>(),
  createFarmProBackup: mocks.create,
}));
vi.mock('../storage/backup-restore', () => ({ restoreFarmProBackup: mocks.restore }));
vi.mock('./cloudClient', () => ({ downloadLatestCloudSnapshot: mocks.download }));
vi.mock('./authClient', () => ({
  getStoredAuthUser: () => ({ id: 'snapshot-test-user', farmId: 'snapshot-test-farm' }),
}));
vi.mock('../plans/feature-gate', () => ({ requirePaidFeature: vi.fn() }));

function backup(): FarmProBackup {
  const stores = Object.fromEntries(FARM_PRO_STORE_NAMES.map(s => [s, [] as StoredRecord[]])) as FarmProBackup['stores'];
  return {
    format: 'farmpro-backup', schemaVersion: 5, appVersion: 'test',
    exportedAt: '2026-12-01T00:00:00.000Z',
    farm: { id: 'snapshot-test-farm', name: '架空テスト農場' }, stores,
  };
}

let local: FarmProBackup;
let remote: FarmProBackup;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
  local = backup();
  remote = backup();
  mocks.create.mockImplementation(async () => structuredClone(local));
  mocks.restore.mockResolvedValue(undefined);
  mocks.download.mockImplementation(async () => ({
    revision: 35, savedAt: '2026-12-01T00:00:00.000Z', snapshot: structuredClone(remote),
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('RED: snapshot receive must preserve unacknowledged record-sync', () => {
  it('rejects replacing a pending calf even when business content is snapshot-identical', async () => {
    // The source row holds a legitimate local save not yet acknowledged by
    // the record-sync service. Snapshot equality ignores transport metadata.
    local.stores.calves = [{
      id: 14, calfNumber: 'TEMP-CALF', calvingId: 'calving-example',
      name: '架空の子牛', milkEndDate: '',
      cloudSyncPending: true,
      animalSyncBase: null,
      animalSyncOrigin: { version: 1, farmId: 'snapshot-test-farm', userId: 'snapshot-test-user', ownerId: 'device-A' },
    }];
    // A snapshot can carry the same retry metadata from an earlier upload;
    // the pending flag alone must not grant permission to erase the local queue.
    remote.stores.calves = [{
      ...local.stores.calves[0],
      cloudSyncPending: false,
    }];
    const preview = await getDeviceSyncPreview();
    // Existing meaning of snapshot content equality is NOT changed.
    expect(preview.direction).toBe('same');

    // The new *safety* contract: full replacement cannot erase a local pending
    // mutation merely because a separate snapshot has matching business fields.
    await expect(pullCloudToLocal(remote, 35)).rejects.toThrow();
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(local.stores.calves[0].cloudSyncPending).toBe(true);
  });

  it('still permits the existing full-receive path for fully acknowledged matching rows', async () => {
    local.stores.calves = [{ id: 2, calfNumber: '5755', name: '架空の販売済み子牛' }];
    remote.stores.calves = structuredClone(local.stores.calves);
    await expect(pullCloudToLocal(remote, 35)).resolves.toBeUndefined();
    expect(mocks.restore).toHaveBeenCalledOnce();
  });
});
