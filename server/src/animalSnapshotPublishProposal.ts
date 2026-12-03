/**
 * Issue #947: PURE MODEL of a proposed immutable snapshot publish protocol.
 * NO disk writes, no network, no real farm data, no background migration.
 *
 * A real deployment would require durable per-generation immutable cattle
 * and calf blobs, fsync, directory durability, atomic manifest replacement,
 * and a reader that resolves only the published manifest. None exist here.
 */
export type PublishManifest = {
  farmId: string;
  generation: number;
  commitId: string;
  calfDigest: string;
  cattleDigest: string;
};
export type StagedLedger = {
  kind: 'calves' | 'cattle';
  farmId: string;
  generation: number;
  commitId: string;
  digest: string;
};
export type PublishProposal = {
  committed: PublishManifest;
  staged: readonly StagedLedger[];
};
export type PublishDecision =
  | { status: 'ready'; next: PublishManifest; publishAllowedInModel: true }
  | { status: 'rejected'; reason: string; publishAllowedInModel: false };

const safe = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const validManifest = (m: PublishManifest) =>
  safe(m.farmId) && safe(m.commitId) && safe(m.calfDigest) &&
  safe(m.cattleDigest) && Number.isSafeInteger(m.generation) && m.generation >= 0;

/**
 * Require an unchanged published generation and two complete staged ledgers.
 * Return a *candidate manifest* only: caller cannot persist or publish it.
 */
export function proposeNextAnimalSnapshot(
  published: PublishManifest,
  expected: PublishManifest,
  staged: readonly StagedLedger[],
): PublishDecision {
  if (!validManifest(published) || !validManifest(expected))
    return { status: 'rejected', reason: 'invalid-manifest', publishAllowedInModel: false };
  if (JSON.stringify(published) !== JSON.stringify(expected))
    return { status: 'rejected', reason: 'stale-generation', publishAllowedInModel: false };
  if (staged.length !== 2 || staged[0].kind === staged[1].kind)
    return { status: 'rejected', reason: 'incomplete-pair', publishAllowedInModel: false };
  const calf = staged.find(r => r.kind === 'calves');
  const cattle = staged.find(r => r.kind === 'cattle');
  if (!calf || !cattle) return { status: 'rejected', reason: 'incomplete-pair', publishAllowedInModel: false };
  if ([calf, cattle].some(x => !safe(x.farmId) || !safe(x.commitId) || !safe(x.digest) ||
    !Number.isSafeInteger(x.generation)))
    return { status: 'rejected', reason: 'invalid-stage', publishAllowedInModel: false };
  if ([calf, cattle].some(x => x.farmId !== published.farmId))
    return { status: 'rejected', reason: 'farm-mismatch', publishAllowedInModel: false };
  if (published.generation === Number.MAX_SAFE_INTEGER ||
      [calf, cattle].some(x => x.generation !== published.generation + 1))
    return { status: 'rejected', reason: 'generation-mismatch', publishAllowedInModel: false };
  if (calf.commitId !== cattle.commitId || calf.commitId === published.commitId)
    return { status: 'rejected', reason: 'commit-mismatch', publishAllowedInModel: false };
  return {
    status: 'ready',
    next: {
      farmId: published.farmId, generation: published.generation + 1,
      commitId: calf.commitId, calfDigest: calf.digest, cattleDigest: cattle.digest,
    },
    publishAllowedInModel: true,
  };
}
