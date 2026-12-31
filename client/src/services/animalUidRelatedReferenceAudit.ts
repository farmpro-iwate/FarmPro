import { resolveHistoryCalvingCow, resolveHistorySaleCalf } from './legacyHistoryAnimal';
import { resolveCalvingChild } from './calvingAnimalLink';

type Row = Readonly<Record<string, any>>;
type Relation = 'sale-calf' | 'calving-cow' | 'calving-calf';
type State = 'verified' | 'local-reference-missing' | 'local-reference-conflict' | 'unresolved';
export type RelatedReferenceFinding = {
  relation: Relation;
  rowIndex: number;
  state: State;
};
const text = (value: unknown) => String(value ?? '').trim();

/**
 * Read-only preflight for the related-record review in #947.
 * Reuse the existing identity resolvers; never treat a sender's numeric ID as
 * evidence, and do not repair a historical link even if a candidate is unique.
 * A blank local key is allowed on portable records; absence of independent
 * identity evidence is not. This report neither approves nor performs migration.
 */
export function auditAnimalUidRelatedReferences(input: {
  cattle: readonly Row[];
  calves: readonly Row[];
  sales: readonly Row[];
  calvings: readonly Row[];
}) {
  const findings: RelatedReferenceFinding[] = [];
  const inspect = (relation: Relation, rowIndex: number, raw: unknown, target: Row | undefined, ledger: readonly Row[]) => {
    const ref = text(raw);
    const state: State = !target || !text(target.id) || ledger.filter(row => text(row.id) === text(target.id)).length !== 1 ? 'unresolved' : !ref ? 'verified' :
      text(target.id) === ref ? 'verified' :
      ledger.some(row => text(row.id) === ref) ? 'local-reference-conflict' : 'local-reference-missing';
    findings.push({ relation, rowIndex, state });
  };
  input.sales.forEach((row, index) => {
    // Unlinked standalone sales are legitimate; do not manufacture a calf link.
    if (row.deletedAt || row.targetType !== '子牛' ||
      (!text(row.calfId) && row.targetAnimalUid === undefined && row.targetAnimalSyncId === undefined && !text(row.calvingId))) return;
    inspect('sale-calf', index, row.calfId, resolveHistorySaleCalf(row, input.calves), input.calves);
  });
  input.calvings.forEach((row, index) => {
    if (row.deletedAt) return;
    inspect('calving-cow', index, row.cattleId, resolveHistoryCalvingCow(row, input.cattle), input.cattle);
    if (row.registeredToCalfLedger === true || text(row.calfId) ||
      row.calfAnimalUid !== undefined || row.calfSyncRecordId !== undefined) {
      inspect('calving-calf', index, row.calfId,
        row.registeredToCalfLedger === true ? resolveCalvingChild(row, input.calves) : undefined, input.calves);
    }
  });
  return { scope: 'single-snapshot-related-reference-review-only' as const,
    findings, requiresReview: findings.some(row => row.state !== 'verified'), canWrite: false as const };
}
