/**
 * Issue #947 — conservative, in-memory audit of treatment/vaccine/expense
 * links. targetNumber is a display label, never a stable animal UID.
 * Findings are review candidates; no auto-link, repair, financial totals,
 * file access, sync or deletion.
 */
type Row = Readonly<Record<string, unknown>> & { id: string | number };
export type AuxiliaryHistoryInput = {
  calves: readonly Row[];
  cattle: readonly Row[];
  treatments: readonly Row[];
  vaccines: readonly Row[];
  expenses: readonly Row[];
};
export type AuxiliaryFinding = {
  kind: 'unresolved-label' | 'ambiguous-label' | 'missing-expense-source' | 'unknown-expense-animal';
  from: string;
  field: string;
};
export type AuxiliaryAuditResult = {
  counts: { treatments: number; vaccines: number; expenses: number };
  findings: AuxiliaryFinding[];
  humanReviewRequired: true;
  deletionAuthorized: false;
};
const value = (x: unknown) => typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '';
const idSet = (rows: readonly Row[]) => new Set(rows.map(x => value(x.id)));
const labels = (rows: readonly Row[], field: 'calfNumber' | 'earTag') =>
  rows.map(x => value(x[field])).filter(Boolean);
const countMatches = (label: string, options: readonly string[]) =>
  options.filter(option => option === label).length;

/**
 * No cross-device ID joins. Expense animalId is reported as ambiguous
 * when not found in its explicitly designated local store. Do not use
 * animalEarTag or sourceType to silently change expense ownership.
 */
export function auditAuxiliaryAnimalHistory(input: AuxiliaryHistoryInput): AuxiliaryAuditResult {
  const findings: AuxiliaryFinding[] = [];
  const calfLabels = labels(input.calves, 'calfNumber');
  const cattleLabels = labels(input.cattle, 'earTag');
  const calfIds = idSet(input.calves);
  const cattleIds = idSet(input.cattle);
  const treatmentIds = idSet(input.treatments);
  const vaccineIds = idSet(input.vaccines);
  for (const [store, records] of [
    ['treatments', input.treatments], ['vaccines', input.vaccines],
  ] as const) {
    for (const record of records) {
      if (value(record.deletedAt)) continue;
      const number = value(record.targetNumber);
      if (!number) continue;
      const targetType = value(record.targetType);
      const options = targetType === '子牛' ? calfLabels :
        targetType === '成牛' ? cattleLabels : [...calfLabels, ...cattleLabels];
      const matches = countMatches(number, options);
      if (matches !== 1) findings.push({
        kind: matches === 0 ? 'unresolved-label' : 'ambiguous-label',
        from: `${store}/${value(record.id)}`, field: 'targetNumber',
      });
    }
  }
  for (const expense of input.expenses) {
    if (value(expense.deletedAt)) continue;
    const origin = value(expense.sourceType);
    const originId = value(expense.sourceId);
    if (originId && (origin === 'treatment' || origin === 'vaccine')) {
      const ids = origin === 'treatment' ? treatmentIds : vaccineIds;
      if (!ids.has(originId)) findings.push({
        kind: 'missing-expense-source',
        from: `expenses/${value(expense.id)}`, field: 'sourceId',
      });
    }
    const animalId = value(expense.animalId);
    const type = value(expense.animalType);
    if (animalId && (type === 'calf' || type === 'cattle') &&
        !(type === 'calf' ? calfIds : cattleIds).has(animalId)) {
      findings.push({
        kind: 'unknown-expense-animal',
        from: `expenses/${value(expense.id)}`, field: 'animalId',
      });
    }
  }
  findings.sort((a,b)=>a.from.localeCompare(b.from)||a.field.localeCompare(b.field));
  return {
    counts: { treatments: input.treatments.length, vaccines: input.vaccines.length,
      expenses: input.expenses.length },
    findings, humanReviewRequired: true, deletionAuthorized: false,
  };
}
