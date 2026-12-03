import { describe, expect, it } from 'vitest';
import { auditSoldCalfHistoryMatches } from './soldCalfHistoryAudit';

describe('Issue #947 sold calf list/detail diagnostic', () => {
  it('preserves a consistent sold calf match by calving ID', () => {
    const calf = [{ id: 14, calfNumber: '6967', calvingId: 'birth-1', managementStatus: '販売済み' }];
    const sale = [{ id: 'sale-1', targetType: '子牛', status: '販売済み', calvingId: 'birth-1' }];
    const out = auditSoldCalfHistoryMatches(calf, sale);
    expect(out.findings).toEqual([]);
    expect(out.mutationAllowed).toBe(false);
  });

  it('flags when list accepts matching local calf ID but detail rejects conflicting birthday', () => {
    const calves = [{ id: 14, calfNumber: '6967', birthday: '2026-09-01', managementStatus: '販売済み' }];
    const sales = [{ id: 'sale-1', targetType: '子牛', status: '販売済み',
      calfId: '14', targetNumber: '6967', birthday: '2026-10-01', salePrice: '500000' }];
    const before = JSON.stringify({ calves, sales });
    const out = auditSoldCalfHistoryMatches(calves, sales);
    expect(out.findings.some(x => x.kind === 'list-detail-match-divergence')).toBe(true);
    expect(out.findings.some(x => x.kind === 'sold-status-without-sale')).toBe(true);
    expect(JSON.stringify(out)).not.toContain('500000');
    expect(JSON.stringify({ calves, sales })).toBe(before);
  });

  it('flags multiple sale candidates rather than choosing a single sale', () => {
    const out = auditSoldCalfHistoryMatches(
      [{ id: 1, calfNumber: '0011', managementStatus: '販売済み' }],
      [{ id: 's1', targetType: '子牛', status: '販売済み', targetNumber: '0011' },
       { id: 's2', targetType: '子牛', status: '販売済み', targetNumber: '0011' }],
    );
    expect(out.findings.some(x => x.kind === 'ambiguous-sold-sale')).toBe(true);
  });

  it('flags one sold sale linked to two calves sharing a legacy calving ID', () => {
    const calves = [
      { id: 14, calfNumber: 'TEMP-1111', calvingId: 'shared-birth' },
      { id: 2, calfNumber: '5755', calvingId: 'shared-birth' },
    ];
    const sales = [{ id: 'sale-5755', targetType: '子牛', status: '販売済み',
      calfId: '2', calvingId: 'shared-birth', targetNumber: '5755', salePrice: '600000' }];
    const before = JSON.stringify({ calves, sales });
    const out = auditSoldCalfHistoryMatches(calves, sales);
    expect(out.findings.filter(f => f.kind === 'one-sale-matches-multiple-calves')).toEqual([
      { kind: 'one-sale-matches-multiple-calves', calfId: '14', saleIds: ['sale-5755'] },
      { kind: 'one-sale-matches-multiple-calves', calfId: '2', saleIds: ['sale-5755'] },
    ]);
    expect(out.mutationAllowed).toBe(false);
    expect(JSON.stringify(out)).not.toContain('600000');
    expect(JSON.stringify({ calves, sales })).toBe(before);
  });

  it('keeps raw sold calf record even when no sale is found', () => {
    const out = auditSoldCalfHistoryMatches(
      [{ id: 1, calfNumber: '0011', managementStatus: '販売済み' }], []);
    expect(out.rawCounts).toEqual({ calves: 1, sales: 0 });
    expect(out.findings).toContainEqual({ kind: 'sold-status-without-sale', calfId: '1', saleIds: [] });
  });

  it('does not select cancelled or deleted sale records', () => {
    const out = auditSoldCalfHistoryMatches(
      [{ id: 1, calfNumber: '0011', managementStatus: '販売済み' }],
      [{ id: 's1', targetType: '子牛', status: '取消', targetNumber: '0011' },
       { id: 's2', targetType: '子牛', status: '販売済み', targetNumber: '0011', deletedAt: '2026-10-01' }],
    );
    expect(out.findings.some(x => x.kind === 'sold-status-without-sale')).toBe(true);
  });
});