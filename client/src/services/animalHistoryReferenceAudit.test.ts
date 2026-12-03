import { describe, expect, it } from 'vitest';
import { auditAnimalHistoryReferences } from './animalHistoryReferenceAudit';

describe('Issue #947 reference-only audit', () => {
  it('keeps a legitimate calf-to-cattle promotion and matching sale links', () => {
    const result = auditAnimalHistoryReferences({
      calves: [{ id: 14, promotedCattleId: 8, calvingId: 'birth-a' }],
      cattle: [{ id: 8, sourceCalfId: 14 }],
      calvings: [{ id: 'birth-a', calfId: '14', cattleId: '8' }],
      sales: [{ id: 'sale-1', calfId: '14', calvingId: 'birth-a' }],
    });
    expect(result.findings).toEqual([]);
    expect(result.deletionAuthorized).toBe(false);
  });

  it('reports missing sale calf and calving targets without modifying any record', () => {
    const input = {
      calves: [{ id: 14, calfNumber: '6967' }],
      cattle: [], calvings: [],
      sales: [{ id: 'sale-1', calfId: '99', calvingId: 'birth-missing', targetNumber: '6967', salePrice: '900000' }],
    };
    const before = JSON.stringify(input);
    const result = auditAnimalHistoryReferences(input);
    expect(result.findings.filter(x => x.kind === 'missing-reference')).toHaveLength(2);
    expect(JSON.stringify(input)).toBe(before);
    expect(result.humanReviewRequired).toBe(true);
    expect(JSON.stringify(result)).not.toContain('900000');
  });

  it('flags contradictory promotion source references', () => {
    const result = auditAnimalHistoryReferences({
      calves: [{ id: 14, promotedCattleId: 8 }, { id: 20 }],
      cattle: [{ id: 8, sourceCalfId: 20 }], calvings: [], sales: [],
    });
    expect(result.findings.some(x => x.kind === 'promotion-conflict')).toBe(true);
  });

  it('keeps raw duplicate records visible for review', () => {
    const result = auditAnimalHistoryReferences({
      calves: [{ id: 1, calfNumber: '1001' }, { id: 1, calfNumber: '1002' }],
      cattle: [], calvings: [], sales: [],
    });
    expect(result.rawCounts.calves).toBe(2);
    expect(result.findings.some(x => x.kind === 'duplicate-local-key')).toBe(true);
  });

  it('does not mistake a legacy ear-tag mother reference for a local cattle ID', () => {
    const result = auditAnimalHistoryReferences({
      calves: [{ id: 1, motherCowId: '6967', recipientCowId: '1111', geneticMotherCowId: '2222' }],
      cattle: [{ id: 14, earTag: '6967' }], calvings: [], sales: [],
    });
    expect(result.findings).toEqual([]);
  });
});
