/**
 * Issue #947: pure audit of sale / settlement-expense references.
 * Source fields verified in salesApi.ts and expensesApi.ts.
 * Local IDs and cloud sync IDs are distinct: match each only explicitly,
 * and treat missing matches as review candidates, never proof of loss.
 *
 * No fetching, persistence, mutation, totals calculation or auto-linking.
 */
type Row = Readonly<Record<string, unknown>> & { id: string | number };
export type SaleSettlementAuditInput = {
  sales: readonly Row[];
  expenses: readonly Row[];
};
export type SaleSettlementFinding = {
  kind: 'missing-settlement-sale' | 'missing-included-expense' |
    'duplicate-expense-identity' | 'ambiguous-settlement-sale';
  source: string;
  field: string;
};
export type SaleSettlementAudit = {
  rawCounts: { sales: number; expenses: number };
  findings: SaleSettlementFinding[];
  humanReviewRequired: true;
  amountsRecalculated: false;
  deletionAuthorized: false;
};
const key = (x: unknown): string => typeof x === 'string' || typeof x === 'number'
  ? String(x).trim() : '';
const ids = (row: Row, syncField = 'syncRecordId') =>
  [...new Set([key(row.id), key(row[syncField])].filter(Boolean))];
const indexRows = (rows: readonly Row[]) => {
  const index = new Map<string, Set<number>>();
  rows.forEach((row, n) => {
    for (const id of ids(row)) {
      const at = index.get(id) ?? new Set<number>();
      at.add(n);
      index.set(id, at);
    }
  });
  return index;
};
export function auditSaleSettlementReferences(
  input: SaleSettlementAuditInput,
): SaleSettlementAudit {
  const saleIndex = indexRows(input.sales);
  const expenseIndex = indexRows(input.expenses);
  const findings: SaleSettlementFinding[] = [];
  for (const expense of input.expenses) {
    if (key(expense.deletedAt)) continue;
    const id = key(expense.id);
    const saleId = key(expense.settlementSaleId);
    if (!saleId) continue;
    const matches = saleIndex.get(saleId)?.size ?? 0;
    if (matches !== 1) findings.push({
      kind: matches === 0 ? 'missing-settlement-sale' : 'ambiguous-settlement-sale',
      source: `expenses/${id}`, field: 'settlementSaleId',
    });
  }
  for (const sale of input.sales) {
    if (key(sale.deletedAt)) continue;
    const id = key(sale.id);
    const breakdown = sale.productionCostBreakdownSnapshot;
    if (!breakdown || typeof breakdown !== 'object' || Array.isArray(breakdown)) continue;
    const included = (breakdown as Record<string, unknown>).includedExpenseIds;
    if (!Array.isArray(included)) continue;
    const seen = new Set<string>();
    for (const raw of included) {
      const expenseId = key(raw);
      if (!expenseId) continue;
      if (seen.has(expenseId) || (expenseIndex.get(expenseId)?.size ?? 0) > 1) {
        findings.push({ kind: 'duplicate-expense-identity',
          source: `sales/${id}`, field: 'includedExpenseIds' });
      } else if (!expenseIndex.has(expenseId)) {
        findings.push({ kind: 'missing-included-expense',
          source: `sales/${id}`, field: 'includedExpenseIds' });
      }
      seen.add(expenseId);
    }
  }
  findings.sort((a, b) => a.source.localeCompare(b.source) ||
    a.field.localeCompare(b.field) || a.kind.localeCompare(b.kind));
  return {
    rawCounts: { sales: input.sales.length, expenses: input.expenses.length },
    findings, humanReviewRequired: true, amountsRecalculated: false, deletionAuthorized: false,
  };
}
