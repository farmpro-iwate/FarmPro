/* @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Cattle } from '../types/cattle';
import type { Breeding } from '../types/breeding';
import { clearStore, getAllRecords, getRecordById, saveRecord } from '../storage/repository';
import { getCattleList, updateCattle } from './api';
import { promoteSavedHeifer } from './breedingStagePromotion';

const cow = {
  id: 12, name: 'ひめこ', earTag: '5754', identificationNumber: '1391057543',
  birthday: '2026-01-04', sex: '雌', sire: '福之姫', dam: 'ゆりひさ',
  parity: 0, blvStatus: '', stage: '育成牛', sourceCalfId: 33,
  note: '育成時代の記録', acquisitionCost: 10000,
} as Cattle;
const confirmed = {
  id: 'breeding-heifer-1', cowEarTag: '5754', cowName: 'ひめこ',
  pregnancyResult: '受胎', pregnancyCheckDate: '2026-12-15',
} as Breeding;

describe('実際のIndexedDBを通る育成牛→繁殖牛移行', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    for (const name of ['cattle', 'calves', 'treatments', 'breedings'] as const) {
      await clearStore(name);
    }
  });

  it('同じ牛の子牛台帳と投薬の原本は変更せず、牛台帳の既存IDのみ移行する', async () => {
    const calf = { id: 33, calfNumber: '5754', name: 'ひめこ', birthday: '2026-01-04' };
    const treatment = {
      id: 'medicine-5754-1', recordType: '投薬', targetNumber: '5754',
      targetName: 'ひめこ', medicineName: 'ペニシリン',
      date: '2026-12-15',
    };
    await saveRecord('cattle', cow);
    await saveRecord('calves', calf);
    await saveRecord('treatments', treatment);
    await saveRecord('breedings', confirmed);

    const calfBefore = await getRecordById('calves', 33);
    const medicineBefore = await getRecordById('treatments', 'medicine-5754-1');
    const result = await promoteSavedHeifer(confirmed, {
      listCattle: getCattleList,
      updateExistingCattle: (id, input) => updateCattle(id, input),
    });
    expect(result).toBe(true);
    const cattle = await getAllRecords<Cattle>('cattle');
    expect(cattle).toHaveLength(1);
    expect(cattle[0]).toMatchObject({
      id: 12, earTag: '5754', name: 'ひめこ',
      identificationNumber: '1391057543', stage: '繁殖牛',
      sourceCalfId: 33, acquisitionCost: 10000,
    });
    expect(await getRecordById('calves', 33)).toEqual(calfBefore);
    expect(await getRecordById('treatments', 'medicine-5754-1')).toEqual(medicineBefore);
    expect(await getAllRecords('breedings')).toHaveLength(1);

    // A repeated formal save must not generate another cattle row.
    expect(await promoteSavedHeifer(confirmed, {
      listCattle: getCattleList,
      updateExistingCattle: (id, input) => updateCattle(id, input),
    })).toBe(false);
    expect(await getAllRecords('cattle')).toHaveLength(1);
  });

  it('牛台帳に別の5754が存在する時は、どちらも移行せず保護する', async () => {
    await saveRecord('cattle', cow);
    await saveRecord('cattle', { ...cow, id: 13, name: '別の牛' });
    expect(await promoteSavedHeifer(confirmed, {
      listCattle: getCattleList,
      updateExistingCattle: (id, input) => updateCattle(id, input),
    })).toBe(false);
    const cattle = await getAllRecords<Cattle>('cattle');
    expect(cattle).toHaveLength(2);
    expect(cattle.every(c => c.stage === '育成牛')).toBe(true);
  });
});
