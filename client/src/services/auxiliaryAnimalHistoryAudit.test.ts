import { describe, expect, it } from 'vitest';
import { auditAuxiliaryAnimalHistory } from './auxiliaryAnimalHistoryAudit';

const blank = { calves: [], cattle: [], treatments: [], vaccines: [], expenses: [] };
describe('Issue #947 auxiliary history inspection', () => {
  it('does not assume a display number is an immutable animal UID', () => {
    const out = auditAuxiliaryAnimalHistory({ ...blank,
      calves: [{ id: 14, calfNumber: '6967' }],
      treatments: [{ id: 't-1', targetNumber: '6967' }],
      vaccines: [{ id: 'v-1', targetType: '子牛', targetNumber: '6967' }],
    });
    expect(out.findings).toEqual([]);
    expect(out.humanReviewRequired).toBe(true);
    expect(out.deletionAuthorized).toBe(false);
  });
  it('detects ambiguous labels without auto-joining calf and cattle histories', () => {
    const out = auditAuxiliaryAnimalHistory({ ...blank,
      calves: [{ id: 1, calfNumber: '1111' }], cattle: [{ id: 2, earTag: '1111' }],
      treatments: [{ id: 5, targetNumber: '1111' }],
    });
    expect(out.findings).toContainEqual({ kind: 'ambiguous-label', from: 'treatments/5', field: 'targetNumber' });
  });
  it('does not leak treatment or expense amounts to findings or alter source', () => {
    const input = { ...blank, calves: [{ id: 1, calfNumber: '1001' }],
      expenses: [{ id: 'e-1', sourceType: 'treatment', sourceId: 'absent',
        animalType: 'calf', animalId: '99', amount: '123456' }],
    };
    const before = JSON.stringify(input);
    const out = auditAuxiliaryAnimalHistory(input);
    expect(out.findings.map(x => x.kind)).toContain('missing-expense-source');
    expect(out.findings.map(x => x.kind)).toContain('unknown-expense-animal');
    expect(JSON.stringify(out)).not.toContain('123456');
    expect(JSON.stringify(input)).toBe(before);
  });
  it('ignores tombstone rows as active source records while preserving raw count', () => {
    const out = auditAuxiliaryAnimalHistory({ ...blank,
      vaccines: [{ id: 'v-1', targetNumber: '0002', deletedAt: '2026-12-01T00:00:00Z' }],
    });
    expect(out.counts.vaccines).toBe(1);
    expect(out.findings).toEqual([]);
  });
});
