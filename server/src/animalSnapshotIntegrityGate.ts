/**
 * Issue #947: integrity gate for a FUTURE immutable, versioned snapshot.
 * Pure in-memory model: no file reads/writes, no manifest publication.
 *
 * The manifest itself MUST be obtained from an authenticated and atomically
 * published source; a matching hash alone does not prove freshness or
 * protect against a maliciously replaced manifest.
 */
import { createHash } from 'node:crypto';
import type { PublishManifest } from './animalSnapshotPublishProposal';

export type SnapshotContent = {
  farmId: string;
  generation: number;
  commitId: string;
  calves: Uint8Array;
  cattle: Uint8Array;
};
export type SnapshotIntegrityResult =
  | { status: 'verified-candidate'; verified: true; atomicSnapshotProven: false; migrationAllowed: false }
  | { status: 'rejected'; reason: 'metadata-mismatch' | 'digest-mismatch' | 'invalid-manifest'; verified: false; atomicSnapshotProven: false; migrationAllowed: false };

const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validFarm = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function verifySnapshotContent(
  manifest: PublishManifest,
  snapshot: SnapshotContent,
): SnapshotIntegrityResult {
  const reject = (reason: Extract<SnapshotIntegrityResult, { status: 'rejected' }>['reason']): SnapshotIntegrityResult =>
    ({ status: 'rejected', reason, verified: false, atomicSnapshotProven: false, migrationAllowed: false });
  if (!validFarm(manifest?.farmId) || !validFarm(manifest?.commitId) ||
      !Number.isSafeInteger(manifest?.generation) || manifest.generation < 0 ||
      !isDigest(manifest.calfDigest) || !isDigest(manifest.cattleDigest))
    return reject('invalid-manifest');
  if (!snapshot || snapshot.farmId !== manifest.farmId ||
      snapshot.generation !== manifest.generation || snapshot.commitId !== manifest.commitId)
    return reject('metadata-mismatch');
  if (!(snapshot.calves instanceof Uint8Array) || !(snapshot.cattle instanceof Uint8Array))
    return reject('digest-mismatch');
  if (sha256(snapshot.calves) !== manifest.calfDigest ||
      sha256(snapshot.cattle) !== manifest.cattleDigest)
    return reject('digest-mismatch');
  return { status: 'verified-candidate', verified: true,
    atomicSnapshotProven: false, migrationAllowed: false };
}
