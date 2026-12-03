import { describe, expect, it } from 'vitest';
import { buildLocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';
import { createCalfRecordReviewPlan } from './calfRecordReviewPlan';

describe('read-only calf duplicate review queue', () => {
  it('reports a duplicated 6892 on phone but never removes either calf', () => {
    const pc = buildLocalAnimalLinkSnapshot([{ id: 1, calfNumber: '6892' }], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 4, calfNumber: '6892' }, { id: 12, calfNumber: '6892' },
    ], []);
    const before = JSON.stringify({ pc, phone });
    const plan = createCalfRecordReviewPlan(pc, phone);
    expect(plan).toMatchObject({ pcRawCount: 1, phoneRawCount: 2,
      action: '確認のみ・自動修復禁止' });
    expect(plan.findings).toContainEqual({
      source: 'スマホ', reason: '耳標番号が重複', label: '6892', localIds: [4, 12],
    });
    expect(JSON.stringify({ pc, phone })).toBe(before);
  });

  it('reports duplicate temporary calves referring to one birth without assigning ownership', () => {
    const id = 'calving_1794356714728_bx44a9';
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 12, calfNumber: `TEMP-${id}`, calvingId: id },
      { id: 13, calfNumber: `TEMP-${id}`, calvingId: id },
    ], [{ id, calfId: '12', registeredToCalfLedger: true } as never]);
    const phone = buildLocalAnimalLinkSnapshot([], []);
    const plan = createCalfRecordReviewPlan(pc, phone);
    expect(plan.findings).toContainEqual({
      source: 'PC', reason: '分娩参照が重複', label: id, localIds: [12, 13],
    });
    expect(plan.findings).toContainEqual({
      source: 'PC', reason: '耳標番号が重複', label: `TEMP-${id}`, localIds: [12, 13],
    });
    expect(plan.findings).toContainEqual({
      source: 'PC', reason: '分娩と子牛の相互参照が異なる', label: id, localIds: [13],
    });
  });

  it('holds missing calving links and never creates a calf from a stale registration flag', () => {
    const pc = buildLocalAnimalLinkSnapshot([{ id: 14, calfNumber: '仮-1111', calvingId: 'unknown' }],
      [{ id: 'birth-only', calfId: '99', registeredToCalfLedger: true } as never]);
    const result = createCalfRecordReviewPlan(pc, buildLocalAnimalLinkSnapshot([], []));
    expect(result.findings.some(item => item.reason === '分娩参照先がない')).toBe(true);
    expect(result.findings.some(item => item.reason === '分娩と子牛の相互参照が異なる')).toBe(true);
    expect(result.pcRawCount).toBe(1);
  });
});
