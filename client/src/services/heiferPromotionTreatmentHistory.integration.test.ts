/* @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Cattle } from '../types/cattle';
import type { Breeding } from '../types/breeding';
import { clearStore, getAllRecords, getRecordById, saveRecord } from '../storage/repository';
import { getCattleList, updateCattle } from './api';
import { promoteSavedHeifer } from './breedingStagePromotion';
import { resolveTreatmentAnimal } from '../components/TreatmentHistory';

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
});
