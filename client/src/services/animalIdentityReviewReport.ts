/**
 * Issue #947: private, in-memory review report for a previously prepared
 * three-source audit. No I/O, persistence, downloads, auto-merges or logging.
 * This report contains animal identifiers: never publish to GitHub/CI.
 */
import type { ProvenanceAudit } from './animalSnapshotProvenanceAudit';
import type { DoubleReadResult } from './animalDoubleReadAudit';
import type { AnimalSnapshotSource } from './animalCrossSnapshotAudit';

export type IdentityAuditReviewItem = {
  code: 'uid-conflict' | 'uid-attribute-conflict' |
    'candidate-uid' | 'candidate-identification' | 'candidate-ear-tag' |
    'duplicate-local-id' | 'capture-time-gap' | 'changed-during-observation';
  severity: 'review' | 'critical';
  source: string;
  references: string[];
  evidence: string;
};
export type IdentityAuditReviewReport = {
  farmId: string;
  rawCounts: Record<AnimalSnapshotSource, { calves: number; cattle: number }>;
  captureTimes: Record<AnimalSnapshotSource, string>;
  items: IdentityAuditReviewItem[];
  counts: { critical: number; review: number };
  officialAnimalCount: null;
  requiresHumanReview: true;
  migrationAllowed: false;
};

const severity = (code: IdentityAuditReviewItem['code']): 'critical' | 'review' =>
  ['uid-conflict', 'uid-attribute-conflict', 'changed-during-observation']
    .includes(code) ? 'critical' : 'review';

/**
 * No "all clear" decision is returned: a snapshot is not proof of herd
 * correctness even when no findings are present.
 */
export function buildAnimalIdentityReviewReport(
  audit: ProvenanceAudit,
  repeatReads: readonly DoubleReadResult[] = [],
): IdentityAuditReviewReport {
  const inner = audit.comparison;
  const farmId = inner.comparison.farmId;
  const items: IdentityAuditReviewItem[] = inner.comparison.matches.map(match => ({
    code: match.kind,
    severity: severity(match.kind),
    source: 'cross-snapshot',
    references: [...match.references],
    evidence: match.evidence,
  }));
  for (const source of ['pc', 'phone', 'cloud'] as const) {
    for (const key of inner.duplicateLocalKeys[source]) {
      items.push({
        code: 'duplicate-local-id', severity: 'review',
        source, references: [`${source}/${key}`], evidence: key,
      });
    }
  }
  if (audit.timingReviewRequired) {
    items.push({
      code: 'capture-time-gap', severity: 'review', source: 'all',
      references: [], evidence: `${audit.spreadMilliseconds}ms`,
    });
  }
  const used = new Set<AnimalSnapshotSource>();
  for (const check of repeatReads) {
    if (check.farmId !== farmId || used.has(check.source))
      throw new Error('二重読み取り結果の農場または取得元が不正です。');
    used.add(check.source);
    if (!check.stableIdentityObservation) {
      items.push({
        code: 'changed-during-observation', severity: 'critical',
        source: check.source, references: [], evidence: check.reasons.join(','),
      });
    }
  }
  items.sort((a, b) => (a.severity === 'critical' ? -1 : 1) -
    (b.severity === 'critical' ? -1 : 1) ||
    a.code.localeCompare(b.code) || a.source.localeCompare(b.source) ||
    a.evidence.localeCompare(b.evidence));
  return {
    farmId,
    rawCounts: {
      pc: { ...inner.rawRecords.pc },
      phone: { ...inner.rawRecords.phone },
      cloud: { ...inner.rawRecords.cloud },
    },
    captureTimes: {
      pc: audit.captures.pc.capturedAt,
      phone: audit.captures.phone.capturedAt,
      cloud: audit.captures.cloud.capturedAt,
    },
    items,
    counts: {
      critical: items.filter(item => item.severity === 'critical').length,
      review: items.filter(item => item.severity === 'review').length,
    },
    officialAnimalCount: null,
    requiresHumanReview: true,
    migrationAllowed: false,
  };
}
