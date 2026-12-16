/* @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Cattle } from '../types/cattle';
import type { Breeding } from '../types/breeding';
import { clearStore, getAllRecords, getRecordById, saveRecord } from '../storage/repository';
import { getCattleList, updateCattle } from './api';
import { promoteSavedHeifer } from './breedingStagePromotion';
import { resolveTreatmentAnimal, medicationFarmStoryDetail } from '../components/TreatmentHistory';

const oldHeifer = {
  id: 12, name: 'ひめこ', earTag: '5754', identificationNumber: '1391057543',
  birthday: '2026-01-04', sex: '雌', sire: '福之姫', dam: 'ゆりひさ',
  parity: 0, blvStatus: '', stage: '育成牛', sourceCalfId: 33,
  note: '元の育成記録', acquisitionCost: 10000,
} as Cattle;
const bornCalf = {
  id: 33, calfNumber: '5754', name: 'ひめこ', birthday: '2026-01-04',
  identificationNumber: '1391057543', note: '子牛時代の履歴',
};
const medication = {
  id: 'medicine-5754-1', recordType: '投薬', targetNumber: '5754',
  targetName: 'ひめこ', medicine: 'ペニシリン',
  treatmentDate: '2026-12-15', dosage: '7',
};
const confirmed = {
  id: 'breeding-5754-1', cowEarTag: '5754', cowName: 'ひめこ',
  pregnancyResult: '受胎', pregnancyCheckDate: '2026-12-15',
} as Breeding;

describe('受胎移行と投薬履歴を横断した端末保存の統合テスト', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    for (const name of ['cattle', 'calves', 'treatments', 'breedings'] as const) await clearStore(name);
  });
  it('同じ牛IDで繁殖牛へ移行し、保存済み投薬を表示でき、原本はそのまま', async () => {
    await saveRecord('cattle', oldHeifer);
    await saveRecord('calves', bornCalf);
    await saveRecord('treatments', medication);
    await saveRecord('breedings', confirmed);
    const sourceCalf = await getRecordById('calves', 33);
    const sourceTreatment = await getRecordById('treatments', medication.id);
    const beforeLedger = {
      cattle: await getAllRecords<Cattle>('cattle'),
      calves: await getAllRecords('calves'),
    };
    expect(resolveTreatmentAnimal(medication, beforeLedger)).toEqual({
      kind: 'cattle', animal: beforeLedger.cattle[0],
    });
    const changed = await promoteSavedHeifer(confirmed, {
      listCattle: getCattleList,
      updateExistingCattle: (id, input) => updateCattle(id, input),
    });
    expect(changed).toBe(true);
    const afterLedger = {
      cattle: await getAllRecords<Cattle>('cattle'),
      calves: await getAllRecords('calves'),
    };
    expect(afterLedger.cattle).toHaveLength(1);
    expect(afterLedger.cattle[0]).toMatchObject({
      id: 12, earTag: '5754', name: 'ひめこ', stage: '繁殖牛',
      sourceCalfId: 33, identificationNumber: '1391057543', acquisitionCost: 10000,
    });
    expect(resolveTreatmentAnimal(medication, afterLedger)).toEqual({
      kind: 'cattle', animal: afterLedger.cattle[0],
    });
    expect(await getRecordById('calves', 33)).toEqual(sourceCalf);
    expect(await getRecordById('treatments', medication.id)).toEqual(sourceTreatment);
    expect(await getAllRecords('breedings')).toHaveLength(1);
    expect(await promoteSavedHeifer(confirmed, {
      listCattle: getCattleList,
      updateExistingCattle: (id, input) => updateCattle(id, input),
    })).toBe(false);
    expect(await getAllRecords('cattle')).toHaveLength(1);
  });
  it('移行元子牛との明示的な関係がなければ投薬は自動表示しない', async () => {
    await saveRecord('cattle', { ...oldHeifer, sourceCalfId: undefined });
    await saveRecord('calves', bornCalf);
    await saveRecord('treatments', medication);
    const ledger = { cattle: await getAllRecords<Cattle>('cattle'), calves: await getAllRecords('calves') };
    expect(resolveTreatmentAnimal(medication, ledger)).toBeNull();
    expect(await getRecordById('treatments', medication.id)).toMatchObject(medication);
  });
  it('12月5日バックアップ型（牛ID14・子牛ID1・移行元IDなし）でも投薬履歴を読み取りだけでつなぐ', async () => {
    // The identifiers and historical columns reflect a previously shared
    // backup; this is synthetic medication, NOT the user's 12/15 source row.
    const legacyCow = {
      ...oldHeifer, id: 14, sourceCalfId: undefined,
      acquisitionMethod: 'retained', acquisitionCost: 5700,
      syncId: 'idn:1391057543',
    } as Cattle;
    const legacyCalf = {
      ...bornCalf, id: 1, managementStatus: '育成中',
      syncRecordId: 'local-calf:1',
    };
    await saveRecord('cattle', legacyCow);
    await saveRecord('calves', legacyCalf);
    await saveRecord('treatments', medication);
    const cattleBefore = await getAllRecords('cattle');
    const calvesBefore = await getAllRecords('calves');
    const treatmentsBefore = await getAllRecords('treatments');
    const ledger = { cattle: cattleBefore, calves: calvesBefore };
    expect(resolveTreatmentAnimal(medication, ledger)).toEqual({
      kind: 'cattle', animal: cattleBefore[0],
    });
    expect(await getAllRecords('cattle')).toEqual(cattleBefore);
    expect(await getAllRecords('calves')).toEqual(calvesBefore);
    expect(await getAllRecords('treatments')).toEqual(treatmentsBefore);
  });

  it('別端末で内部IDが変わっても公的番号と不変属性が一意一致すれば参照できる', async () => {
    const copiedCow = {
      ...oldHeifer, id: 108, sourceCalfId: undefined,
      acquisitionMethod: 'retained',
    } as Cattle;
    const copiedCalf = { ...bornCalf, id: 221 };
    await saveRecord('cattle', copiedCow);
    await saveRecord('calves', copiedCalf);
    const ledger = {
      cattle: await getAllRecords<Cattle>('cattle'),
      calves: await getAllRecords('calves'),
    };
    expect(resolveTreatmentAnimal(medication, ledger)).toEqual({
      kind: 'cattle', animal: ledger.cattle[0],
    });
    expect(await getAllRecords('cattle')).toHaveLength(1);
    expect(await getAllRecords('calves')).toHaveLength(1);
  });

  it('公的番号の不一致や同番号の別牛がある場合は旧台帳を勝手に結び付けない', async () => {
    const historicCow = {
      ...oldHeifer, id: 14, sourceCalfId: undefined,
      acquisitionMethod: 'retained',
    } as Cattle;
    const conflictingCalf = { ...bornCalf, id: 1, identificationNumber: '9999999999' };
    expect(resolveTreatmentAnimal(medication, {
      cattle: [historicCow], calves: [conflictingCalf],
    })).toBeNull();
    expect(resolveTreatmentAnimal(medication, {
      cattle: [historicCow, { ...historicCow, id: 15 }], calves: [{ ...bornCalf, id: 1 }],
    })).toBeNull();
  });

  it('旧記録の12月15日投薬で農場ストーリーの未照合表示と個体カルテの履歴が一致する', async () => {
    const oldCattle = {
      ...oldHeifer, id: 14, sourceCalfId: undefined, acquisitionMethod: 'retained',
      acquisitionCost: 5700,
    } as Cattle;
    const oldCalf = { ...bornCalf, id: 1, managementStatus: '育成中' };
    await saveRecord('cattle', oldCattle);
    await saveRecord('calves', oldCalf);
    await saveRecord('treatments', medication);
    const ledger = {
      cattle: await getAllRecords<Cattle>('cattle'),
      calves: await getAllRecords('calves'),
    };
    const storedRows = await getAllRecords<typeof medication>('treatments');
    const matched = resolveTreatmentAnimal(storedRows[0], ledger);
    expect(matched).toEqual({ kind: 'cattle', animal: ledger.cattle[0] });
    const farmStoryText = medicationFarmStoryDetail(storedRows[0], Boolean(matched));
    expect(farmStoryText).toContain('薬品：ペニシリン');
    expect(farmStoryText).toContain('投薬量：7');
    expect(farmStoryText).not.toContain('照合できません');
    const cattleHistory = storedRows.filter(row => {
      const found = resolveTreatmentAnimal(row, ledger);
      return found?.kind === 'cattle' && found.animal.id === oldCattle.id;
    });
    expect(cattleHistory).toHaveLength(1);
    expect(cattleHistory[0].id).toBe(medication.id);
    expect(await getAllRecords('treatments')).toEqual(storedRows);
  });

  it('旧台帳の番号が重複して照合不明な場合、農場ストーリーの警告を消さない', () => {
    const oldCattle = {
      ...oldHeifer, id: 14, sourceCalfId: undefined, acquisitionMethod: 'retained',
    } as Cattle;
    const ledger = {
      cattle: [oldCattle, { ...oldCattle, id: 15 }],
      calves: [{ ...bornCalf, id: 1 }],
    };
    const matched = resolveTreatmentAnimal(medication, ledger);
    expect(matched).toBeNull();
    expect(medicationFarmStoryDetail(medication, Boolean(matched))).toContain('照合できません');
  });

  it('旧形式の投薬レコードでも履歴を読取専用で結び、二重表示しない', async () => {
    const cow = { ...oldHeifer, id: 41, sourceCalfId: undefined, acquisitionMethod: 'retained' } as Cattle;
    const calf = { ...bornCalf, id: 7 };
    const legacyMedication = {
      id: 123456, recordType: '投薬', targetNumber: '5754', targetName: 'ひめこ',
      treatmentDate: '2026-12-15', medicine: 'テスト薬', dosage: '7',
      syncRecordId: 'treatment:123456', cloudSyncPending: false,
    };
    await saveRecord('cattle', cow);
    await saveRecord('calves', calf);
    await saveRecord('treatments', legacyMedication);
    const before = await getAllRecords('treatments');
    const ledger = { cattle: await getAllRecords<Cattle>('cattle'), calves: await getAllRecords('calves') };
    const matched = resolveTreatmentAnimal(before[0], ledger);
    expect(matched).toEqual({ kind: 'cattle', animal: ledger.cattle[0] });
    expect(before.filter(row => resolveTreatmentAnimal(row, ledger)?.animal.id === cow.id)).toHaveLength(1);
    expect(medicationFarmStoryDetail(before[0], Boolean(matched))).not.toContain('照合できません');
    expect(await getAllRecords('treatments')).toEqual(before);
    expect((await getAllRecords('cattle'))[0]).toMatchObject({ stage: '育成牛' });
  });

});
