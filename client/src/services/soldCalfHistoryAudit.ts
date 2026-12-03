/**
 * Issue #947: readonly review of divergent sale matching rules found in
 * CalfList.tsx and CalfDetail.tsx. This is a diagnostic model, not a rewrite
 * of either UI or proof that a sale belongs to a particular animal.
 * Call with rows from ONE farm/device only. All matches are provisional.
 */
type CalfRow = { id: string | number; calfNumber?: string; calvingId?: string;
  name?: string; birthday?: string; managementStatus?: string };
type SaleRow = { id: string | number; targetType?: string; status?: string;
  deletedAt?: string; calfId?: string; calvingId?: string;
  targetNumber?: string; targetName?: string; birthday?: string };
export type SoldHistoryFinding = {
  kind: 'list-detail-match-divergence' | 'ambiguous-sold-sale' |
    'sold-status-without-sale' | 'one-sale-matches-multiple-calves';
  calfId: string;
  saleIds: string[];
};
const label = (value: unknown): string => String(value ?? '').trim();
const sold = (sale: SaleRow) =>
  !sale.deletedAt && sale.targetType === '子牛' && sale.status === '販売済み';
function listMatch(calf: CalfRow, sale: SaleRow): boolean {
  if (!sold(sale)) return false;
  const number = label(calf.calfNumber);
  const calvingId = label(calf.calvingId);
  if (calvingId && sale.calvingId && label(sale.calvingId) === calvingId) return true;
  if (sale.calfId && label(sale.calfId) === label(calf.id)) {
    const saleNumber = label(sale.targetNumber);
    return !saleNumber || !number || number.startsWith('TEMP-') || saleNumber === number;
  }
  return Boolean(number && !number.startsWith('TEMP-') && label(sale.targetNumber) === number);
}
function detailMatch(calf: CalfRow, sale: SaleRow): boolean {
  if (!sold(sale)) return false;
  const number = label(calf.calfNumber);
  const targetNumber = label(sale.targetNumber);
  const name = label(calf.name);
  const targetName = label(sale.targetName);
  const birthday = label(calf.birthday).slice(0, 10);
  const saleBirthday = label(sale.birthday).slice(0, 10);
  const calvingId = label(calf.calvingId);
  if (calvingId && sale.calvingId && label(sale.calvingId) === calvingId) return true;
  if (sale.calfId && label(sale.calfId) === label(calf.id)) {
    const comparableNumber = Boolean(targetNumber && number && !number.startsWith('TEMP-'));
    const comparableBirthday = Boolean(saleBirthday && birthday);
    const comparableName = Boolean(targetName && name && name !== '耳標未装着');
    if (comparableNumber && targetNumber !== number) return false;
    if (comparableBirthday && saleBirthday !== birthday) return false;
    if (comparableName && targetName !== name) return false;
    return comparableNumber || comparableBirthday || comparableName;
  }
  if (number && !number.startsWith('TEMP-') && targetNumber === number) return true;
  return Boolean(name && targetName === name && birthday && saleBirthday && birthday === saleBirthday);
}
export function auditSoldCalfHistoryMatches(
  calves: readonly CalfRow[], sales: readonly SaleRow[],
): { findings: SoldHistoryFinding[]; rawCounts: { calves: number; sales: number };
  humanReviewRequired: true; mutationAllowed: false } {
  const findings: SoldHistoryFinding[] = [];
  for (const calf of calves) {
    const byList = sales.filter(s => listMatch(calf, s));
    const byDetail = sales.filter(s => detailMatch(calf, s));
    const listIds = new Set(byList.map(s => label(s.id)));
    const detailIds = new Set(byDetail.map(s => label(s.id)));
    if ([...listIds].some(id => !detailIds.has(id)) ||
        [...detailIds].some(id => !listIds.has(id))) findings.push({
      kind: 'list-detail-match-divergence', calfId: label(calf.id),
      saleIds: [...new Set([...listIds, ...detailIds])].sort(),
    });
    if (byDetail.length > 1 || byList.length > 1) findings.push({
      kind: 'ambiguous-sold-sale', calfId: label(calf.id),
      saleIds: [...new Set([...listIds, ...detailIds])].sort(),
    });
    if (calf.managementStatus === '販売済み' && byDetail.length === 0) findings.push({
      kind: 'sold-status-without-sale', calfId: label(calf.id), saleIds: [],
    });
  }
  // The inverse relationship matters: one sold sale can be attached to
  // multiple different calves through a duplicated legacy calving ID.
  // Flag candidates for review; never choose a calf or change sale status.
  for (const sale of sales.filter(sold)) {
    const matched = calves.filter(calf => listMatch(calf, sale) || detailMatch(calf, sale));
    if (matched.length > 1) {
      for (const calf of matched) findings.push({
        kind: 'one-sale-matches-multiple-calves',
        calfId: label(calf.id), saleIds: [label(sale.id)],
      });
    }
  }
  findings.sort((a,b)=>a.calfId.localeCompare(b.calfId)||a.kind.localeCompare(b.kind));
  return { findings, rawCounts: { calves: calves.length, sales: sales.length },
    humanReviewRequired: true, mutationAllowed: false };
}
