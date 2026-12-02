import { describe, expect, it } from 'vitest';
import { auditSaleSettlementReferences } from './saleSettlementReferenceAudit';

describe('Issue #947 sale settlement reference inspection', () => {
  it('keeps the link between a sale and its settlement expenses without altering values', () => {
    const input = {
      sales: [{ id: 'sale-local', syncRecordId: 'sale:cloud', status: '販売済み',
        productionCostBreakdownSnapshot: { includedExpenseIds: ['expense:cloud'], includedExpenseAmounts: { 'expense:cloud': 6000 } } }],
      expenses: [{ id: 'expense-local', syncRecordId: 'expense:cloud', settlementSaleId: 'sale:cloud', amount: '6000' }],
    };
    const original = JSON.stringify(input);
    const result = auditSaleSettlementReferences(input);
    expect(result.findings).toEqual([]);
    expect(result.amountsRecalculated).toBe(false);
    expect(result.deletionAuthorized).toBe(false);
    expect(JSON.stringify(input)).toBe(original);
    expect(JSON.stringify(result)).not.toContain('6000');
  });

  it('reports missing sale and expense references without auto-assignment', () => {
    const result = auditSaleSettlementReferences({
      sales: [{ id: 'sale-local', productionCostBreakdownSnapshot: { includedExpenseIds: ['missing-expense'] } }],
      expenses: [{ id: 'expense-local', settlementSaleId: 'missing-sale', amount: '9999' }],
    });
    expect(result.findings.map(item => item.kind)).toEqual(expect.arrayContaining([
      'missing-settlement-sale', 'missing-included-expense',
    ]));
    expect(result.humanReviewRequired).toBe(true);
  });

  it('does not silently choose between two records claiming the same sync identity', () => {
    const result = auditSaleSettlementReferences({
      sales: [{ id: 's1', syncRecordId: 'same-sale' }, { id: 's2', syncRecordId: 'same-sale' }],
      expenses: [{ id: 'e1', settlementSaleId: 'same-sale' }],
    });
    expect(result.findings).toContainEqual({
      kind: 'ambiguous-settlement-sale', source: 'expenses/e1', field: 'settlementSaleId',
    });
  });

  it('flags duplicate included expense IDs and preserves raw rows', () => {
    const result = auditSaleSettlementReferences({
      sales: [{ id: 's1', productionCostBreakdownSnapshot: { includedExpenseIds: ['e1', 'e1'] } }],
      expenses: [{ id: 'e1' }],
    });
    expect(result.findings.some(item => item.kind === 'duplicate-expense-identity')).toBe(true);
    expect(result.rawCounts).toEqual({ sales: 1, expenses: 1 });
  });
});
