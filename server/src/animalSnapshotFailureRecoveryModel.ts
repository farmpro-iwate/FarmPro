/**
 * Issue #947: pure failure/recovery model for a FUTURE manifest-based
 * atomic publication protocol. No actual filesystem writes, restore,
 * retries, network, or farm-data mutation.
 *
 * Immutable staged blobs are not visible until an atomic manifest switch.
 * A real implementation requires filesystem durability, compare-and-swap
 * across processes, integrity checks, retention, and reader migration.
 */
import { proposeNextAnimalSnapshot, type PublishManifest, type StagedLedger } from './animalSnapshotPublishProposal';

export type SimulatedFailurePoint =
  | 'before-staging'
  | 'after-calves-staged'
  | 'after-both-staged'
  | 'before-manifest-switch'
  | 'after-manifest-switch'
  | 'none';

export type SimulatedPublication = {
  active: PublishManifest;
  pending: PublishManifest | null;
  status: 'old-generation-retained' | 'new-generation-visible' | 'rejected';
  rejectedReason?: string;
  orphanStagingPossible: boolean;
  /** This model never grants live publication or migration authority. */
  productionPublishAllowed: false;
};

/** Simulates the manifest as the ONLY source of truth for visible records. */
export function simulateAnimalSnapshotFailure(
  published: PublishManifest,
  expected: PublishManifest,
  staged: readonly StagedLedger[],
  failure: SimulatedFailurePoint,
): SimulatedPublication {
  const proposal = proposeNextAnimalSnapshot(published, expected, staged);
  if (proposal.status === 'rejected') {
    return {
      active: { ...published },
      pending: null,
      status: 'rejected',
      rejectedReason: proposal.reason,
      orphanStagingPossible: failure !== 'before-staging',
      productionPublishAllowed: false,
    };
  }
  const switched = failure === 'after-manifest-switch' || failure === 'none';
  return {
    active: { ...(switched ? proposal.next : published) },
    pending: switched ? null : { ...proposal.next },
    status: switched ? 'new-generation-visible' : 'old-generation-retained',
    orphanStagingPossible: !switched && failure !== 'before-staging',
    productionPublishAllowed: false,
  };
}

/**
 * A retry must re-read the published manifest. It cannot blindly replace
 * another writer's committed generation or roll back a successful commit.
 */
export function inspectRecoveryCandidate(
  original: PublishManifest,
  currentlyPublished: PublishManifest,
  staged: readonly StagedLedger[],
): { action: 'retry-candidate' | 'already-committed' | 'manual-review'; reason: string } {
  const same = (a: PublishManifest, b: PublishManifest) =>
    a.farmId === b.farmId && a.generation === b.generation &&
    a.commitId === b.commitId && a.calfDigest === b.calfDigest &&
    a.cattleDigest === b.cattleDigest;
  if (same(original, currentlyPublished)) {
    const decision = proposeNextAnimalSnapshot(currentlyPublished, original, staged);
    return decision.status === 'ready'
      ? { action: 'retry-candidate', reason: 'published-manifest-unchanged' }
      : { action: 'manual-review', reason: decision.reason };
  }
  const proposed = proposeNextAnimalSnapshot(original, original, staged);
  if (proposed.status === 'ready' && same(currentlyPublished, proposed.next))
    return { action: 'already-committed', reason: 'target-manifest-visible' };
  return { action: 'manual-review', reason: 'published-manifest-changed' };
}
