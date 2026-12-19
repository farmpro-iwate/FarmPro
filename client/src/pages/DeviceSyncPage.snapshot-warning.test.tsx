import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceSyncPage } from './DeviceSyncPage';
import { getDeviceSyncPreview, pullCloudToLocal, pushLocalToCloud } from '../services/deviceSync';
import { receiveConfirmedCloudBackup } from '../services/cloudReceive';

vi.mock('../services/authClient', () => ({
  getStoredAuthUser: () => ({farmName:'検証農場', name:'検証利用者', farmId:'test-farm'}),
  hasAuthToken: () => true,
}));
vi.mock('../plans/current-plan', () => ({ getCurrentFarmProPlanId: () => 'standard' }));
vi.mock('../services/deviceSync', () => ({
  getDeviceSyncPreview: vi.fn(), isDeviceSyncInitialized: () => false,
  pullCloudToLocal: vi.fn(), pushLocalToCloud: vi.fn(), markLocalChangePending: vi.fn(),
}));
vi.mock('../services/cloudReceive', () => ({
  getBeforeCloudReceiveBackup: () => null, receiveConfirmedCloudBackup: vi.fn(),
}));
vi.mock('../services/supplyInventorySyncLock', () => ({
  withSupplyInventorySyncLock: async (callback: () => Promise<unknown>) => callback(),
}));
vi.mock('../storage/backup', () => ({ createFarmProBackup: vi.fn(async()=>({})), downloadFarmProBackup: vi.fn() }));
vi.mock('../services/syncMergeReadiness', () => ({
  inspectSyncMergeReadiness: () => ({ missingFromCloud:30, missingFromDevice:0, sameIdDifferentContent:0, farmMismatch:false }),
}));
vi.mock('../services/syncLosslessMerge', () => ({
  proposeLosslessSyncMerge: () => ({additionsToCloud:30, additionsToDevice:0, unresolved:[]}),
}));
vi.mock('../services/syncRecoveryBreeding', () => ({
  planCloudOnlyBreedingAdditions: vi.fn(), addReviewedBreedingWithoutOverwrite: vi.fn(),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); window.history.replaceState({},'','/'); });
describe('whole snapshot receive warning', () => {
  it('distinguishes a smaller backup from individually synced records and performs no write on open', async () => {
    window.history.replaceState({},'','/?receive=cloud');
    vi.mocked(getDeviceSyncPreview).mockResolvedValue({
      direction:'conflict', localRecordCount:40, cloudRecordCount:10, cloudRevision:45,
      cloudBackup:{ format:'farmpro-backup', schemaVersion:4, appVersion:'test',
        farm:{id:'test-farm',name:'検証農場'}, exportedAt:'2026-08-01T00:00:00Z',
        stores:{ settings:[], masters:[], cattle:[], calves:[], breedings:[], calvings:[],
          treatments:[], vaccines:[], blvTests:[], schedules:[], activityRecords:[], feedings:[],
          feedingGuide:[], feedingAlertActions:[], feedInventory:[], supplyInventory:[],
          fatteningTransitions:[], sales:[], expenses:[], photos:[], metadata:[] } },
      localUpdatedAt:'2026-08-02T00:00:00Z',cloudUpdatedAt:'2026-08-01T00:00:00Z', cloudSavedAt:'2026-08-01T00:00:00Z', differences:[],
    });
    render(<DeviceSyncPage/>);
    expect(await screen.findByText('クラウドの全体バックアップから受け取る')).toBeVisible();
    expect(screen.getByText(/個別に同期済みの最新記録を含まない場合があります/)).toBeVisible();
    expect(screen.getByText(/この端末 40件に対してバックアップは 10件/)).toBeVisible();
    expect(screen.getByRole('button',{name:'この端末・クラウドの照合データを保存（上書きなし）'})).toBeEnabled();
    expect(pullCloudToLocal).not.toHaveBeenCalled();
    expect(pushLocalToCloud).not.toHaveBeenCalled();
    expect(receiveConfirmedCloudBackup).not.toHaveBeenCalled();
  });
});
