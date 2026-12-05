// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, getRecordById, saveRecord } from '../storage/repository';
import { createCalving, deleteCalving } from './calvingsApi';
import { savePregnancyCheckWithExpense } from './pregnancyCheckExpenseApi';
import { isActivePregnancyCheck } from '../utils/pregnancyCheckVisibility';
import type { Breeding } from '../types/breeding';

const breedingId = 'pregnancy-calving-flow-01';
const secondCycleId = 'pregnancy-calving-flow-02';

describe('pregnancy check to calving integration', () => {
  beforeEach(async () => {
    await clearStore('breedings');
    await clearStore('calvings');
    await clearStore('expenses');
    await saveRecord('breedings', {
      id: breedingId, recordKind: 'standard', cowEarTag: '0476', cowName: 'テスト母牛',
      breedingMethod: '種付', breedingStatus: '受胎',
      pregnancyCheckDate: '2026-03-01', pregnancyResult: '受胎',
    });
    await saveRecord('breedings', {
      id: secondCycleId, recordKind: 'standard', cowEarTag: '0476', cowName: 'テスト母牛',
      breedingMethod: '種付', breedingStatus: '種付実施',
      pregnancyCheckDate: '', pregnancyResult: '未鑑定',
    });
  });

  it('hides only the calved cycle, preserves history and linked fee, then restores the list on cancellation', async () => {
    await savePregnancyCheckWithExpense(breedingId, {
      pregnancyCheckDate: '2026-03-01', pregnancyResult: '受胎',
      recheckExpectedDate: '', note: '鑑定を実施', pregnancyCheckCost: '1800',
    });
    const calving = await createCalving({
      cowId: '0476', cowName: 'テスト母牛',
      actualCalvingDate: '2026-12-01', calvingResult: '自然分娩',
      breedingId,
    });
    expect(calving.id).toBeTruthy();
    const records = await getAllRecords<Breeding & { calvingId?: string }>('breedings');
    const linkedIds = new Set((await getAllRecords<{ id: string; breedingId?: string }>('calvings'))
      .map((item) => item.breedingId || '').filter(Boolean));
    const calved = records.find((record) => record.id === breedingId)!;
    const next = records.find((record) => record.id === secondCycleId)!;
    expect(isActivePregnancyCheck(calved, linkedIds)).toBe(false);
    expect(isActivePregnancyCheck(next, linkedIds)).toBe(true);
    expect(calved.pregnancyCheckDate).toBe('2026-03-01');
    expect(calved.pregnancyCheckCost).toBe('1800');
    const linkedFee = await getRecordById<{ id: string; amount: string }>('expenses', 'pregnancy-check:' + breedingId);
    expect(linkedFee?.amount).toBe('1800');

    await deleteCalving(calving.id!);
    const restored = await getRecordById<Breeding & { calvingId?: string }>('breedings', breedingId);
    const afterLinkIds = new Set((await getAllRecords<{ id: string; breedingId?: string }>('calvings'))
      .map((item) => item.breedingId || '').filter(Boolean));
    expect(restored?.breedingStatus).toBe('受胎');
    expect(isActivePregnancyCheck(restored!, afterLinkIds)).toBe(true);
    expect(restored?.pregnancyCheckDate).toBe('2026-03-01');
    expect((await getRecordById<{ id: string; amount: string }>('expenses', 'pregnancy-check:' + breedingId))?.amount).toBe('1800');
  });
});
