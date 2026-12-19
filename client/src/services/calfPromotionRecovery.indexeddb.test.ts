/* @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calf } from '../types/calf';
import type { Cattle } from '../types/cattle';
import { clearStore, getAllRecords, getRecordById, saveRecord } from '../storage/repository';
import { promoteCalf, retryPendingCalfSync } from './calfApi';
import { setCurrentFarmProPlanId } from '../plans/current-plan';
import { calfRecordForCloud } from './calfRecordSync';

vi.mock('./cattleAcquisitionCost', async importOriginal => {
  const original = await importOriginal<typeof import('./cattleAcquisitionCost')>();
  return { ...original, getRetainedCalfProductionCost: vi.fn(async () => 12000) };
});

const calf = {
  id: 33, calfNumber: '5754', identificationNumber: '1391057543',
  name: 'ひめこ', birthday: '2026-01-04', sex: '雌',
  sireName: '福之姫', motherName: 'ゆりひさ',
  managementStatus: '育成中', note: '子牛時代の原本',
} as Calf;
const existing = {
  id: 12, sourceCalfId: 33, earTag: '5754',
  identificationNumber: '1391057543', name: 'ひめこ',
  birthday: '2026-01-04', sex: '雌', stage: '育成牛',
  acquisitionCost: 12000, note: '元の牛台帳',
} as Cattle;

describe('子牛台帳からの正式移行の中断・再開（実際の保存API）', () => {
  beforeEach(async () => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    for (const name of ['calves', 'cattle', 'treatments'] as const) await clearStore(name);
  });

  it('牛台帳作成済み・子牛更新前で止まった場合は元の牛IDで移行完了', async () => {
    await saveRecord('calves', calf);
    await saveRecord('cattle', existing);
    const saved = await promoteCalf('33');
    expect(saved.id).toBe(12);
    const cattle = await getAllRecords<Cattle>('cattle');
    expect(cattle).toHaveLength(1);
    expect(cattle[0].acquisitionCost).toBe(12000);
    expect(cattle[0].note).toBe('元の牛台帳');
    expect(await getRecordById<Calf>('calves', 33)).toMatchObject({
      id: 33, managementStatus: '牛台帳へ移行済み', promotedCattleId: 12,
      note: '子牛時代の原本',
    });
  });

  it('再開条件に矛盾がある場合、牛・子牛の原本を変更しない', async () => {
    await saveRecord('calves', calf);
    await saveRecord('cattle', { ...existing, birthday: '2025-01-01' });
    const before = await getRecordById('calves', 33);
    await expect(promoteCalf('33')).rejects.toThrow('識別情報を安全に確認できません');
    expect(await getRecordById('calves', 33)).toEqual(before);
    expect(await getAllRecords('cattle')).toHaveLength(1);
  });

  it('同じ子牛を同時に2回移行操作しても牛台帳は1頭だけ', async () => {
    await saveRecord('calves', calf);
    const results = await Promise.allSettled([promoteCalf('33'), promoteCalf('33')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const cattle = await getAllRecords<Cattle>('cattle');
    expect(cattle).toHaveLength(1);
    expect(cattle[0].sourceCalfId).toBe(33);
    expect(await getRecordById<Calf>('calves', 33)).toMatchObject({
      managementStatus: '牛台帳へ移行済み', promotedCattleId: cattle[0].id,
    });
  });
  it('Standardでクラウド通信が失敗しても端末内の移行は保持し、同期未完了を通知する', async () => {
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'test-user', farmId: 'test-farm-pending-calf', farmName: '試験農場',
      name: 'テスト', role: 'owner', active: true, plan: 'standard',
    }));
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    setCurrentFarmProPlanId('standard');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('通信断'); }));
    await saveRecord('calves', { ...calf, syncRecordId: 'manual-calf:test-33' });
    await saveRecord('cattle', existing);
    const result = await promoteCalf('33');
    expect(result).toMatchObject({ id: 12, calfSyncWarning: expect.any(String) });
    expect((result as typeof result & { calfSyncWarning: string }).calfSyncWarning.length).toBeGreaterThan(0);
    expect(await getAllRecords<Cattle>('cattle')).toHaveLength(1);
    expect(await getRecordById<Calf & { cloudSyncPending?: boolean }>('calves', 33)).toMatchObject({
      promotedCattleId: 12, managementStatus: '牛台帳へ移行済み', cloudSyncPending: true,
    });
  });

  it('Standardの通信復旧後もクラウド元記録が不明なら勝手に新規送信しない', async () => {
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'test-user', farmId: 'test-farm-retry-guard', farmName: '試験農場',
      name: 'テスト', role: 'owner', active: true, plan: 'standard',
    }));
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    setCurrentFarmProPlanId('standard');
    window.history.pushState({}, '', '/calves');

    const offline = vi.fn(async () => { throw new Error('通信断'); });
    vi.stubGlobal('fetch', offline);
    await saveRecord('calves', { ...calf, syncRecordId: 'manual-calf:retry-33' });
    await saveRecord('cattle', existing);
    const saved = await promoteCalf('33');
    expect(saved).toMatchObject({ id: 12, calfSyncWarning: expect.any(String) });
    const localBefore = await getRecordById('calves', 33);

    // The server became reachable, but cannot confirm the original calf.
    // A legacy/unknown base is not evidence that a new calf is safe to create.
    const recovered = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/calves/record-sync' && (!init?.method || init.method === 'GET')) {
        return { ok: true, json: async () => [] };
      }
      throw new Error('想定外の新規送信');
    });
    vi.stubGlobal('fetch', recovered);
    expect(await retryPendingCalfSync()).toBe(0);
    expect(recovered.mock.calls.every(([url]) => url === '/api/calves/record-sync')).toBe(true);
    const after = await getRecordById<Calf & { cloudSyncPending?: boolean }>('calves', 33);
    expect(after?.cloudSyncPending).toBe(true);
    expect(after?.promotedCattleId).toBe(12);
    expect(after?.managementStatus).toBe('牛台帳へ移行済み');
    expect(localBefore && after?.id).toBe(localBefore?.id);
    expect(await getAllRecords<Cattle>('cattle')).toHaveLength(1);
  });

  it('Standardの通信回復時に元のクラウド記録を確認して同じIDへ更新・同期完了する', async () => {
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'test-user', farmId: 'test-farm-recovered', farmName: '試験農場',
      name: 'テスト', role: 'owner', active: true, plan: 'standard',
    }));
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    setCurrentFarmProPlanId('standard');
    window.history.pushState({}, '', '/calves');
    const syncedBefore = {
      ...calf, syncRecordId: 'manual-calf:recovery-33',
      cloudUpdatedAt: '2026-12-15T00:00:00.000Z',
      cloudSyncPending: false,
    };
    await saveRecord('calves', syncedBefore);
    await saveRecord('cattle', existing);
    const remoteOriginal = {
      ...calfRecordForCloud(syncedBefore),
      cloudUpdatedAt: syncedBefore.cloudUpdatedAt,
    };
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('一時的な通信断'); }));
    const result = await promoteCalf('33');
    expect(result).toMatchObject({ id: 12, calfSyncWarning: expect.any(String) });

    const requests: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const online = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method || 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({ url, method, headers });
      if (url === '/api/calves/record-sync' && method === 'GET') {
        return { ok: true, json: async () => [remoteOriginal] };
      }
      if (url === '/api/calves/record-sync/manual-calf%3Arecovery-33' && method === 'PUT') {
        const posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return { ok: true, json: async () => ({
          ...posted, cloudUpdatedAt: '2026-12-16T06:00:00.000Z',
        }) };
      }
      throw new Error('予期しない同期リクエスト: ' + url);
    });
    vi.stubGlobal('fetch', online);
    expect(await retryPendingCalfSync()).toBe(1);
    const puts = requests.filter(item => item.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0].headers['If-Match']).toBe(JSON.stringify(syncedBefore.cloudUpdatedAt));
    const after = await getRecordById<Calf & {
      cloudSyncPending?: boolean; cloudUpdatedAt?: string; syncRecordId?: string;
    }>('calves', 33);
    expect(after).toMatchObject({
      id: 33, promotedCattleId: 12, managementStatus: '牛台帳へ移行済み',
      syncRecordId: 'manual-calf:recovery-33',
      cloudSyncPending: false, cloudUpdatedAt: '2026-12-16T06:00:00.000Z',
    });
    expect(await getAllRecords<Cattle>('cattle')).toHaveLength(1);
    // Nothing else is pending; no second PUT or duplicate calf.
    expect(await retryPendingCalfSync()).toBe(0);
    expect(requests.filter(item => item.method === 'PUT')).toHaveLength(1);
    expect(await getAllRecords('calves')).toHaveLength(1);
  });

});

describe('共通ID付き個体の移行', () => {
  const uid='aaaa1111-1111-4111-8111-111111111111';
  beforeEach(async () => {
    vi.unstubAllGlobals(); window.localStorage.clear();
    setCurrentFarmProPlanId('free');
    for (const name of ['calves','cattle','treatments'] as const) await clearStore(name);
  });
  it('既知の共通IDは子牛から育成牛へそのまま引き継ぐ', async () => {
    await saveRecord('calves',{...calf,animalUid:uid,syncRecordId:'manual-calf:promotion-33'});
    const saved=await promoteCalf('33');
    expect(saved.animalUid).toBe(uid);
    expect(saved.sourceCalfSyncId).toBe('manual-calf:promotion-33');
    expect(await getRecordById<Calf>('calves',33)).toMatchObject({animalUid:uid,managementStatus:'牛台帳へ移行済み'});
    expect(await getAllRecords<Cattle>('cattle')).toHaveLength(1);
  });
  it('同じ端末番号と共通IDでも元のクラウド記録IDが異なる場合は保存しない', async () => {
    await saveRecord('calves',{...calf,animalUid:uid,syncRecordId:'manual-calf:promotion-33'});
    await saveRecord('cattle',{...existing,animalUid:uid,sourceCalfSyncId:'manual-calf:other'});
    const before=await getRecordById('calves',33);
    await expect(promoteCalf('33')).rejects.toThrow('識別情報を安全に確認できません');
    expect(await getRecordById('calves',33)).toEqual(before);
    expect(await getAllRecords<Cattle>('cattle')).toHaveLength(1);
  });
  it('移行再開で共通IDが矛盾する場合は保存しない', async () => {
    await saveRecord('calves',{...calf,animalUid:uid,syncRecordId:'manual-calf:promotion-33'});
    await saveRecord('cattle',{...existing,animalUid:'bbbb2222-2222-4222-8222-222222222222'});
    const before=await getRecordById('calves',33);
    await expect(promoteCalf('33')).rejects.toThrow('識別情報を安全に確認できません');
    expect(await getRecordById('calves',33)).toEqual(before);
    expect(await getAllRecords<Cattle>('cattle')).toHaveLength(1);
  });
});
