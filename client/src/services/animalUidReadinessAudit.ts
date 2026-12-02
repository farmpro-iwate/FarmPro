/**
 * Issue #947: PURE read-only audit of a single farm snapshot.
 *
 * No animalUid is generated, no rows are merged or changed, and no external
 * storage/network is accessed. One-device findings cannot establish that a
 * record is unique across the other devices or cloud.
 */
export type AuditAnimalRow = {
  id: string | number;
  animalUid?: unknown;
  identificationNumber?: unknown;
  calfNumber?: unknown;
  earTag?: unknown;
  calvingId?: unknown;
  sourceCalfId?: unknown;
  birthday?: unknown;
  name?: unknown;
  syncRecordId?: unknown;
};
export type AuditAnimalKind = 'calf' | 'cattle';
export type AuditFindingKind =
  | 'duplicate-uid'
  | 'duplicate-identification'
  | 'shared-ear-tag'
  | 'shared-calving'
  | 'promotion-reference'
  | 'missing-identity';
export type AuditFinding = {
  type: AuditFindingKind;
  refs: string[];
  evidence: string;
};
export type AnimalUidReadinessReport = {
  rawCalves: number;
  rawCattle: number;
  rawTotal: number;
  uidPresent: number;
  uidMissing: number;
  /** Records involved in one or more conflicts/candidate links. Not an animal count. */
  reviewRowCount: number;
  /** Rows without a reported finding, *not* approved for UID assignment. */
  unflaggedRowCount: number;
  findings: AuditFinding[];
  scope: 'single-snapshot-only';
};

const str = (v: unknown) => String(v ?? '').trim();
const tagged = (value: unknown) => {
  const s = str(value);
  return s && !s.startsWith('TEMP-') ? s : '';
};
const key = (kind: AuditAnimalKind, id: string | number) => `${kind}:${String(id)}`;

/** Create a report without modifying the caller's rows (including nested data). */
export function auditAnimalUidReadiness(
  calves: readonly AuditAnimalRow[],
  cattle: readonly AuditAnimalRow[],
): AnimalUidReadinessReport {
  const rows = [
    ...calves.map(row => ({ kind: 'calf' as const, row })),
    ...cattle.map(row => ({ kind: 'cattle' as const, row })),
  ];
  const findings: AuditFinding[] = [];
  const review = new Set<string>();
  const add = (type: AuditFindingKind, refs: string[], evidence: string) => {
    const unique = [...new Set(refs)].sort();
    if (unique.length === 0) return;
    unique.forEach(ref => review.add(ref));
    findings.push({ type, refs: unique, evidence });
  };
  const collect = (type: AuditFindingKind, field: (entry: typeof rows[number]) => string) => {
    const groups = new Map<string, string[]>();
    for (const entry of rows) {
      const value = field(entry);
      if (!value) continue;
      const refs = groups.get(value) ?? [];
      refs.push(key(entry.kind, entry.row.id));
      groups.set(value, refs);
    }
    for (const [value, refs] of groups) {
      if (refs.length > 1) add(type, refs, value);
    }
  };

  collect('duplicate-uid', ({ row }) => str(row.animalUid));
  collect('duplicate-identification', ({ row }) => str(row.identificationNumber));
  // Local ear tags may be reused or ambiguous. Never equate these records.
  collect('shared-ear-tag', ({ row, kind }) =>
    kind === 'calf' ? tagged(row.calfNumber ?? row.earTag) : tagged(row.earTag));
  collect('shared-calving', ({ row, kind }) => kind === 'calf' ? str(row.calvingId) : '');

  // A promoted cow may legitimately refer to a former calf: audit the link,
  // but do not count this as an error or auto-merge their local IDs.
  const calfIds = new Map(calves.map(row => [str(row.id), key('calf', row.id)]));
  for (const cow of cattle) {
    const source = str(cow.sourceCalfId);
    if (source) add('promotion-reference',
      [key('cattle', cow.id), ...(calfIds.has(source) ? [calfIds.get(source)!] : [])],
      `sourceCalfId:${source}`);
  }
  for (const entry of rows) {
    if (!str(entry.row.animalUid) && !str(entry.row.identificationNumber) &&
        !tagged(entry.kind === 'calf' ? entry.row.calfNumber ?? entry.row.earTag : entry.row.earTag) &&
        !str(entry.row.calvingId) && !str(entry.row.syncRecordId)) {
      add('missing-identity', [key(entry.kind, entry.row.id)], 'No stable identification evidence');
    }
  }
  findings.sort((a, b) => a.type.localeCompare(b.type) ||
    a.evidence.localeCompare(b.evidence) || a.refs.join('|').localeCompare(b.refs.join('|')));
  const uidPresent = rows.filter(x => Boolean(str(x.row.animalUid))).length;
  return {
    rawCalves: calves.length,
    rawCattle: cattle.length,
    rawTotal: rows.length,
    uidPresent,
    uidMissing: rows.length - uidPresent,
    reviewRowCount: review.size,
    unflaggedRowCount: rows.length - review.size,
    findings,
    scope: 'single-snapshot-only',
  };
}
