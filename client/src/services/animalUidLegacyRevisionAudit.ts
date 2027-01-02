import { planAnimalUidMigration, type MigrationSnapshot, type MigrationRow, type MigrationRef } from './animalUidMigrationPlan';

/**
 * Issue #947: independent evidence for legacy rows lacking an explicit sync ACK.
 * This audit accepts unfiltered, full raw rows, never projected identity-only rows.
 * It cannot promote the migration plan, assign UID, acknowledge sync or write data.
 */
export type FullMigrationSnapshot = Omit<MigrationSnapshot, 'cattle' | 'calves'> & {
  payloadScope: 'full-raw-records';
  cattle: readonly (MigrationRow & Record<string, unknown>)[];
  calves: readonly (MigrationRow & Record<string, unknown>)[];
};

type Finding = {
  refs: readonly MigrationRef[];
  status: 'corroborated-review-only' | 'blocked' | 'not-applicable';
  reasons: readonly string[];
};

const transportMetadata = new Set([
  'id', 'syncId', 'syncRecordId', 'legacyId', 'cloudUpdatedAt',
  'cloudSyncPending', 'syncWarning', 'animalSyncOrigin', 'animalSyncBase', 'animalSyncAttempt',
]);

// Deliberately strict: no default filling, numeric coercion, blank-field
// substitution or ignored business fields. Local promotion links are retained.
function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (Array.from({ length: value.length }, (_, i) => i).some(i => !Object.prototype.hasOwnProperty.call(value, i))) throw new Error('sparse array');
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  if (value && typeof value === 'object' &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const o = value as Record<string, unknown>;
    return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
  }
  throw new Error('non-JSON payload');
}

function canonicalContent(record: Record<string, unknown>): string {
  return canonicalJson(Object.fromEntries(Object.entries(record).filter(([k]) => !transportMetadata.has(k))));
}
const timestamp = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && Number.isFinite(Date.parse(v));
const stable = (ref: MigrationRef, row: MigrationRow) =>
  ref.source === 'cloud' ? row.id : ref.ledger === 'cattle' ? row.syncId : row.syncRecordId;
const fullNumber = (v: unknown) => typeof v === 'string' && /^\d{10}$/.test(v);
const validDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  timestamp(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

export function auditAnimalUidLegacyRevision(farmId: string, snapshots: readonly FullMigrationSnapshot[]) {
  if (snapshots.some(s => s.payloadScope !== 'full-raw-records')) throw new Error('全項目の原本が必要です。');
  const plan = planAnimalUidMigration(farmId, snapshots);
  const findings: Finding[] = plan.groups.map(group => {
    const refs = group.refs;
    // Never weaken, remove, or reclassify a blocker from the existing migration plan.
    if (group.status !== 'blocked' || group.reasons.length !== 1 ||
        group.reasons[0] !== 'pending-or-unconfirmed') {
      return { refs, status: 'not-applicable', reasons: [...group.reasons] };
    }
    const reasons = new Set<string>();
    if (refs.length !== 3 || new Set(refs.map(r => r.source)).size !== 3 ||
        new Set(refs.map(r => r.ledger)).size !== 1) {
      return { refs, status: 'blocked', reasons: ['incomplete-three-source-group'] };
    }
    const rows = refs.map(ref => {
      const s = snapshots.find(x => x.source === ref.source)!;
      return { ref, row: s[ref.ledger][ref.rowIndex], capturedAt: s.capturedAt };
    });
    const cloud = rows.find(x => x.ref.source === 'cloud')!;
    const id = stable(cloud.ref, cloud.row);
    if (typeof id !== 'string' || !id.trim() || /^(?:ear:|legacy:|local-calf:)/i.test(id) ||
        rows.some(x => stable(x.ref, x.row) !== id)) reasons.add('stable-id-not-identical');
    const national = cloud.row.identificationNumber;
    const birth = cloud.row.birthday ?? cloud.row.birthDate;
    if (!fullNumber(national) || !validDay(birth) ||
        rows.some(x => x.row.identificationNumber !== national || (x.row.birthday ?? x.row.birthDate) !== birth)) {
      reasons.add('identity-not-identical');
    }
    if (rows.some(({row}) => row.deletedAt !== undefined && row.deletedAt !== '')) reasons.add('deleted-record');
    if (rows.some(({row}) => row.animalSyncOrigin !== undefined || row.animalSyncAttempt !== undefined ||
        row.animalSyncBase !== undefined || row.syncWarning !== undefined ||
        (row.cloudSyncPending !== undefined && row.cloudSyncPending !== false))) reasons.add('explicit-pending-or-sync-metadata');
    const revision = cloud.row.cloudUpdatedAt;
    if (!timestamp(revision) || rows.some(x => !timestamp(x.row.cloudUpdatedAt) ||
        x.row.cloudUpdatedAt !== revision || Date.parse(x.row.cloudUpdatedAt) > Date.parse(x.capturedAt))) {
      reasons.add('revision-not-identical');
    }
    if (!timestamp(cloud.row.updatedAt) || rows.some(x => x.row.updatedAt !== cloud.row.updatedAt ||
        !timestamp(x.row.updatedAt) || Date.parse(x.row.updatedAt) > Date.parse(x.capturedAt))) reasons.add('updated-at-not-identical');
    // A projected row has no independent business timestamps; callers must
    // certify a full snapshot, and these mandatory persisted fields must exist.
    if (rows.some(({row}) => !timestamp(row.createdAt))) reasons.add('full-payload-not-confirmed');
    try {
      const expected = canonicalContent(cloud.row);
      if (rows.some(x => canonicalContent(x.row) !== expected)) reasons.add('content-not-identical');
    } catch { reasons.add('invalid-payload'); }
    return { refs, status: reasons.size ? 'blocked' : 'corroborated-review-only', reasons: [...reasons].sort() };
  });
  return { scope: 'legacy-revision-review-only' as const, farmId, capturedAt: plan.capturedAt,
    findings, canWrite: false as const, canAcknowledgeSync: false as const, canAssignUid: false as const };
}
