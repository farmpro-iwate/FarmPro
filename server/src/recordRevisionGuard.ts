import { isDeepStrictEqual } from 'node:util';

export type RecordRevisionConditions = { ifMatch?: string; ifNoneMatch?: string };
type RevisionRecord = { id: string; cloudUpdatedAt?: string; updatedAt?: string; createdAt?: string; deletedAt?: string };

export function storedRecordRevision(row?: RevisionRecord): string {
  return [row?.cloudUpdatedAt, row?.deletedAt, row?.updatedAt, row?.createdAt]
    .find(value => typeof value === 'string' && Number.isFinite(Date.parse(value))) ?? '1970-01-01T00:00:00.000Z';
}
export function nextRecordRevision(row?: RevisionRecord): string {
  return new Date(Math.max(Date.now(), Date.parse(storedRecordRevision(row)) + 1)).toISOString();
}

/** Call under the same per-farm write lock as the ledger mutation. */
export function guardRecordMutation<T extends RevisionRecord>(
  existing: T | undefined, proposed: T, conditions: RecordRevisionConditions,
): T | undefined {
  const { ifMatch, ifNoneMatch } = conditions;
  if ((ifMatch !== undefined && ifNoneMatch !== undefined) ||
      (ifNoneMatch !== undefined && ifNoneMatch !== '*')) throw new Error('INVALID_RECORD_REVISION_CONDITION');
  if (ifMatch !== undefined) {
    let expected: unknown;
    try { expected = JSON.parse(ifMatch); } catch { throw new Error('INVALID_RECORD_REVISION_CONDITION'); }
    if (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)) ||
        JSON.stringify(expected) !== ifMatch) throw new Error('INVALID_RECORD_REVISION_CONDITION');
  }
  // Never revive a tombstone, including requests from an old client. A repeated
  // deletion returns the original tombstone without changing its revision.
  if (existing?.deletedAt) {
    if (proposed.deletedAt) return existing;
    throw new Error('RECORD_ALREADY_DELETED');
  }
  // An exact replay after a lost response can safely acknowledge the stored
  // record. Ignore only the server revision and transport-local pending flag.
  if (existing && !proposed.deletedAt && (ifMatch !== undefined || ifNoneMatch !== undefined)) {
    const content = (record: T) => {
      const obj = { ...record } as Record<string, unknown>;
      delete obj.cloudUpdatedAt;
      delete obj.cloudSyncPending;
      return JSON.parse(JSON.stringify(obj));
    };
    if (isDeepStrictEqual(content(existing), content(proposed))) return existing;
  }
  if ((ifMatch !== undefined && (!existing || JSON.stringify(storedRecordRevision(existing)) !== ifMatch)) ||
      (ifNoneMatch !== undefined && existing)) throw new Error('RECORD_REVISION_CONFLICT');
  return undefined;
}

/** Converts only known conflict/condition failures to HTTP statuses. */
export function recordRevisionErrorStatus(error: unknown): 400 | 409 {
  return error instanceof Error && ['RECORD_REVISION_CONFLICT', 'RECORD_ALREADY_DELETED'].includes(error.message) ? 409 : 400;
}
