// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, getRecordById, saveRecord } from '../storage/repository';
import { createCalving, deleteCalving, registerCalvingToCalfLedger } from './calvingsApi';
import { savePregnancyCheckWithExpense } from './pregnancyCheckExpenseApi';
import { isActivePregnancyCheck } from '../utils/pregnancyCheckVisibility';
import type { Breeding } from '../types/breeding';

const breedingId = 'pregnancy-calving-flow-01';
const secondCycleId = 'pregnancy-calving-flow-02';

describe('pregnancy check to calving integration', () => {
  beforeEach(async () => {
    await clearStore('breedings');
    await clearStore('calvings');
    await clearStore('calves');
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

  it('protects an unrelated calf when a historical calving contains a stale calfId', async () => {
    await saveRecord('calves', {
      id: 13, calfNumber: '0000', name: 'テスト子牛',
      birthDate: '2026-03-01', recipientCowId: '9999',
    });
    await saveRecord('calvings', {
      id: 'historical-stale-calf-id', cowId: '9084', cowName: 'さちこ',
      actualCalvingDate: '2026-04-23', registeredToCalfLedger: false,
      calfId: '13', calfName: '6613',
    });
    await expect(registerCalvingToCalfLedger('historical-stale-calf-id'))
      .rejects.toThrow('既存データを保護');
    const original = await getRecordById<{ id: number; calfNumber: string }>('calves', 13);
    expect(original?.calfNumber).toBe('0000');
    const calving = await getRecordById<{ id: string; registeredToCalfLedger?: boolean }>('calvings', 'historical-stale-calf-id');
    expect(calving?.registeredToCalfLedger).toBe(false);
    expect((await getAllRecords('calves'))).toHaveLength(1);
  });

  it('blocks a second calf for the same calvingId even with a different local ID', async () => {
    await saveRecord('calves', {
      id: 14, calfNumber: 'another-number', name: 'りつか',
      birthDate: '2026-11-11', calvingId: 'existing-calving-01',
    });
    await saveRecord('calvings', {
      id: 'existing-calving-01', cowId: '0476', cowName: 'なおこ',
      actualCalvingDate: '2026-11-11', registeredToCalfLedger: false,
    });
    await expect(registerCalvingToCalfLedger('existing-calving-01'))
      .rejects.toThrow();
    expect(await getAllRecords('calves')).toHaveLength(1);
  });

  it('refuses to delete a calving already represented by a calf, preserving breeding status', async () => {
    const calving = await createCalving({
      cowId: '0476', cowName: 'テスト母牛',
      actualCalvingDate: '2026-12-01', calvingResult: '自然分娩', breedingId,
    });
    await saveRecord('calves', {
      id: 25, calfNumber: 'TEST25', name: 'テスト子牛',
      birthDate: '2026-12-01', calvingId: calving.id,
    });
    await expect(deleteCalving(calving.id!)).rejects.toThrow('子牛台帳');
    expect(await getRecordById('calvings', calving.id!)).toBeDefined();
    const retained = await getRecordById<Breeding & { calvingId?: string }>('breedings', breedingId);
    expect(retained?.breedingStatus).toBe('分娩済み');
    expect(retained?.calvingId).toBe(calving.id);
    expect(await getRecordById('calves', 25)).toBeDefined();
  });

  it('does not delete a calving marked registered even when the calf record is missing', async () => {
    const calving = await createCalving({
      cowId: '0476', cowName: 'テスト母牛',
      actualCalvingDate: '2026-12-01', breedingId,
    });
    await saveRecord('calvings', { ...calving, id: calving.id!, registeredToCalfLedger: true, calfId: '99' });
    await expect(deleteCalving(calving.id!)).rejects.toThrow('子牛台帳');
    expect(await getRecordById('calvings', calving.id!)).toBeDefined();
    expect((await getRecordById<Breeding>('breedings', breedingId))?.breedingStatus).toBe('分娩済み');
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
