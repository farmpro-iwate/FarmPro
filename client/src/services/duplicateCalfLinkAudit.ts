/**
 * Issue #947: read-only analysis of two or more calf originals sharing a
 * calving. This module never chooses a record to keep, merges or deletes rows.
 * An ID refers only to the currently inspected farm's IndexedDB.
 */
import type { AuditAnimalRow } from './animalUidReadinessAudit';

export type LinkStoreName =
  | 'sales' | 'treatments' | 'feedingAlertActions' | 'feedings'
  | 'activityRecords' | 'expenses' | 'vaccines';

export const LINK_STORES: readonly LinkStoreName[] = [
  'sales', 'treatments', 'feedingAlertActions', 'feedings',
  'activityRecords', 'expenses', 'vaccines',
];
type Row = Readonly<Record<string, unknown>>;
export type DuplicateCalfLinkCandidate = {
  /** Scoped to this report only; not a stable animal identity. */
  label: string;
  birthday: string;
  hasEarTag: boolean;
  directLinkCounts: Record<LinkStoreName, number>;
  directLinkTotal: number;
  registeredAt: string;
  lastUpdatedAt: string;
  recordDeleted: boolean;
  cloudSyncPending: boolean;
  calvingRecordPointsToThis: 'yes' | 'no' | 'unknown';
};
export type DuplicateCalfLinkGroup = {
  birthday: string;
  candidates: DuplicateCalfLinkCandidate[];
  sharedCalvingRecordCount: number;
  /** Not attributable to either original by a confirmed local ID. */
  unresolvedRecords: number;
};
export type DuplicateCalfLinkReport = {
  originalCalves: number;
  groups: DuplicateCalfLinkGroup[];
  /** Current plan capability, not evidence that cloud has any matching record. */
  cloudSyncEnabled: boolean;
  /** A warning is required before any manual data repair. */
  manualReviewRequired: true;
  canDeleteOrMerge: false;
};

const field = (value: unknown) => typeof value === 'string' || typeof value === 'number'
  ? String(value).trim() : '';

function isExplicitCalfRef(record: Row, id: string): boolean {
  if (field(record.targetCalfId) === id && id) return true;
  if (field(record.calfId) === id && id) return true;
  // Only explicitly typed calf-level animal references are meaningful.
  if (['calf', '子牛'].includes(field(record.animalKind || record.targetType || record.animalType)) &&
      field(record.animalId) === id && id) return true;
  return false;
}

/** No fallback by birthday, ear tag or coincident numeric ID in another device. */
export function auditDuplicateCalfLinks(
  calves: readonly (AuditAnimalRow & {
    createdAt?: unknown; updatedAt?: unknown; deletedAt?: unknown; cloudSyncPending?: unknown;
  })[],
  calvings: readonly Row[],
  related: Partial<Record<LinkStoreName, readonly Row[]>>,
  cloudSyncEnabled = false,
): DuplicateCalfLinkReport {
  const byCalving = new Map<string, (AuditAnimalRow & {
    createdAt?: unknown; updatedAt?: unknown; deletedAt?: unknown; cloudSyncPending?: unknown;
  })[]>();
  for (const calf of calves) {
    const calvingId = field(calf.calvingId);
    if (!calvingId) continue;
    const list = byCalving.get(calvingId) ?? [];
    list.push(calf);
    byCalving.set(calvingId, list);
  }
  const groups: DuplicateCalfLinkGroup[] = [];
  for (const [calvingId, group] of byCalving) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => field(a.id).localeCompare(field(b.id), 'ja', { numeric: true }));
    const candidateIds = new Set(ordered.map(calf => field(calf.id)));
    const matchingCalvings = calvings.filter(record => field(record.id) === calvingId);
    const referencedCalfId = matchingCalvings.length === 1 ? field(matchingCalvings[0].calfId) : '';
    // Invalid/dangling backlink must not be interpreted as proof of another calf.
    const linkedFromCalving = candidateIds.has(referencedCalfId) ? referencedCalfId : '';
    const countsPerCalf: DuplicateCalfLinkCandidate[] = ordered.map((calf, index) => {
      const counts = Object.fromEntries(LINK_STORES.map(store => [
        store, (related[store] ?? []).filter(record => isExplicitCalfRef(record, field(calf.id))).length,
      ])) as Record<LinkStoreName, number>;
      return {
        label: `候補${String.fromCharCode(65 + index)}`,
        birthday: field(calf.birthday),
        hasEarTag: Boolean(field(calf.calfNumber || calf.earTag) &&
          !field(calf.calfNumber || calf.earTag).startsWith('TEMP-')),
        directLinkCounts: counts,
        directLinkTotal: Object.values(counts).reduce((sum, count) => sum + count, 0),
        registeredAt: field(calf.createdAt) || '記録なし',
        lastUpdatedAt: field(calf.updatedAt) || '記録なし',
        recordDeleted: Boolean(field(calf.deletedAt)),
        cloudSyncPending: calf.cloudSyncPending === true,
        calvingRecordPointsToThis: !linkedFromCalving ? 'unknown' :
          linkedFromCalving === field(calf.id) ? 'yes' : 'no',
      };
    });
    const unresolvedRecords = LINK_STORES.reduce((sum, store) => sum +
      (related[store] ?? []).filter(record => {
        // Shared calving reference without a specific calf ID cannot be allocated.
        const matchesSharedCalving = field(record.calvingId) === calvingId;
        const refersToOne = [...candidateIds].some(id => isExplicitCalfRef(record, id));
        return matchesSharedCalving && !refersToOne;
      }).length, 0);
    groups.push({
      birthday: field(ordered[0].birthday) || '未登録',
      candidates: countsPerCalf,
      sharedCalvingRecordCount: matchingCalvings.length,
      unresolvedRecords,
    });
  }
  return {
    originalCalves: calves.length,
    groups,
    cloudSyncEnabled,
    manualReviewRequired: true,
    canDeleteOrMerge: false,
  };
}
