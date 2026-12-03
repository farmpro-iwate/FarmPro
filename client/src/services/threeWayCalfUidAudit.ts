import type { LocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';

/**
 * FarmPro #947: read-only three-way comparison of identity evidence.
 * Device inputs are offline diagnostic exports; cloud input MUST already
 * be authenticated and scoped to the same farm by the caller.
 * This function never writes, syncs, merges or generates any identity.
 */
export type CloudCalfUidAuditRow = {
  id: string;
  animalUid?: string;
  calfNumber?: string;
  identificationNumber?: string;
  calvingId?: string;
  milkEndDate?: string;
  managementStatus?: string;
  deletedAt?: string;
};
export type ThreeWayCalfUidAuditResult = {
  counts: { pc: number; phone: number; cloud: number };
  confirmed: string[];
  needsReview: {
    animalUid: string;
    reason: 'missing-device' | 'duplicate-uid' | 'contradictory-identity' | 'feeding-state-difference' | 'management-status-difference' | 'ambiguous-calf' | 'unverified-farm-scope';
    locations: ('pc' | 'phone' | 'cloud')[];
  }[];
  unverified: { pc: number; phone: number; cloud: number };
  containsLiveDataChanges: false;
};

type IdentityRow = {
  animalUid: string;
  calfNumber: string;
  identificationNumber: string;
  calvingId: string;
  milkEndDate?: string;
  managementStatus?: string;
};
const clean = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const validUid = (uid: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uid);

/**
 * A common UID is sufficient only if it occurs exactly once per source and
 * the independent identification evidence does not contradict it.
 * Blank evidence is unknown; matching calf numbers alone never establishes a UID.
 */
export function auditThreeWayCalfUids(
  pc: LocalAnimalLinkSnapshot,
  phone: LocalAnimalLinkSnapshot,
  cloud: readonly CloudCalfUidAuditRow[],
): ThreeWayCalfUidAuditResult {
  const sources: { name: 'pc' | 'phone' | 'cloud'; rows: IdentityRow[] }[] = [
    { name: 'pc', rows: pc.calves },
    { name: 'phone', rows: phone.calves },
    { name: 'cloud', rows: cloud.filter(row => !row.deletedAt).map(row => ({
      animalUid: clean(row.animalUid),
      calfNumber: clean(row.calfNumber),
      identificationNumber: clean(row.identificationNumber),
      calvingId: clean(row.calvingId),
      milkEndDate: typeof row.milkEndDate === 'string' ? clean(row.milkEndDate) : undefined,
      managementStatus: typeof row.managementStatus === 'string' ? clean(row.managementStatus) : undefined,
    })) },
  ];
  // A live cloud row is not conclusively unique when a tombstone carries
  // the same UID. Tombstones remain in the source evidence but not headcount.
  const cloudUidCounts = new Map<string, number>();
  for (const row of cloud) {
    const uid = clean(row.animalUid).toLowerCase();
    if (validUid(uid)) cloudUidCounts.set(uid, (cloudUidCounts.get(uid) ?? 0) + 1);
  }
  const bySource = sources.map(source => {
    const groups = new Map<string, IdentityRow[]>();
    for (const row of source.rows) {
      if (!validUid(row.animalUid)) continue;
      const uid = row.animalUid.toLowerCase();
      groups.set(uid, [...(groups.get(uid) ?? []), row]);
    }
    return groups;
  });
  const all = new Set([...bySource.flatMap(groups => [...groups.keys()]), ...cloudUidCounts.keys()]);
  const confirmed: string[] = [];
  const needsReview: ThreeWayCalfUidAuditResult['needsReview'] = [];
  for (const uid of [...all].sort()) {
    const groups = bySource.map(source => source.get(uid) ?? []);
    const locations = sources.filter((_, i) => groups[i].length > 0).map(source => source.name);
    if (groups.some(rows => rows.length > 1) || (cloudUidCounts.get(uid) ?? 0) > 1) {
      needsReview.push({ animalUid: uid, reason: 'duplicate-uid', locations });
      continue;
    }
    if (groups.some(rows => rows.length === 0)) {
      needsReview.push({ animalUid: uid, reason: 'missing-device', locations });
      continue;
    }
    const rows = groups.map(group => group[0]);
    // A matching UID is not conclusive if there is a SECOND, unreviewed
    // record using its tag, identification number, or local calving link. This
    // detects 5-source-rows vs 4-visible-calves cases without merging them.
    const identityFields = ['calfNumber', 'identificationNumber', 'calvingId'] as const;
    const ambiguousSibling = sources.some((source, index) =>
      source.rows.some(other => other !== rows[index] &&
        identityFields.some(field => {
          const value = clean(rows[index][field]);
          return Boolean(value && value === clean(other[field]));
        })));
    if (ambiguousSibling) {
      needsReview.push({ animalUid: uid, reason: 'ambiguous-calf', locations });
      continue;
    }
    const contradictory = (field: 'identificationNumber' | 'calfNumber' | 'calvingId') => {
      const known = rows.map(row => clean(row[field])).filter(Boolean);
      return new Set(known).size > 1;
    };
    // Calving IDs may be device-local. They are intentionally not used as
    // cross-device identity evidence or as a contradiction by themselves.
    if (contradictory('identificationNumber') || contradictory('calfNumber')) {
      needsReview.push({ animalUid: uid, reason: 'contradictory-identity', locations });
    } else {
      // An empty milkEndDate is an explicit "not ended" state, not missing
      // evidence, for records captured by the current diagnostic format.
      // Older exports may omit it: never treat omission as a confirmed match.
      const milkEndValues = rows.map(row => row.milkEndDate);
      if (milkEndValues.some(v => v === undefined) ||
          new Set(milkEndValues).size > 1) {
        needsReview.push({ animalUid: uid, reason: 'feeding-state-difference', locations });
      } else {
        const statuses = rows.map(row => row.managementStatus);
        // A missing status in old diagnostics is unknown, not "育成中".
        if (statuses.some(status => status === undefined || status === '') ||
            new Set(statuses).size > 1) {
          needsReview.push({ animalUid: uid, reason: 'management-status-difference', locations });
        } else confirmed.push(uid);
      }
    }
  }
  return {
    counts: { pc: pc.calves.length, phone: phone.calves.length,
      cloud: cloud.filter(row => !row.deletedAt).length },
    confirmed,
    needsReview,
    unverified: {
      pc: sources[0].rows.filter(row => !validUid(row.animalUid)).length,
      phone: sources[1].rows.filter(row => !validUid(row.animalUid)).length,
      cloud: sources[2].rows.filter(row => !validUid(row.animalUid)).length,
    },
    containsLiveDataChanges: false,
  };
}
