import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, saveRecord } from '../storage/repository';
import { createCalf, deleteCalf, getCalf, getCalfList, getCalfListForHomeSummary, registerCalfEarTag, updateCalf, updateCalfFeedingWeaning } from './calfApi';
import type { CalfInput } from '../types/calf';

function setFixtureUser(farmId = 'farm-calf-api-fixture') {
  window.localStorage.setItem('farmpro.authUser', JSON.stringify({
    id: 'calf-api-fixture-user', farmId, name: 'Fixture user', farmName: 'Fixture farm',
    role: 'owner', active: true, plan: 'free',
  }));
}

function etCalfInput(): CalfInput {
  return {
    calfNumber: 'ET-001',
    identificationNumber: '',
    name: 'ET子牛',
    birthday: '2026-09-27',
    sex: '雌',
    motherName: '供卵牛A',
    motherCowId: 'DONOR-001',
    motherCowName: '供卵牛A',
    breedingMethod: '受精卵移植',
    recipientCowId: 'RECIP-001',
    recipientCowName: '受卵牛A',
    geneticMotherCowId: 'DONOR-001',
    geneticMotherCowName: '供卵牛A',
    sireName: '父牛A',
    startWeight: 35,
    currentWeight: 35,
    elapsedDays: 0,
    milkAmount: 0,
    starterAmount: 0,
    feedingMethod: '人工哺育',
    weaningPlannedDate: '',
    weaningDate: '',
    weaningStatus: '離乳前',
    weaningWeight: 0,
    weaningStarterAmount: 0,
    milkEndDate: '',
    managementStatus: '育成中',
    note: 'ET登録テスト',
  };
}

describe('calfApi ET manual registration', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('ETの受卵牛・供卵牛・父牛を保存して再取得できる', async () => {
    const saved = await createCalf(etCalfInput());
    const reloaded = await getCalf(String(saved.id));

    expect(reloaded.breedingMethod).toBe('受精卵移植');
    expect(reloaded.recipientCowId).toBe('RECIP-001');
    expect(reloaded.recipientCowName).toBe('受卵牛A');
    expect(reloaded.geneticMotherCowId).toBe('DONOR-001');
    expect(reloaded.geneticMotherCowName).toBe('供卵牛A');
    expect(reloaded.motherName).toBe('供卵牛A');
    expect(reloaded.sireName).toBe('父牛A');
  });

  it('ET情報を編集しても受卵牛・供卵牛の関係を保持できる', async () => {
    const saved = await createCalf(etCalfInput());

    await updateCalf(String(saved.id), {
      ...etCalfInput(),
      recipientCowName: '受卵牛B',
      geneticMotherCowName: '供卵牛B',
      motherName: '供卵牛B',
      motherCowName: '供卵牛B',
      sireName: '父牛B',
    });

    const reloaded = await getCalf(String(saved.id));

    expect(reloaded.breedingMethod).toBe('受精卵移植');
    expect(reloaded.recipientCowName).toBe('受卵牛B');
    expect(reloaded.geneticMotherCowName).toBe('供卵牛B');
    expect(reloaded.motherName).toBe('供卵牛B');
    expect(reloaded.sireName).toBe('父牛B');
  });
});


describe('calfApi cloud deletion', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('クラウド削除が成功してから端末内の子牛を削除する', async () => {
    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'DELETE-001',
      birthday: '2026-09-28',
    });

    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');

    let existedWhenCloudDeleteRan = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url === '/api/calves/record-sync' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            ...saved,
            id: saved.syncRecordId,
            cloudUpdatedAt: '2026-10-30T12:00:00.000Z',
          }],
        } as Response;
      }

      if (url.includes('/api/calves/record-sync/') && method === 'DELETE') {
        existedWhenCloudDeleteRan = Boolean(await getCalf(String(saved.id)));
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: saved.syncRecordId, deletedAt: '2026-10-31T12:00:00.000Z' }),
        } as Response;
      }

      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    await deleteCalf(saved.id);

    expect(existedWhenCloudDeleteRan).toBe(true);
    await expect(getCalf(String(saved.id))).rejects.toThrow('指定された子牛が見つかりません。');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('クラウド削除に失敗したら端末内の子牛を残す', async () => {
    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'DELETE-002',
      birthday: '2026-09-29',
    });

    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url === '/api/calves/record-sync' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            ...saved,
            id: saved.syncRecordId,
            cloudUpdatedAt: '2026-10-30T12:00:00.000Z',
          }],
        } as Response;
      }

      if (url.includes('/api/calves/record-sync/') && method === 'DELETE') {
        return {
          ok: false,
          status: 500,
          json: async () => ({ message: '削除同期エラー' }),
        } as Response;
      }

      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    await expect(deleteCalf(saved.id)).rejects.toThrow('削除同期エラー');
    expect((await getCalf(String(saved.id))).calfNumber).toBe('DELETE-002');
  });
});


describe('calfApi legacy compatibility', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('旧形式で耳標番号が欠けた子牛があっても新規登録できる', async () => {
    await saveRecord('calves', {
      id: 1,
      name: '旧形式子牛',
      birthday: '2026-01-01',
      sex: '雌',
      motherName: '母牛A',
      managementStatus: '育成中',
    } as any);

    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'NEW-001',
      birthday: '2026-09-30',
    });

    expect(saved.calfNumber).toBe('NEW-001');
  });

  it('旧形式で耳標番号が欠けた子牛があっても既存子牛を編集できる', async () => {
    await saveRecord('calves', {
      id: 1,
      name: '旧形式子牛',
      birthday: '2026-01-01',
      sex: '雌',
      motherName: '母牛A',
      managementStatus: '育成中',
    } as any);

    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'EDIT-001',
      birthday: '2026-10-01',
    });

    await updateCalf(String(saved.id), {
      ...etCalfInput(),
      calfNumber: 'EDIT-001',
      name: '編集後',
      birthday: '2026-10-01',
    });

    expect((await getCalf(String(saved.id))).name).toBe('編集後');
  });
});


describe('calfApi legacy numeric identifiers', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('旧形式で個体識別番号が数値でも新規登録できる', async () => {
    await saveRecord('calves', {
      id: 1,
      calfNumber: 'OLD-001',
      identificationNumber: 1234567890,
      name: '旧形式子牛',
      birthday: '2026-01-01',
      sex: '雌',
      motherName: '母牛A',
      managementStatus: '育成中',
    } as any);

    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'NEW-002',
      identificationNumber: '0987654321',
      birthday: '2026-10-02',
    });

    expect(saved.calfNumber).toBe('NEW-002');
    expect(saved.identificationNumber).toBe('0987654321');
  });

  it('旧形式で個体識別番号が数値でも既存子牛を編集できる', async () => {
    await saveRecord('calves', {
      id: 1,
      calfNumber: 'OLD-002',
      identificationNumber: 1234567890,
      name: '旧形式子牛',
      birthday: '2026-01-02',
      sex: '雌',
      motherName: '母牛B',
      managementStatus: '育成中',
    } as any);

    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'EDIT-002',
      identificationNumber: '1111111111',
      birthday: '2026-10-03',
    });

    await updateCalf(String(saved.id), {
      ...etCalfInput(),
      calfNumber: 'EDIT-002',
      identificationNumber: '1111111111',
      name: '編集確認',
      birthday: '2026-10-03',
    });

    const reloaded = await getCalf(String(saved.id));
    expect(reloaded.name).toBe('編集確認');
    expect(reloaded.identificationNumber).toBe('1111111111');
  });
});


describe('calfApi manual create sync ID', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('手動新規登録では端末内連番ではなく一意な同期IDを使う', async () => {
    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');

    let syncedUrl = '';
    let syncedBody: any = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      syncedUrl = String(input);
      syncedBody = init?.body ? JSON.parse(String(init.body)) : null;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ...syncedBody,
          cloudUpdatedAt: '2026-09-28T00:00:00.000Z',
        }),
      } as Response;
    });

    const saved = await createCalf({
      ...etCalfInput(),
      calfNumber: 'MANUAL-UNIQUE-001',
      birthday: '2026-10-04',
    });

    expect(saved.syncRecordId).toMatch(/^manual-calf:/);
    expect(syncedUrl).toContain(encodeURIComponent(saved.syncRecordId as string));
    expect(syncedBody?.id).toBe(saved.syncRecordId);
    expect(saved.syncRecordId).not.toBe(`local-calf:${saved.id}`);
  });
});



  it('旧形式の子牛を誕生日・母牛・性別の曖昧一致だけでは削除しない', async () => {
    window.localStorage.clear();
    setFixtureUser('farm-calf-api-legacy-delete-fixture');
    await saveRecord('calves', {
      id: 1,
      calfNumber: 'LEGACY-DELETE-001',
      name: '旧形式子牛',
      birthday: '2026-08-29',
      sex: '雌',
      motherName: '母牛Z',
      managementStatus: '育成中',
    } as any);

    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url === '/api/calves/record-sync' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            id: 'manual-calf:deleted-legacy',
            birthday: '2026-08-29',
            sex: '雌',
            motherName: '母牛Z',
            deletedAt: '2026-09-29T00:00:00.000Z',
            cloudUpdatedAt: '2026-09-29T00:00:00.000Z',
          }],
        } as Response;
      }

      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    const list = await getCalfList();
    expect(list.some((item) => item.calfNumber === 'LEGACY-DELETE-001')).toBe(true);
    expect((await getCalf('1')).calfNumber).toBe('LEGACY-DELETE-001');
  });

describe('calfApi cloud tombstone safety', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('削除済みクラウド記録を曖昧一致だけで別の子牛へ適用しない', async () => {
    const local = await createCalf({
      ...etCalfInput(),
      calfNumber: 'KEEP-001',
      birthday: '2026-10-05',
      sex: '雌',
      motherName: '母牛X',
      motherCowName: '母牛X',
    });

    await saveRecord('calves', {
      ...local,
      syncRecordId: 'manual-calf:keep-001',
    } as any);

    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url === '/api/calves/record-sync' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            id: 'manual-calf:deleted-other',
            birthday: '2026-10-05',
            sex: '雌',
            motherName: '母牛X',
            deletedAt: '2026-09-28T00:00:00.000Z',
          }],
        } as Response;
      }

      throw new Error(`unexpected fetch: ${method} ${url}`);
    });

    const list = await getCalfList();
    expect(list.some((item) => item.calfNumber === 'KEEP-001')).toBe(true);
  });
});

describe('calfApi create edit ear-tag and delete flow', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('耳標未装着で新規登録し、後から正式耳標を登録して編集できる', async () => {
    const created = await createCalf({
      ...etCalfInput(),
      calfNumber: '',
      name: '',
      birthday: '2026-10-06',
      note: '耳標未装着で登録',
    });

    expect(created.calfNumber).toMatch(/^TEMP-MANUAL-/);
    expect(created.temporaryCalfNumber).toBe(created.calfNumber);
    expect(created.name).toBe('');

    const tagged = await registerCalfEarTag(String(created.id), 'CALF-1001');
    expect(tagged.calfNumber).toBe('CALF-1001');
    expect(tagged.temporaryCalfNumber).toBe(created.temporaryCalfNumber);
    expect(tagged.name).toBe('');

    await updateCalf(String(created.id), {
      ...etCalfInput(),
      calfNumber: 'CALF-1001',
      name: 'はる',
      birthday: '2026-10-06',
      note: '耳標登録後に編集',
    });

    const reloaded = await getCalf(String(created.id));
    expect(reloaded.calfNumber).toBe('CALF-1001');
    expect(reloaded.name).toBe('はる');
    expect(reloaded.note).toBe('耳標登録後に編集');
  });

  it('正式耳標がある名号未定の子牛は名号を空欄のまま保存する', async () => {
    const created = await createCalf({ ...etCalfInput(), calfNumber: 'CALF-UNNAMED', name: '' });
    const reloaded = await getCalf(String(created.id));

    expect(reloaded.calfNumber).toBe('CALF-UNNAMED');
    expect(reloaded.name).toBe('');
    expect(reloaded.temporaryCalfNumber).toBeUndefined();
  });

  it('正式耳標の重複登録を拒否する', async () => {
    const first = await createCalf({
      ...etCalfInput(),
      calfNumber: 'CALF-2001',
      birthday: '2026-10-07',
    });
    const second = await createCalf({
      ...etCalfInput(),
      calfNumber: '',
      birthday: '2026-10-08',
    });

    expect(first.calfNumber).toBe('CALF-2001');
    await expect(registerCalfEarTag(String(second.id), 'CALF-2001')).rejects.toThrow(
      '耳標番号「CALF-2001」はすでに子牛台帳へ登録されています。',
    );
  });

  it('Freeでは子牛を端末内から削除し、再取得できなくなる', async () => {
    const created = await createCalf({
      ...etCalfInput(),
      calfNumber: 'CALF-DELETE-LOCAL',
      birthday: '2026-10-09',
    });

    await deleteCalf(created.id);

    await expect(getCalf(String(created.id))).rejects.toThrow('指定された子牛が見つかりません。');
  });
});

describe('calfApi feeding-only updates with pre-existing temporary number duplicates', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-calf-feeding-duplicate-fixture');
    await clearStore('calves');
  });

  it('edits only the selected calf despite a historical duplicate temporary number', async () => {
    const original = await createCalf({
      ...etCalfInput(),
      calfNumber: 'TEMP-calving_1794356714728_bx44a9',
      name: '',
      birthday: '2026-11-11',
      motherName: 'りつか',
      feedingMethod: '母乳哺育',
      weaningStatus: '離乳前',
    });
    const duplicate = {
      ...original,
      id: original.id + 1,
      syncRecordId: 'calving:another-historical-entry',
      motherSeparationDate: '',
    };
    await saveRecord('calves', duplicate);
    const duplicateBefore = await getCalf(String(duplicate.id));

    await expect(updateCalf(String(original.id), {
      ...etCalfInput(),
      calfNumber: original.calfNumber,
      identificationNumber: '',
      birthday: original.birthday,
    })).rejects.toThrow('すでに子牛台帳へ登録されています');

    await updateCalfFeedingWeaning(String(original.id), {
      feedingMethod: '人工哺育', weaningStatus: '離乳前',
      weaningDate: '', weaningWeight: 0, weaningStarterAmount: 0,
      milkAmount: 4, starterAmount: 0, milkEndDate: '',
      motherSeparationDate: '2026-11-19',
    });

    const edited = await getCalf(String(original.id));
    expect(edited.feedingMethod).toBe('人工哺育');
    expect(edited.motherSeparationDate).toBe('2026-11-19');
    expect(edited.weaningStatus).toBe('離乳前');
    expect(edited.calfNumber).toBe(original.calfNumber);
    expect(edited.syncRecordId).toBe(original.syncRecordId);
    expect(edited.motherName).toBe('りつか');
    expect(await getCalf(String(duplicate.id))).toEqual(duplicateBefore);
  });
});


describe('calfApi cloud import identity safety', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-calf-cloud-id-conflict');
    await clearStore('calves');
  });

  it('異なる正式耳標が同じ旧分娩IDを持ってもクラウドのミルク終了日で別個体を上書きしない', async () => {
    await saveRecord('calves', {
      ...etCalfInput(),
      id: 401, calfNumber: '6613', calvingId: 'shared-old-calving',
      birthday: '2026-11-11', motherName: '母牛A', milkEndDate: '',
      updatedAt: '2026-11-20T00:00:00.000Z', cloudSyncPending: false,
    } as any);

    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/calves/record-sync' && (init?.method || 'GET') === 'GET') {
        return { ok: true, status: 200, json: async () => [{
          id: 'manual-calf:distinct-6967',
          calfNumber: '6967', calvingId: 'shared-old-calving',
          birthday: '2026-11-08', motherName: '母牛B',
          milkEndDate: '2026-11-28',
          updatedAt: '2026-11-29T00:00:00.000Z',
          cloudUpdatedAt: '2026-11-29T00:00:00.000Z',
        }] } as Response;
      }
      throw new Error('Unexpected network request');
    });

    const list = await getCalfList();
    expect(list.map(row => row.calfNumber).sort()).toEqual(['6613', '6967']);
    expect((await getCalf('401')).milkEndDate).toBe('');
    expect(list.find(row => row.calfNumber === '6967')?.milkEndDate).toBe('2026-11-28');
  });
});

describe('calfApi Home cloud summary identity regression', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-calf-home-summary-identity');
    await clearStore('calves');
  });

  it('異なる分娩IDの仮番号子牛を同じ生年月日・母牛・性別だけで統合しない', async () => {
    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    let cloudGets = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/calves/record-sync' && (init?.method || 'GET') === 'GET') {
        cloudGets += 1;
        return { ok: true, status: 200, json: async () => [
          { id: 'calving:temp-one', calfNumber: 'TEMP-calving-one', calvingId: 'temp-one',
            birthday: '2026-11-11', motherName: '母牛A', sex: '雌',
            milkEndDate: '', cloudUpdatedAt: '2026-11-29T01:00:00.000Z' },
          { id: 'calving:temp-two', calfNumber: 'TEMP-calving-two', calvingId: 'temp-two',
            birthday: '2026-11-11', motherName: '母牛A', sex: '雌',
            milkEndDate: '2026-11-28', cloudUpdatedAt: '2026-11-29T02:00:00.000Z' },
        ] } as Response;
      }
      throw new Error('Unexpected network request');
    });
    const home = await getCalfListForHomeSummary();
    expect(cloudGets).toBe(1);
    expect(home.map(row => row.calvingId).sort()).toEqual(['temp-one', 'temp-two']);
  });

  it('正式耳標が異なる2頭は生年月日・母牛・性別が同じでも両方表示する', async () => {
    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/calves/record-sync' && (init?.method || 'GET') === 'GET') {
        return { ok: true, status: 200, json: async () => [
          { id: 'manual-calf:summary-a', calfNumber: '6967',
            birthday: '2026-11-11', motherName: '母牛A', sex: '雌',
            milkEndDate: '2026-11-28', cloudUpdatedAt: '2026-11-29T01:00:00.000Z' },
          { id: 'manual-calf:summary-b', calfNumber: '6613',
            birthday: '2026-11-11', motherName: '母牛A', sex: '雌',
            milkEndDate: '', cloudUpdatedAt: '2026-11-29T02:00:00.000Z' },
        ] } as Response;
      }
      throw new Error('Unexpected network request');
    });
    const home = await getCalfListForHomeSummary();
    expect(home.map(row => row.calfNumber).sort()).toEqual(['6613', '6967']);
  });
});

describe('calfApi resident count and pending records regression', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-calf-count-regression');
    await clearStore('calves');
  });

  it('同じ誕生日の仮番号子牛と別の子牛を重複扱いせず保持する', async () => {
    await saveRecord('calves', {
      ...etCalfInput(),
      id: 101,
      calfNumber: 'TEMP-calving-one',
      birthday: '2026-11-11',
      calvingId: 'calving-one',
      motherName: '母牛A',
      milkEndDate: '',
      cloudSyncPending: true,
      syncRecordId: 'calving:one',
    } as any);
    await saveRecord('calves', {
      ...etCalfInput(),
      id: 102,
      calfNumber: 'TEMP-calving-two',
      birthday: '2026-11-11',
      calvingId: 'calving-two',
      motherName: '母牛B',
      milkEndDate: '2026-11-28',
      syncRecordId: 'calving:two',
    } as any);
    const list = await getCalfList();
    expect(list).toHaveLength(2);
    expect(list.find((row) => row.id === 101)).toMatchObject({
      calfNumber: 'TEMP-calving-one', cloudSyncPending: true, milkEndDate: '',
    });
    expect(list.find((row) => row.id === 102)?.milkEndDate).toBe('2026-11-28');
  });

  it('同期保留1件を含む在籍5頭を一覧から消さない', async () => {
    const numbers = ['6892', '6891', '6967', '6613', 'TEMP-calving-1111'];
    for (const [index, calfNumber] of numbers.entries()) {
      await saveRecord('calves', {
        ...etCalfInput(),
        id: 201 + index,
        calfNumber,
        birthday: calfNumber.startsWith('TEMP-') ? '2026-11-11' : '2026-11-08',
        calvingId: `calving-${index}`,
        motherName: `母牛${index}`,
        weaningStatus: index === 4 ? '離乳前' : '離乳済み',
        weaningDate: index === 4 ? '' : '2026-11-25',
        milkEndDate: calfNumber === '6967' ? '2026-11-28' : '',
        cloudSyncPending: index === 4,
        syncRecordId: `calving:${index}`,
      } as any);
    }
    const list = await getCalfList();
    expect(list).toHaveLength(5);
    expect(list.filter((row) => row.cloudSyncPending)).toHaveLength(1);
    expect(list.filter((row) => row.weaningStatus === '離乳前')).toHaveLength(1);
    expect(list.filter((row) => row.weaningStatus === '離乳済み')).toHaveLength(4);
    expect(list.filter((row) => Boolean(row.milkEndDate)).map((row) => row.calfNumber)).toEqual(['6967']);
  });
  it('異なる耳標の2頭が誤って同じ分娩IDを持っていても台帳から消さない', async () => {
    await saveRecord('calves', {
      ...etCalfInput(), id: 301, calfNumber: '6967',
      calvingId: 'old-shared-calving', syncRecordId: 'calving:6967',
      birthday: '2026-11-08', motherName: '母牛A',
      milkEndDate: '2026-11-28', cloudSyncPending: false,
    } as any);
    await saveRecord('calves', {
      ...etCalfInput(), id: 302, calfNumber: '6613',
      calvingId: 'old-shared-calving', syncRecordId: 'calving:6613',
      birthday: '2026-11-11', motherName: '母牛B',
      milkEndDate: '', cloudSyncPending: true,
    } as any);
    const list = await getCalfList();
    expect(list.map(row => row.calfNumber).sort()).toEqual(['6613', '6967']);
    expect(list.find(row => row.calfNumber === '6967')?.milkEndDate).toBe('2026-11-28');
    expect(list.find(row => row.calfNumber === '6613')?.milkEndDate).toBe('');
  });

});
