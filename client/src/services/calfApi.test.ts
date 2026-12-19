import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecord, saveRecordPreservingTimestamps } from '../storage/repository';
import { createCalf, deleteCalf, getCalf, getCalfList, markCalfSold, resetCalfSoldStatus, registerCalfEarTag, updateCalf, updateCalfFeedingWeaning } from './calfApi';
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

describe('Issue #947 duplicate originals versus cloud tombstone', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-cloud-duplicate-tombstone-fixture');
    await clearStore('calves');
  });

  it('does not remove either original when cloud marks one linked calf deleted', async () => {
    const first = {
      id: 81, calvingId: 'birth-947', calfNumber: 'TEMP-A',
      syncRecordId: 'calving:birth-947', birthday: '2026-11-11',
      createdAt: '2026-11-11T00:25:15.282Z', updatedAt: '2026-11-12T00:00:00.000Z',
      cloudUpdatedAt: '2026-11-12T00:00:00.000Z', cloudSyncPending: false,
    };
    const second = {
      id: 82, calvingId: 'birth-947', calfNumber: 'TEMP-B',
      syncRecordId: 'manual-calf:other-947', birthday: '2026-11-11',
      createdAt: '2026-11-19T03:49:05.716Z', updatedAt: '2026-11-19T04:00:00.000Z',
      cloudUpdatedAt: '2026-11-19T04:00:00.000Z', cloudSyncPending: false,
    };
    await saveRecordPreservingTimestamps('calves', first);
    await saveRecordPreservingTimestamps('calves', second);
    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/calves/record-sync' && (!init?.method || init.method === 'GET')) {
        return { ok: true, status: 200, json: async () => [{
          id: 'calving:birth-947', deletedAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          cloudUpdatedAt: '2026-12-01T00:00:00.000Z',
        }] } as Response;
      }
      throw new Error('Unexpected request');
    });
    await getCalfList();
    expect((await getAllRecords('calves')).map(row => row.id).sort()).toEqual([81, 82]);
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

  it('同じ分娩に紐づく子牛が2件ある場合は両方の削除を拒否し原本を保護する', async () => {
    await saveRecordPreservingTimestamps('calves', {
      id: 61, calfNumber: 'TEMP-c1', birthday: '2026-11-11', calvingId: 'c1',
    });
    await saveRecordPreservingTimestamps('calves', {
      id: 62, calfNumber: 'TEMP-c1', birthday: '2026-11-11', calvingId: 'c1',
    });
    const before = await getAllRecords('calves');
    for (const id of [61, 62]) {
      await expect(deleteCalf(id)).rejects.toThrow('同じ分娩記録に紐づく子牛が複数');
    }
    expect(await getAllRecords('calves')).toEqual(before);
  });

  it('分娩参照がない独立した子牛の通常削除は従来どおり動作する', async () => {
    await saveRecordPreservingTimestamps('calves', {
      id: 63, calfNumber: 'TEST-63', birthday: '2026-11-12',
    });
    await deleteCalf(63);
    expect((await getAllRecords('calves')).some(record => record.id === 63)).toBe(false);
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
      // Historical duplicate predates UID issuance; it shares a temporary tag, not the new UID.
      animalUid: undefined,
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

describe('Issue #947 manual registration replay safety', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-manual-replay-fixture');
    await clearStore('calves');
  });

  it('rejects repeated registration of the same ear tag without modifying the original', async () => {
    const input = { ...etCalfInput(), calfNumber: 'EAR-947-REPLAY', birthday: '2026-12-01' };
    const first = await createCalf(input);
    const before = await getAllRecords('calves');

    await expect(createCalf(input)).rejects.toThrow('すでに子牛台帳へ登録されています');
    expect(await getAllRecords('calves')).toEqual(before);
    expect((await getCalf(String(first.id))).calfNumber).toBe('EAR-947-REPLAY');
  });

  it('rejects a second ear tag using an existing individual identification number', async () => {
    await createCalf({
      ...etCalfInput(), calfNumber: 'EAR-947-A', identificationNumber: 'IND-947-UNIQUE',
    });
    const before = await getAllRecords('calves');

    await expect(createCalf({
      ...etCalfInput(), calfNumber: 'EAR-947-B', identificationNumber: 'IND-947-UNIQUE',
    })).rejects.toThrow('すでに子牛台帳へ登録されています');
    expect(await getAllRecords('calves')).toEqual(before);
  });

  it('allows distinct untagged twins without falsely merging them', async () => {
    const input = { ...etCalfInput(), calfNumber: '', identificationNumber: '', birthday: '2026-12-01' };
    const first = await createCalf(input);
    const second = await createCalf(input);

    expect(first.id).not.toBe(second.id);
    expect(first.calfNumber).not.toBe(second.calfNumber);
    expect((await getAllRecords('calves')).length).toBe(2);
  });
});

describe('Issue #947 idempotent manual calf submission', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-idempotent-manual-fixture');
    await clearStore('calves');
  });

  it('a repeated untagged submission returns the original without creating a second row', async () => {
    const input = { ...etCalfInput(), calfNumber: '', identificationNumber: '' };
    const first = await createCalf(input, 'submission-947-same');
    const snapshot = await getAllRecords('calves');
    const repeated = await createCalf(input, 'submission-947-same');

    expect(repeated.id).toBe(first.id);
    expect(repeated.syncRecordId).toBe(first.syncRecordId);
    expect(await getAllRecords('calves')).toEqual(snapshot);
    expect(snapshot).toHaveLength(1);
  });

  it('distinct submission identities allow separate untagged twins', async () => {
    const input = { ...etCalfInput(), calfNumber: '', identificationNumber: '' };
    const first = await createCalf(input, 'submission-947-twin-a');
    const second = await createCalf(input, 'submission-947-twin-b');
    expect(first.id).not.toBe(second.id);
    expect(first.syncRecordId).not.toBe(second.syncRecordId);
    expect(await getAllRecords('calves')).toHaveLength(2);
  });

  it('a replay must preserve an edited original rather than overwrite it with old form data', async () => {
    const input = { ...etCalfInput(), calfNumber: '', identificationNumber: '' };
    const first = await createCalf(input, 'submission-947-edit-safe');
    await registerCalfEarTag(String(first.id), 'EAR-947-EDITED');
    const snapshot = await getAllRecords('calves');
    const repeated = await createCalf(input, 'submission-947-edit-safe');
    expect(repeated.calfNumber).toBe('EAR-947-EDITED');
    expect(await getAllRecords('calves')).toEqual(snapshot);
  });
});

describe('Issue #947 cloud pull must not overwrite another tab local calf ID', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser('farm-cloud-local-id-race-fixture');
    await clearStore('calves');
  });

  it('allocates a new local ID when a separate writer occupies the proposed ID during cloud GET', async () => {
    window.localStorage.setItem('farmpro.plan', 'standard');
    window.localStorage.setItem('farmpro.authToken', 'test-token');
    const concurrent = {
      id: 1, calfNumber: 'OTHER-LOCAL-1', birthday: '2026-11-01',
      name: '別操作の原本', syncRecordId: 'manual-calf:other-tab',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/calves/record-sync' && (!init?.method || init.method === 'GET')) {
        await saveRecordPreservingTimestamps('calves', concurrent);
        return { ok: true, status: 200, json: async () => [{
          id: 'manual-calf:cloud-animal-947', calfNumber: 'CLOUD-947',
          birthday: '2026-11-02', name: 'クラウドの別個体',
          updatedAt: '2026-12-02T00:00:00.000Z',
          cloudUpdatedAt: '2026-12-02T00:00:00.000Z',
        }] } as Response;
      }
      throw new Error('Unexpected request');
    });
    await getCalfList();
    const stored = await getAllRecords<any>('calves');
    expect(stored).toHaveLength(2);
    expect(stored.find(item => item.id === 1)).toEqual(concurrent);
    const cloud = stored.find(item => item.syncRecordId === 'manual-calf:cloud-animal-947');
    expect(cloud).toMatchObject({ id: 2, calfNumber: 'CLOUD-947' });
  });
});

describe('sale ledger is the source of calf status', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
    await clearStore('sales');
  });
  it('shows legacy status-only calves as resident and prevents a reused ID from marking another calf sold', async () => {
    const wrong = await createCalf({...etCalfInput(),calfNumber:'TEMP-a',birthday:'2026-08-29'});
    const right = await createCalf({...etCalfInput(),calfNumber:'6408',birthday:'2026-02-06'});
    await saveRecord('calves', {...wrong,managementStatus:'販売済み'});
    await saveRecord('sales', {id:'sale-1',targetType:'子牛', targetNumber:'6408',birthday:'2026-02-06',
      calfId:String(wrong.id),status:'販売済み'});
    expect((await getCalf(String(wrong.id))).managementStatus).toBe('育成中');
    const rows = await getCalfList();
    expect(rows.find(c => c.id === wrong.id)?.managementStatus).toBe('育成中');
    expect(rows.find(c => c.id === right.id)?.managementStatus).toBe('販売済み');
    expect((await getAllRecords<typeof wrong>('calves')).find(c=>c.id===wrong.id)?.managementStatus).toBe('販売済み');
    await saveRecord('calves', {...wrong,managementStatus:'育成中'});
    await markCalfSold(String(wrong.id));
    expect((await getAllRecords<typeof wrong>('calves')).find(c=>c.id===wrong.id)?.managementStatus).toBe('育成中');
    await markCalfSold(String(right.id));
    await resetCalfSoldStatus(String(right.id));
    expect((await getCalf(String(right.id))).managementStatus).toBe('販売済み');
    await expect(deleteCalf(right.id)).rejects.toThrow('販売記録がある');
    await deleteCalf(wrong.id);
    expect((await getCalfList()).length).toBe(1);
  });
  it('cannot create a sold calf without a sale record', async () => {
    await expect(createCalf({...etCalfInput(),managementStatus:'販売済み'})).rejects.toThrow('出荷・販売記録');
  });
});
