/**
 * Issue #947 — proposal-only shared generation validation.
 *
 * This is a pure validator for a FUTURE atomic snapshot protocol.
 * Do not infer that current JSON ledgers possess these guarantees.
 * It does not allocate generations, write files, authorize migration,
 * or assert a production snapshot is consistent.
 */
export type AuditGenerationEvidence = {
  farmId: string;
  generation: number;
  commitId: string;
  state: 'committed' | 'preparing';
};
export type AuditLedgerEvidence = {
  farmId: string;
  generation: number;
  commitId: string;
  kind: 'calves' | 'cattle';
};
export type AuditGenerationResult = {
  observation: 'consistent-candidate' | 'inconsistent';
  reasons: string[];
  migrationAllowed: false;
  atomicSnapshotProven: false;
};

const validId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const validGeneration = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;

/**
 * Requires the same farm + committed manifest + generation + commitId in
 * both ledgers, observed before and after reads. This is only a *candidate*
 * consistency gate; an actual proof requires an atomic publish mechanism.
 */
export function inspectSharedGeneration(
  before: AuditGenerationEvidence,
  calves: AuditLedgerEvidence,
  cattle: AuditLedgerEvidence,
  after: AuditGenerationEvidence,
): AuditGenerationResult {
  const reasons: string[] = [];
  const all = [before, calves, cattle, after];
  if (all.some(x => !validId(x.farmId)) || new Set(all.map(x => x.farmId)).size !== 1)
    reasons.push('farm-mismatch');
  if (all.some(x => !validId(x.commitId)) || new Set(all.map(x => x.commitId)).size !== 1)
    reasons.push('commit-mismatch');
  if (all.some(x => !validGeneration(x.generation)) ||
      new Set(all.map(x => x.generation)).size !== 1)
    reasons.push('generation-mismatch');
  if (before.state !== 'committed' || after.state !== 'committed')
    reasons.push('not-committed');
  if (calves.kind !== 'calves' || cattle.kind !== 'cattle')
    reasons.push('ledger-kind-mismatch');
  return {
    observation: reasons.length ? 'inconsistent' : 'consistent-candidate',
    reasons,
    migrationAllowed: false,
    atomicSnapshotProven: false,
  };
}
