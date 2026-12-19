import { validAnimalUid } from './animalUidIdentity';
import type { MigrationRow, MigrationLedger } from './animalUidMigrationPlan';

export const historicalSources = ['current', 'legacy-ledger', 'scoped-snapshot', 'legacy-snapshot'] as const;
export const historicalLedgers = ['cattle', 'calves'] as const;
export const historicalStatuses = ['present', 'missing', 'empty-placeholder', 'unavailable', 'farm-unverified'] as const;
export type HistoricalSource = typeof historicalSources[number];
export type HistoricalStatus = typeof historicalStatuses[number];
export type HistoricalLedger = {
  source: HistoricalSource; ledger: MigrationLedger; status: HistoricalStatus;
  rows?: readonly MigrationRow[]; exportedAt?: string;
};
export type HistoricalCloudInspection = {
  farmId: string; capturedAt: string; scope: 'historical-cloud-animal-review-only';
  unscopedDemoSourcesUnverified: boolean; sources: readonly HistoricalLedger[];
};
type Ref = { source: HistoricalSource; ledger: MigrationLedger; id: string | number; rowIndex: number };
export type HistoricalFinding = {
  record: Ref;
  currentCandidates: Ref[];
  status: 'corroborated-review-only' | 'not-found-in-current' | 'weak-evidence' | 'blocked';
  reasons: string[];
};

const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const fullId = (v: unknown) => /^\d{10}$/.test(str(v)) ? str(v) : '';
const date = (v: unknown) => {
  const text = str(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const d = new Date(text + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === text ? text : '';
};
const same = (a: string, b: string) => Boolean(a && a === b);
const differs = (a: string, b: string) => Boolean(a && b && a !== b);

function evidence(row: MigrationRow, source: HistoricalSource, ledger: MigrationLedger) {
  const uid = validAnimalUid(row.animalUid) ? row.animalUid.toLowerCase() : '';
  // A numeric historical row ID is never a stable transport identity.
  const raw = source === 'current' ? str(row.id) : str(ledger === 'calves' ? row.syncRecordId : row.syncId);
  const stable = /^(?:ear:|legacy:|local-calf:)/i.test(raw) ? '' : raw;
  const tag = str(ledger === 'calves' ? row.calfNumber || row.earTag : row.earTag);
  return { uid, full: fullId(row.identificationNumber), stable, birth: date(row.birthday) || date(row.birthDate),
    tag: /^TEMP-/i.test(tag) ? '' : tag,
    invalid: (row.animalUid !== undefined && !uid) || differs(date(row.birthday), date(row.birthDate)),
    deleted: row.deletedAt !== undefined && row.deletedAt !== '',
    pending: row.cloudSyncPending === true || row.animalSyncOrigin !== undefined || row.animalSyncAttempt !== undefined };
}
type Row = { ref: Ref; e: ReturnType<typeof evidence> };
const strong = (a: Row, b: Row) => same(a.e.uid,b.e.uid) || same(a.e.full,b.e.full) ||
  (a.ref.ledger === b.ref.ledger && same(a.e.stable,b.e.stable));

/** Strict envelope validation; incomplete/foreign sources never masquerade as empty ledgers. */
export function validateHistoricalCloudInspection(value: unknown, farmId: string): asserts value is HistoricalCloudInspection {
  const v = value as HistoricalCloudInspection;
  if (!farmId || !v || v.farmId !== farmId || v.scope !== 'historical-cloud-animal-review-only' ||
      typeof v.unscopedDemoSourcesUnverified !== 'boolean' ||
      typeof v.capturedAt !== 'string' || !Number.isFinite(Date.parse(v.capturedAt)) || !Array.isArray(v.sources) ||
      v.sources.length !== historicalSources.length * historicalLedgers.length ||
      v.sources.some(s => !s || !historicalSources.includes(s.source) || !historicalLedgers.includes(s.ledger) ||
        !historicalStatuses.includes(s.status) ||
        (s.exportedAt !== undefined && (typeof s.exportedAt !== 'string' || !Number.isFinite(Date.parse(s.exportedAt)))) ||
        (s.status === 'present' ? !Array.isArray(s.rows) || s.rows.some((row: MigrationRow) => !row || typeof row !== 'object' ||
          !(typeof row.id === 'string' && row.id.trim() || s.source !== 'current' && typeof row.id === 'number' && Number.isSafeInteger(row.id))) : s.rows !== undefined)) ||
      historicalSources.some(source => historicalLedgers.some(ledger =>
        v.sources.filter(s => s.source === source && s.ledger === ledger).length !== 1))) {
    throw new Error('過去のクラウド記録の農場または取得範囲が一致しません。');
  }
}

/** One historical row produces one finding. No UID assignment, merge, or deletion. */
export function auditHistoricalCloudAnimals(farmId: string, inspection: HistoricalCloudInspection) {
  validateHistoricalCloudInspection(inspection, farmId);
  const rows: Row[] = inspection.sources.flatMap(s => (s.rows ?? []).map((row, rowIndex) => ({
    ref: { source: s.source, ledger: s.ledger, id: row.id, rowIndex }, e: evidence(row,s.source,s.ledger),
  })));
  const current = rows.filter(r => r.ref.source === 'current');
  const historical = rows.filter(r => r.ref.source !== 'current');
  const findings: HistoricalFinding[] = historical.map(h => {
    const reasons = new Set<string>();
    const direct = current.filter(c => c.ref.ledger === h.ref.ledger && strong(h,c));
    const cross = current.filter(c => c.ref.ledger !== h.ref.ledger && strong(h,c));
    const weak = current.filter(c => c.ref.ledger === h.ref.ledger && same(h.e.tag,c.e.tag));
    if (inspection.sources.find(s => s.source === 'current' && s.ledger === h.ref.ledger)?.status !== 'present') reasons.add('current-source-unavailable');
    if (h.e.invalid) reasons.add('invalid-historical-identity');
    if (h.e.deleted) reasons.add('historical-deleted');
    if (h.e.pending) reasons.add('historical-pending');
    if (historical.some(other => other !== h && other.ref.source === h.ref.source && other.ref.ledger === h.ref.ledger &&
      (String(other.ref.id) === String(h.ref.id) || strong(h,other)))) reasons.add('duplicate-historical-identity');
    if (cross.length) reasons.add('cross-ledger-review');
    if (direct.length > 1) reasons.add('multiple-current-candidates');
    const match = direct.length === 1 ? direct[0] : undefined;
    if (match) {
      if (match.e.deleted) reasons.add('current-deleted');
      if (match.e.pending) reasons.add('current-pending');
      if (match.e.invalid) reasons.add('invalid-current-identity');
      if (differs(h.e.uid,match.e.uid)) reasons.add('conflicting-uid');
      if (differs(h.e.stable,match.e.stable)) reasons.add('conflicting-sync-id');
      if (differs(h.e.full,match.e.full)) reasons.add('conflicting-national-id');
      if (differs(h.e.birth,match.e.birth)) reasons.add('conflicting-birth-date');
      if (!(same(h.e.uid,match.e.uid) && same(h.e.stable,match.e.stable)) &&
          !(same(h.e.full,match.e.full) && same(h.e.birth,match.e.birth))) reasons.add('insufficient-corroboration');
    }
    const candidates = [...direct, ...cross, ...weak.filter(c => !direct.includes(c))];
    const status: HistoricalFinding['status'] = reasons.size ? 'blocked' : match ? 'corroborated-review-only' :
      weak.length ? 'weak-evidence' : 'not-found-in-current';
    if (status === 'weak-evidence') reasons.add('ear-tag-only');
    return { record: { ...h.ref }, currentCandidates: candidates.map(c => ({ ...c.ref })), status, reasons: [...reasons].sort() };
  });
  return { scope: 'historical-cloud-review-only' as const, farmId, capturedAt: inspection.capturedAt,
    sources: inspection.sources.map(s => ({ source: s.source, ledger: s.ledger, status: s.status,
      ...(s.exportedAt ? { exportedAt: s.exportedAt } : {}), ...(s.rows ? { rowCount: s.rows.length } : {}) })),
    unscopedDemoSourcesUnverified: inspection.unscopedDemoSourcesUnverified,
    historicalRowCount: historical.length, currentRowCount: current.length, findings, canWrite: false as const };
}
