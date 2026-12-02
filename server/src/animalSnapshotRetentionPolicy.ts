/**
 * Issue #947: PURE retention safety classifier for a proposed immutable
 * animal snapshot store. No delete, unlink, file operation, or network call.
 *
 * This model produces only retain / manual-review decisions; it never
 * authorizes deletion. Real garbage collection must prove referential
 * closure, backup validity, reader leases, and race-free transactions.
 */
export type RetentionGeneration = {
  farmId: string;
  generation: number;
  commitId: string;
  validated: boolean;
  backupProtected: boolean;
  referencedByDevice: boolean;
  externalReferenceUnknown: boolean;
};
export type RetentionContext = {
  farmId: string;
  publishedGeneration: number;
  previousVerifiedGeneration: number | null;
  devicesFullyAudited: boolean;
  referenceGraphFullyAudited: boolean;
  backupsVerified: boolean;
};
export type RetentionDecision = {
  generation: number;
  decision: 'retain' | 'manual-review';
  reasons: string[];
  deletionAuthorized: false;
};

const validGeneration = (x: unknown) => Number.isSafeInteger(x) && Number(x) >= 0;
const validId = (x: unknown) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);

/** Any uncertainty defaults to retaining data, never auto-deletion. */
export function classifyAnimalSnapshotRetention(
  generations: readonly RetentionGeneration[],
  context: RetentionContext,
): RetentionDecision[] {
  if (!validId(context.farmId) || !validGeneration(context.publishedGeneration) ||
      (context.previousVerifiedGeneration !== null && !validGeneration(context.previousVerifiedGeneration))) {
    throw new Error('INVALID_RETENTION_CONTEXT');
  }
  const seen = new Set<number>();
  return generations.map(row => {
    if (!validId(row.farmId) || row.farmId !== context.farmId ||
        !validGeneration(row.generation) || !validId(row.commitId) ||
        seen.has(row.generation)) {
      throw new Error('INVALID_RETENTION_GENERATION');
    }
    seen.add(row.generation);
    const reasons: string[] = [];
    if (row.generation === context.publishedGeneration) reasons.push('published-generation');
    if (row.generation === context.previousVerifiedGeneration) reasons.push('previous-verified-generation');
    if (row.backupProtected) reasons.push('backup-protected');
    if (row.referencedByDevice) reasons.push('device-reference');
    if (row.externalReferenceUnknown) reasons.push('unknown-external-reference');
    if (!row.validated) reasons.push('integrity-not-verified');
    if (!context.devicesFullyAudited) reasons.push('devices-not-fully-audited');
    if (!context.referenceGraphFullyAudited) reasons.push('references-not-fully-audited');
    if (!context.backupsVerified) reasons.push('backups-not-verified');
    return {
      generation: row.generation,
      decision: reasons.length ? 'retain' : 'manual-review',
      reasons,
      deletionAuthorized: false,
    };
  });
}
