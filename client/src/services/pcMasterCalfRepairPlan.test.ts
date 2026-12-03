import { describe, expect, it } from 'vitest';
import { planPcMasterCalfRepair } from './pcMasterCalfRepairPlan';

const uid = '11111111-1111-4111-8111-111111111111';
const make = (calves: Record<string, unknown>[], calvings: Record<string, unknown>[] = [], sales: Record<string, unknown>[] = [], farm = 'fixture-farm') =>
  JSON.stringify({ format: 'farmpro-backup', schemaVersion: 5, appVersion: 'fixture',
    exportedAt: '2026-12-03T00:00:00Z', farm: { id: farm },
    stores: { calves, calvings, sales, medical: [{ id: 'private', cost: 999999 }] } });

describe('PC master calf repair review plan (never applies changes)', () => {
  it('does not pick a winner for duplicate 6892 and keeps unmatched phone records', () => {
    const pc = make([{ id: 1, calfNumber: '6892' }]);
    const phone = make([{ id: 7, calfNumber: '6892' }, { id: 9, calfNumber: '6892' }]);
    const before = [pc, phone];
    const plan = planPcMasterCalfRepair(pc, phone);
    expect(plan.pcRawCount).toBe(1);
    expect(plan.phoneRawCount).toBe(2);
    expect(plan.candidates[0].status).toBe('対応未確定・修正禁止');
    expect(plan.phoneUnmatchedLocalIds).toEqual([7, 9]);
    expect(plan.automaticChangesPermitted).toBe(false);
    expect([pc, phone]).toEqual(before);
    expect(JSON.stringify(plan)).not.toContain('999999');
  });

  it('holds same unique UID when PC and phone milk-end history differs', () => {
    const pc = make([{ id: 3, calfNumber: '6967', animalUid: uid, milkEndDate: '2026-11-28' }]);
    const phone = make([{ id: 81, calfNumber: '6967', animalUid: uid, milkEndDate: '' }]);
    const plan = planPcMasterCalfRepair(pc, phone);
    expect(plan.candidates[0]).toMatchObject({
      pcLocalId: 3, phoneLocalId: 81, status: '対応未確定・修正禁止',
    });
    expect(plan.candidates[0].reasons).toContain('哺乳終了日に差異（正本を確認）');
    expect(plan.automaticChangesPermitted).toBe(false);
  });

  it('flags conflicting identification despite matching UID', () => {
    const pc = make([{ id: 2, calfNumber: '5755', identificationNumber: '0001', animalUid: uid }]);
    const phone = make([{ id: 14, calfNumber: '仮-1111', identificationNumber: '0002', animalUid: uid }]);
    const plan = planPcMasterCalfRepair(pc, phone);
    expect(plan.candidates[0].status).toBe('個体情報矛盾・修正禁止');
    expect(plan.automaticChangesPermitted).toBe(false);
  });

  it('never matches reused calving references across devices as identity', () => {
    const pc = make([{ id: 2, calfNumber: '5755', calvingId: 'shared' }]);
    const phone = make([{ id: 14, calfNumber: '仮-1111', calvingId: 'shared' }]);
    const plan = planPcMasterCalfRepair(pc, phone);
    expect(plan.candidates[0].status).toBe('対応未確定・修正禁止');
    expect(plan.phoneUnmatchedLocalIds).toEqual([14]);
  });

  it('accepts only a unique UID with matching fields and no sale disputes as review candidate', () => {
    const pc = make([{ id: 3, calfNumber: '6967', animalUid: uid, milkEndDate: '' }]);
    const phone = make([{ id: 81, calfNumber: '6967', animalUid: uid, milkEndDate: '' }]);
    const plan = planPcMasterCalfRepair(pc, phone);
    expect(plan.candidates[0].status).toBe('個体UIDで対応候補');
    expect(plan.automaticChangesPermitted).toBe(false);
  });

  it('holds even matching UID when a sold calf has ambiguous sale links', () => {
    const calves = [
      { id: 2, calfNumber: '5755', animalUid: uid, calvingId: 'birth-shared' },
      { id: 14, calfNumber: '仮-1111', calvingId: 'birth-shared' },
    ];
    const sale = [{ id: 'sale-5755', targetType: '子牛', status: '販売済み',
      calvingId: 'birth-shared', targetNumber: '5755', calfId: '2' }];
    const plan = planPcMasterCalfRepair(make(calves, [], sale), make(calves, [], sale));
    expect(plan.candidates[0].status).toBe('対応未確定・修正禁止');
    expect(plan.candidates[0].reasons).toContain('販売記録との関連付けに要確認事項あり');
  });

  it('rejects backups from different farms', () => {
    expect(() => planPcMasterCalfRepair(make([], [], [], 'one'), make([], [], [], 'two')))
      .toThrow('農場ID');
  });
});
