import 'fake-indexeddb/auto';

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { clearStore } from '../storage/repository';
import { createCalf, deleteCalf, getCalf, getCalfList, updateCalf } from './calfApi';
import { getAnimalSyncContext } from './animalRecordSyncSafety';
import type { CalfInput } from '../types/calf';

const farmId = 'free-local-calf-safety-fixture';

function sampleCalf(number: string): CalfInput {
  return {
    calfNumber: number,
    identificationNumber: '',
    name: 'テスト子牛',
    birthday: '2026-11-11',
    sex: '雄',
    motherName: '母牛A',
    motherCowId: 'COW-A',
    motherCowName: '母牛A',
    breedingMethod: '人工授精',
    sireName: '父牛A',
    startWeight: 35,
    currentWeight: 35,
    elapsedDays: 0,
    milkAmount: 0,
    starterAmount: 0,
    feedingMethod: '母乳哺育',
    weaningPlannedDate: '',
    weaningDate: '',
    weaningStatus: '離乳前',
    weaningWeight: 0,
    weaningStarterAmount: 0,
    milkEndDate: '',
    managementStatus: '育成中',
    note: 'Free端末内保存',
  };
}

describe('Free calf local-only data safety', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-local-user', farmId, name: 'Free test', farmName: 'Free farm',
      role: 'owner', active: true, plan: 'free',
    }));
    await clearStore('calves');
    fetchSpy = vi.fn(() => Promise.reject(new Error('Free must not call cloud APIs')));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps create, read, edit and list local without cloud calls', async () => {
    expect(getAnimalSyncContext().cloudEnabled).toBe(false);
    const created = await createCalf(sampleCalf('FREE-1001'));
    const edited = await updateCalf(String(created.id), {
      ...sampleCalf('FREE-1001'), name: '更新した名号', note: '編集後も端末内で保持',
    });
    const reloaded = await getCalf(String(created.id));
    const listed = await getCalfList();

    expect(edited.id).toBe(created.id);
    expect(reloaded.name).toBe('更新した名号');
    expect(reloaded.note).toBe('編集後も端末内で保持');
    expect(listed.filter(row => row.calfNumber === 'FREE-1001')).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects duplicate official numbers without losing the original', async () => {
    const original = await createCalf(sampleCalf('FREE-2001'));
    await expect(createCalf({
      ...sampleCalf('FREE-2001'), name: '重複登録',
    })).rejects.toThrow();
    expect((await getCalf(String(original.id))).name).toBe('テスト子牛');
    expect((await getCalfList()).filter(row => row.calfNumber === 'FREE-2001')).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('isolates each Free farm on the same device and restores its own records on return', async () => {
    const original = await createCalf(sampleCalf('FREE-FARM-A'));
    expect((await getCalfList()).map(row => row.calfNumber)).toContain('FREE-FARM-A');

    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'another-free-user', farmId: 'another-free-farm-fixture',
      name: 'Other Free test', farmName: 'Other Free farm',
      role: 'owner', active: true, plan: 'free',
    }));
    expect((await getCalfList()).some(row => row.calfNumber === 'FREE-FARM-A')).toBe(false);
    const other = await createCalf(sampleCalf('FREE-FARM-B'));
    expect((await getCalfList()).some(row => row.calfNumber === 'FREE-FARM-B')).toBe(true);

    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-local-user', farmId,
      name: 'Free test', farmName: 'Free farm',
      role: 'owner', active: true, plan: 'free',
    }));
    expect((await getCalf(String(original.id))).calfNumber).toBe('FREE-FARM-A');
    expect((await getCalfList()).some(row => row.calfNumber === 'FREE-FARM-B')).toBe(false);
    expect(other.calfNumber).toBe('FREE-FARM-B');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('deletes only the requested local calf without cloud calls', async () => {
    const one = await createCalf(sampleCalf('FREE-3001'));
    const two = await createCalf(sampleCalf('FREE-3002'));
    await deleteCalf(one.id);
    await expect(getCalf(String(one.id))).rejects.toThrow();
    expect((await getCalf(String(two.id))).calfNumber).toBe('FREE-3002');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
