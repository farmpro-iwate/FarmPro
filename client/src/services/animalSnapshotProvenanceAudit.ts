/**
 * Issue #947: provenance gate for identity-only snapshots.
 * This function is pure; it neither reads nor modifies farm data.
 * Device clocks are not authoritative. Even a passing check never authorizes
 * a write, migration, headcount certification, or automatic merge.
 */
import type { SnapshotPreparation } from './animalSnapshotPreparation';
import type { AnimalSnapshotSource } from './animalCrossSnapshotAudit';
import { compareThreePreparedAnimalSnapshots, type ThreeWayIdentityAudit } from './threeWayAnimalIdentityAudit';

export type SnapshotWithProvenance = {
  preparation: SnapshotPreparation;
  /** ISO UTC instant recorded by the collector. Not a trusted server clock. */
  capturedAt: string;
  /** Operator-assigned capture session identifier; no secrets in this field. */
  collectionId: string;
};
export type ProvenanceAudit = {
  comparison: ThreeWayIdentityAudit;
  captures: Record<AnimalSnapshotSource, { capturedAt: string; collectionId: string }>;
  spreadMilliseconds: number;
  timingReviewRequired: boolean;
  /** Never infer snapshots were atomic from close wall-clock timestamps. */
  simultaneousSnapshot: false;
  migrationAllowed: false;
};
const SOURCES: AnimalSnapshotSource[] = ['pc', 'phone', 'cloud'];
const MAX_REVIEW_GAP_MS = 5 * 60 * 1000;
const parseStrictUtc = (value: string): number => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    throw new Error('取得時刻はUTCのISO形式で記録してください。');
  const n = Date.parse(value);
  if (!Number.isFinite(n) || new Date(n).toISOString() !== value)
    throw new Error('取得時刻が不正です。');
  return n;
};

export function compareThreeSnapshotsWithProvenance(
  inputs: readonly SnapshotWithProvenance[],
): ProvenanceAudit {
  if (inputs.length !== 3) throw new Error('取得元3件の記録が必要です。');
  const captures = {} as ProvenanceAudit['captures'];
  const instants: number[] = [];
  const preparations: SnapshotPreparation[] = [];
  const collectionIds = new Set<string>();
  for (const input of inputs) {
    const source = input?.preparation?.snapshot?.source;
    if (!SOURCES.includes(source) || captures[source])
      throw new Error('取得元が重複または不正です。');
    if (typeof input.collectionId !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(input.collectionId))
      throw new Error('取得記録の識別子が不正です。');
    if (collectionIds.has(input.collectionId))
      throw new Error('取得記録の識別子が重複しています。');
    collectionIds.add(input.collectionId);
    const time = parseStrictUtc(input.capturedAt);
    instants.push(time);
    captures[source] = { capturedAt: input.capturedAt, collectionId: input.collectionId };
    preparations.push(input.preparation);
  }
  const comparison = compareThreePreparedAnimalSnapshots(preparations);
  const spreadMilliseconds = Math.max(...instants) - Math.min(...instants);
  return {
    comparison,
    captures,
    spreadMilliseconds,
    timingReviewRequired: spreadMilliseconds > MAX_REVIEW_GAP_MS,
    simultaneousSnapshot: false,
    migrationAllowed: false,
  };
}
