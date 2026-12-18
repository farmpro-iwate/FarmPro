import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getRecordById, saveRecord } from '../storage/repository';
import * as repository from '../storage/repository';
import {
  createCalving,
  deleteCalving,
  fetchCalving,
  fetchCalvings,
  registerCalvingToCalfLedger,
  updateCalving,
} from './calvingsApi';

describe('calvingsApi registration, edit, calf linkage and delete', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.plan', 'free');
    await clearStore('calvings');
    await clearStore('calves');
    await clearStore('breedings');
    await clearStore('cattle');
  });


  it('分娩一覧の繰り返し取得では未登録の子牛を自動生成せず、原本を変更しない', async () => {
    const calving = await createCalving({
      cowId: 'mother-readonly-947', cowName: '確認用母牛',
      actualCalvingDate: '2026-12-01', calfName: '',
      calfSex: '雌', calvingResult: '自然分娩', registeredToCalfLedger: false,
    });
    const beforeCalvings = await repository.getAllRecords('calvings');
    const beforeCalves = await repository.getAllRecords('calves');

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const rows = await fetchCalvings();
      expect(rows.some(row => String(row.id) === String(calving.id))).toBe(true);
    }
    expect(await repository.getAllRecords('calvings')).toEqual(beforeCalvings);
    expect(await repository.getAllRecords('calves')).toEqual(beforeCalves);
    expect(beforeCalves).toHaveLength(0);
  });

  it('明示登録後の分娩一覧再取得でも子牛を重複生成しない', async () => {
    const calving = await createCalving({
      cowId: 'mother-confirmed-947', cowName: '確認用母牛',
      actualCalvingDate: '2026-12-02', calfName: 'CALF-947-1',
      calfSex: '雌', calvingResult: '自然分娩', registeredToCalfLedger: false,
    });
    await registerCalvingToCalfLedger(String(calving.id));
    const beforeCalvings = await repository.getAllRecords('calvings');
    const beforeCalves = await repository.getAllRecords('calves');
    await fetchCalvings();
    await fetchCalvings();
    expect(await repository.getAllRecords('calvings')).toEqual(beforeCalvings);
    expect(await repository.getAllRecords('calves')).toEqual(beforeCalves);
    expect(beforeCalves).toHaveLength(1);
  });

  it('分娩記録を登録して編集できる', async () => {
    const created = await createCalving({
      cowId: '9130',
      cowName: 'はな',
      actualCalvingDate: '2026-09-29',
      calfName: 'C-001',
      calfSex: 'メス',
      birthWeightKg: 31,
      calvingResult: '自然分娩',
      colostrumStatus: '未確認',
      memo: '登録時',
      registeredToCalfLedger: false,
    });

    expect(created.id).toBeTruthy();

    await updateCalving(String(created.id), {
      ...created,
      birthWeightKg: 32,
      colostrumStatus: '確認済み',
      memo: '編集後',
    });

    const reloaded = await fetchCalving(String(created.id));
    expect(reloaded.cowId).toBe('9130');
    expect(reloaded.cowName).toBe('はな');
    expect(reloaded.birthWeightKg).toBe(32);
    expect(reloaded.colostrumStatus).toBe('確認済み');
    expect(reloaded.memo).toBe('編集後');
  });

  it('通常分娩を子牛台帳へ登録すると分娩記録と子牛が相互に紐づく', async () => {
    const created = await createCalving({
      cowId: '9130',
      cowName: 'はな',
      actualCalvingDate: '2026-09-29',
      calfName: 'C-002',
      calfSex: 'オス',
      birthWeightKg: 34,
      calvingResult: '自然分娩',
      colostrumStatus: '確認済み',
      memo: '子牛連携テスト',
      registeredToCalfLedger: false,
    });

    const result = await registerCalvingToCalfLedger(String(created.id));

    expect(result.ok).toBe(true);
    expect(result.calving.registeredToCalfLedger).toBe(true);
    expect(result.calving.calfId).toBe(String(result.calf.id));
    expect(result.calf.calvingId).toBe(String(created.id));
    expect(result.calf.earTag).toBe('C-002');
    expect(result.calf.calfNumber).toBe('C-002');
    expect(result.calf.name).toBe('');
    expect(result.calf.recipientCowId).toBe('9130');
    expect(result.calf.recipientCowName).toBe('はな');
    expect(result.calf.birthDate).toBe('2026-09-29');
    expect(result.calf.birthWeightKg).toBe(34);
    expect(result.calf.calvingId).toBe(String(created.id));
    expect(String(result.calf.memo)).not.toContain('分娩記録ID:');
    expect(String(result.calf.memo)).not.toContain('繁殖記録ID:');
    expect(String(result.calf.memo)).toContain('子牛連携テスト');
  });

  it('耳標未装着の分娩から登録しても名号へ耳標の状態を入れない', async () => {
    const created = await createCalving({
      cowId: '9130', cowName: 'はな', actualCalvingDate: '2026-09-29', calfName: '',
      calfSex: 'メス', birthWeightKg: 30, calvingResult: '自然分娩', registeredToCalfLedger: false,
    });

    const result = await registerCalvingToCalfLedger(String(created.id));
    const reloaded = await getRecordById<any>('calves', result.calf.id);

    expect(reloaded.name).toBe('');
    expect(reloaded.earTag).toBe('');
    expect(reloaded.calfNumber).toBe(`TEMP-${created.id}`);
    expect(reloaded.calvingId).toBe(String(created.id));
    expect(reloaded.motherCowId).toBe('9130');
    expect(result.calving.calfId).toBe(String(result.calf.id));
  });

  it('死産は子牛台帳へ登録しない', async () => {
    const created = await createCalving({
      cowId: '9130',
      cowName: 'はな',
      actualCalvingDate: '2026-09-29',
      calfName: '',
      calfSex: '不明',
      birthWeightKg: '',
      calvingResult: '死産',
      colostrumStatus: '未確認',
      registeredToCalfLedger: false,
    });

    await expect(registerCalvingToCalfLedger(String(created.id))).rejects.toThrow(
      '死産の記録は子牛台帳へ登録しません。',
    );

    const calves = await getRecordById<any>('calves', 1);
    expect(calves).toBeUndefined();
  });

  it('登録準備中に同じ端末IDへ別の子牛が保存された場合は上書きせず、分娩との紐づけも変更しない', async () => {
    const created = await createCalving({
      cowId: 'FIXTURE-MOTHER', actualCalvingDate: '2026-10-30', calfName: 'FIXTURE-BIRTH',
      calvingResult: '自然分娩', registeredToCalfLedger: false,
    });
    const originalGetAll = repository.getAllRecords;
    vi.spyOn(repository, 'getAllRecords').mockImplementationOnce(async (store) => {
      const before = await originalGetAll(store);
      await saveRecord('calves', { id: 1, name: '別操作で保存された子牛', calvingId: 'different-calving' });
      return before;
    });
    await expect(registerCalvingToCalfLedger(String(created.id))).rejects.toThrow('登録対象の記録が変更されました');
    expect(await getRecordById('calves', 1)).toMatchObject({ name: '別操作で保存された子牛', calvingId: 'different-calving' });
    expect(await getRecordById('calvings', String(created.id))).toMatchObject({ registeredToCalfLedger: false });
  });

  it('同じ分娩IDの子牛が存在すれば登録済みフラグがfalseでも二重登録しない', async () => {
    const calving = await createCalving({
      cowId: 'mother-1', cowName: '母牛A', actualCalvingDate: '2026-11-11',
      calfName: '', calfSex: 'メス', calvingResult: '自然分娩',
      registeredToCalfLedger: false,
    });
    await saveRecord('calves', {
      id: 8, calvingId: String(calving.id), calfNumber: `TEMP-${calving.id}`,
      birthday: '2026-11-11', motherCowId: 'mother-1',
    });
    await expect(registerCalvingToCalfLedger(String(calving.id))).rejects.toThrow('すでに子牛台帳へ登録済み');
    const rows = await repository.getAllRecords<any>('calves');
    expect(rows).toHaveLength(1);
    expect(await getRecordById('calvings', String(calving.id))).toMatchObject({ registeredToCalfLedger: false });
  });

  it('同じ分娩IDの子牛が準備中に別操作で追加されても原本と分娩を変更しない', async () => {
    const calving = await createCalving({
      cowId: 'mother-2', cowName: '母牛B', actualCalvingDate: '2026-11-11',
      calfName: '', calfSex: 'メス', calvingResult: '自然分娩',
      registeredToCalfLedger: false,
    });
    const originalGetAll = repository.getAllRecords;
    vi.spyOn(repository, 'getAllRecords').mockImplementationOnce(async (store) => {
      const before = await originalGetAll(store);
      await saveRecord('calves', {
        id: 8, calvingId: String(calving.id), calfNumber: `TEMP-${calving.id}`,
        birthday: '2026-11-11', motherCowId: 'mother-2',
      });
      return before;
    });
    await expect(registerCalvingToCalfLedger(String(calving.id))).rejects.toThrow('登録対象の記録が変更されました');
    const rows = await originalGetAll<any>('calves');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 8, calvingId: String(calving.id) });
    expect(await getRecordById('calvings', String(calving.id))).toMatchObject({ registeredToCalfLedger: false });
  });

  it('繁殖記録に連携した分娩を削除すると繁殖記録を受胎へ戻し、子牛は自動削除しない', async () => {
    await saveRecord('breedings', {
      id: 'breed-1',
      cowEarTag: '9130',
      cowName: 'はな',
      breedingMethod: '種付',
      breedingStatus: '受胎',
      pregnancyResult: '受胎',
      expectedCalvingDate: '2026-09-29',
      inseminationDate: '2025-12-18',
      calvingId: '',
      calvedAt: '',
    } as any);

    const created = await createCalving({
      cowId: '9130',
      cowName: 'はな',
      actualCalvingDate: '2026-09-29',
      calfName: 'C-003',
      calfSex: 'メス',
      birthWeightKg: 30,
      calvingResult: '自然分娩',
      colostrumStatus: '確認済み',
      breedingId: 'breed-1',
      registeredToCalfLedger: false,
    });

    const linkedBreeding = await getRecordById<any>('breedings', 'breed-1');
    expect(linkedBreeding.breedingStatus).toBe('分娩済み');
    expect(String(linkedBreeding.calvingId)).toBe(String(created.id));

    const registered = await registerCalvingToCalfLedger(String(created.id));
    const calfId = registered.calf.id;

    await deleteCalving(String(created.id));

    await expect(fetchCalving(String(created.id))).rejects.toThrow('分娩記録が見つかりません。');

    const revertedBreeding = await getRecordById<any>('breedings', 'breed-1');
    expect(revertedBreeding.breedingStatus).toBe('受胎');
    expect(revertedBreeding.calvingId).toBe('');
    expect(revertedBreeding.calvedAt).toBe('');

    const remainingCalf = await getRecordById<any>('calves', calfId);
    expect(remainingCalf).toBeTruthy();
    expect(remainingCalf.calvingId).toBe(String(created.id));
  });
});

it('ET parentage is preserved when the local breeding row is unavailable',async()=>{
  window.localStorage.clear();window.localStorage.setItem('farmpro.plan','free');
  await clearStore('calvings');await clearStore('calves');await clearStore('breedings');await clearStore('cattle');
  const uid='aaaa1111-1111-4111-8111-111111111111';
  await saveRecord('cattle',{id:22,earTag:'RECIPIENT',name:'代理母',animalUid:uid,syncId:'idn:1234567890'});
  await saveRecord('breedings',{id:'et-breeding',recordKind:'standard',cowEarTag:'RECIPIENT',cowName:'代理母',targetAnimalUid:uid,targetAnimalSyncId:'idn:1234567890',targetAnimalKind:'cattle',breedingMethod:'受精卵移植',donorCowEarTag:'DONOR',donorCowName:'遺伝的母牛',embryoSireName:'父牛'});
  const birth=await createCalving({breedingId:'et-breeding',cattleId:'22',cowId:'RECIPIENT',cowName:'代理母',actualCalvingDate:'2026-12-18',calfName:'ET-FIXTURE'});
  await clearStore('breedings');
  const result=await registerCalvingToCalfLedger(birth.id!);
  expect(result.calf).toMatchObject({recipientCowId:'RECIPIENT',recipientCowName:'代理母',recipientAnimalUid:uid,geneticMotherCowId:'DONOR',geneticMotherCowName:'遺伝的母牛',sireName:'父牛',breedingMethod:'受精卵移植'});
  expect(result.calving).toMatchObject({targetAnimalUid:uid,calfAnimalUid:result.calf.animalUid});
});
