import { validAnimalUid } from './animalUidIdentity';

/**
 * Issue #947: compare independent, complete source snapshots without writing.
 * This is a REVIEW plan, never an authorization to update or merge records.
 * Cloud input must be the raw per-ledger record-sync data including tombstones;
 * device input must be raw IndexedDB rows, not filtered visible lists.
 */
export type MigrationSource = 'pc' | 'phone' | 'cloud';
export type MigrationLedger = 'calves' | 'cattle';
export type MigrationRow = {
  id: string | number;
  animalUid?: unknown;
  identificationNumber?: unknown;
  syncRecordId?: unknown;
  syncId?: unknown;
  calfNumber?: unknown;
  earTag?: unknown;
  birthday?: unknown;
  birthDate?: unknown;
  calvingId?: unknown;
  sourceCalfId?: unknown;
  promotedCattleId?: unknown;
  deletedAt?: unknown;
  cloudSyncPending?: unknown;
  animalSyncOrigin?: unknown;
  animalSyncAttempt?: unknown;
};
export type MigrationSnapshot = {
  source: MigrationSource;
  farmId: string;
  capturedAt: string;
  /** The collecting caller must certify that neither ledger was filtered. */
  complete: boolean;
  calves: readonly MigrationRow[];
  cattle: readonly MigrationRow[];
};
export type MigrationRef = {
  source: MigrationSource; ledger: MigrationLedger; id: string | number; rowIndex: number;
};
export type MigrationGroup = {
  refs: MigrationRef[];
  status: 'consistent-uid' | 'review-candidate' | 'unmatched' | 'blocked';
  reasons: string[];
  missingSources: MigrationSource[];
};
type Evidence = {
  refs: MigrationRef[];
  type: 'weak-ear-tag' | 'weak-calving-link' | 'weak-sync-id' | 'cross-ledger-identity' | 'local-promotion-reference';
};
export type AnimalUidMigrationPlan = {
  farmId: string;
  scope: 'three-snapshot-review-only';
  capturedAt: Record<MigrationSource, string>;
  recordCount: number;
  groups: MigrationGroup[];
  evidence: Evidence[];
  canWrite: false;
};

const sources = ['pc', 'phone', 'cloud'] as const;
const ledgers = ['calves', 'cattle'] as const;
const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const localId = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : str(v);
const day = (v: unknown) => {
  const value = str(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : '';
};
const national = (v: unknown) => /^\d{10}$/.test(str(v)) ? str(v) : '';
const weakTag = (v: unknown) => {
  const tag = str(v);
  return /^TEMP-/i.test(tag) ? '' : tag;
};
const weakSync = (value: string) => /^(?:ear:|legacy:|local-calf:)/i.test(value);

type Entry = {
  ref: MigrationRef;
  row: MigrationRow;
  uid: string;
  stable: string;
  national: string;
  birth: string;
  tag: string;
  birthLink: string;
  reasons: Set<string>;
};

function collect(entries: readonly Entry[], key: (e: Entry) => string) {
  const buckets = new Map<string, number[]>();
  entries.forEach((entry, i) => {
    const value = key(entry);
    if (!value) return;
    const list = buckets.get(value) ?? [];
    list.push(i);
    buckets.set(value, list);
  });
  return [...buckets.values()].filter(list => list.length > 1);
}
function distinct(entries: readonly Entry[], get: (e: Entry) => string) {
  return new Set(entries.map(get).filter(Boolean)).size;
}

export function planAnimalUidMigration(
  expectedFarmId: string, snapshots: readonly MigrationSnapshot[],
): AnimalUidMigrationPlan {
  if (!expectedFarmId || snapshots.length !== sources.length ||
      snapshots.some(s => s.farmId !== expectedFarmId || !sources.includes(s.source) ||
        s.complete !== true || !Number.isFinite(Date.parse(s.capturedAt)) ||
        !Array.isArray(s.calves) || !Array.isArray(s.cattle)) ||
      sources.some(source => snapshots.filter(s => s.source === source).length !== 1)) {
    throw new Error('同じ農場のPC・スマホ・クラウドの全件記録を確認できません。移行計画を作成していません。');
  }
  const capturedAt = {} as Record<MigrationSource, string>;
  const entries: Entry[] = [];
  for (const source of sources) {
    const snapshot = snapshots.find(s => s.source === source)!;
    capturedAt[source] = snapshot.capturedAt;
    for (const ledger of ledgers) {
      snapshot[ledger].forEach((row, rowIndex) => {
        if (!row || !localId(row.id) || (source === 'cloud' && typeof row.id !== 'string')) {
          throw new Error('照合元に不正な記録IDがあります。移行計画を作成していません。');
        }
        const reasons = new Set<string>();
        const rawStable = source === 'cloud' ? str(row.id) :
          str(ledger === 'calves' ? row.syncRecordId : row.syncId);
        // Even explicit legacy ear/local-number transport IDs are weak evidence.
        const stable = weakSync(rawStable) ? '' : rawStable;
        const uid = validAnimalUid(row.animalUid) ? row.animalUid.toLowerCase() : '';
        const birth = day(row.birthday) || day(row.birthDate);
        if (row.animalUid !== undefined && !uid) reasons.add('invalid-uid');
        if (row.deletedAt !== undefined && row.deletedAt !== '') reasons.add('deleted-record');
        // Missing acknowledgement is not proof that a device row is safe.
        if (source !== 'cloud' && (row.cloudSyncPending !== false ||
            row.animalSyncOrigin !== undefined || row.animalSyncAttempt !== undefined)) {
          reasons.add('pending-or-unconfirmed');
        }
        if (day(row.birthday) && day(row.birthDate) && day(row.birthday) !== day(row.birthDate)) {
          reasons.add('conflicting-birth-date');
        }
        entries.push({ ref: { source, ledger, id: row.id, rowIndex }, row, uid, stable,
          national: national(row.identificationNumber), birth,
          tag: weakTag(ledger === 'calves' ? row.calfNumber || row.earTag : row.earTag),
          birthLink: ledger === 'calves' ? str(row.calvingId) : '', reasons });
      });
    }
  }
  const parent = entries.map((_e, i) => i);
  function find(i: number): number {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  }
  function join(indices: number[]) {
    const first = find(indices[0]);
    for (const i of indices.slice(1)) parent[find(i)] = first;
  }
  const perLedger = (v: string, e: Entry) => v ? e.ref.ledger + ':' + v : '';
  // Duplicate raw IDs in one source cannot be safely addressed for migration.
  for (const group of collect(entries, e => e.ref.source + ':' + e.ref.ledger + ':' + localId(e.ref.id))) {
    for (const i of group) entries[i].reasons.add('duplicate-source-row-id');
    join(group);
  }
  // Strong evidence creates candidate groups only; disagreement below blocks them.
  for (const field of ['uid', 'stable', 'national'] as const) {
    for (const group of collect(entries, e => perLedger(e[field], e))) join(group);
  }

  const evidence: Evidence[] = [];
  function report(type: Evidence['type'], indices: number[], block: boolean) {
    evidence.push({ type, refs: indices.map(i => ({ ...entries[i].ref })) });
    if (block) indices.forEach(i => entries[i].reasons.add(type));
  }
  // Weak evidence never joins separate groups. Shared tags across independently
  // identified animals may be legitimate; this is review information only.
  for (const group of collect(entries, e => e.tag)) {
    if (new Set(group.map(find)).size > 1) report('weak-ear-tag', group, false);
  }
  for (const group of collect(entries, e => e.birthLink)) {
    if (new Set(group.map(find)).size > 1 || group.some(i =>
      group.filter(j => entries[j].ref.source === entries[i].ref.source).length > 1)) {
      report('weak-calving-link', group, true);
    }
  }
  for (const group of collect(entries, e => {
    const raw = e.ref.source === 'cloud' ? str(e.ref.id) : str(e.ref.ledger === 'calves' ? e.row.syncRecordId : e.row.syncId);
    return weakSync(raw) ? perLedger(raw, e) : '';
  })) {
    if (new Set(group.map(find)).size > 1) report('weak-sync-id', group, true);
  }
  // A shared UID or national ID across ledgers may be a normal promotion.
  // Do not merge the two histories, or infer local sourceCalfId across devices.
  for (const field of ['uid', 'national'] as const) {
    for (const group of collect(entries, e => e[field])) {
      if (new Set(group.map(i => entries[i].ref.ledger)).size > 1) report('cross-ledger-identity', group, true);
    }
  }
  entries.forEach((e, i) => {
    if (e.ref.source === 'cloud') return; // cloud numeric references are never trusted
    const link = localId(e.ref.ledger === 'cattle' ? e.row.sourceCalfId : e.row.promotedCattleId);
    if (!link) return;
    const matches = entries.flatMap((other, j) =>
      other.ref.source === e.ref.source && other.ref.ledger !== e.ref.ledger && localId(other.ref.id) === link ? [j] : []);
    report('local-promotion-reference', [i, ...matches], true);
  });

  const components = new Map<number, Entry[]>();
  entries.forEach((e, i) => {
    const key = find(i);
    const group = components.get(key) ?? [];
    group.push(e);
    components.set(key, group);
  });
  const groups: MigrationGroup[] = [];
  for (const group of components.values()) {
    const reasons = new Set(group.flatMap(e => [...e.reasons]));
    const seen = new Set(group.map(e => e.ref.source));
    if (seen.size !== group.length) reasons.add('multiple-rows-per-source');
    if (distinct(group, e => e.uid) > 1) reasons.add('conflicting-uid');
    if (distinct(group, e => e.stable) > 1) reasons.add('conflicting-sync-id');
    if (distinct(group, e => e.national) > 1) reasons.add('conflicting-national-id');
    if (distinct(group, e => e.birth) > 1) reasons.add('conflicting-birth-date');
    // Prevent transitive bridges (A matches B by UID, B matches C by ID, but
    // A and C have no evidence in common). Still no assignment for complete matches.
    const paired = group.every((a, i) => group.slice(i + 1).every(b =>
      (a.uid && a.uid === b.uid && a.stable && a.stable === b.stable) ||
      (a.national && a.national === b.national && a.birth && a.birth === b.birth)));
    const missingSources = sources.filter(source => !seen.has(source));
    let status: MigrationGroup['status'] = 'unmatched';
    if (reasons.size) status = 'blocked';
    else if (group.length > 1 && !paired) { status = 'blocked'; reasons.add('insufficient-corroboration'); }
    else if (group.length > 1) {
      status = group.every(e => e.uid && e.uid === group[0].uid && e.stable && e.stable === group[0].stable) &&
        missingSources.length === 0 ? 'consistent-uid' : 'review-candidate';
    }
    if (missingSources.length) reasons.add('missing-source');
    groups.push({ refs: group.map(e => ({ ...e.ref })), status, reasons: [...reasons].sort(), missingSources });
  }
  return { farmId: expectedFarmId, scope: 'three-snapshot-review-only', capturedAt,
    recordCount: entries.length, groups, evidence, canWrite: false };
}
