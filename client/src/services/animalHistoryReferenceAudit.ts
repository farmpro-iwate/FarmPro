/**
 * Issue #947: in-memory audit of explicitly linked animal histories.
 * Based on client Calf/Cattle and SaleRecord fields. No storage, mutation,
 * auto-repair, headcount certification, or generation deletion permission.
 *
 * IDs are local to a single supplied store snapshot. Use only a single
 * source/farm context; do not join PC and phone numeric IDs together.
 * Missing references may mean legacy data or a partial export; all findings
 * are candidates for human review, never proof of loss.
 */
export type ReferenceAuditRow = Readonly<Record<string, unknown>> & { id: string | number };
export type ReferenceAuditInput = {
  calves: readonly ReferenceAuditRow[];
  cattle: readonly ReferenceAuditRow[];
  calvings: readonly ReferenceAuditRow[];
  sales: readonly ReferenceAuditRow[];
};
export type ReferenceFinding = {
  kind: 'missing-reference' | 'promotion-conflict' | 'duplicate-local-key';
  from: string;
  field: string;
  to: string;
};
export type ReferenceAuditResult = {
  rawCounts: { calves: number; cattle: number; calvings: number; sales: number };
  findings: ReferenceFinding[];
  humanReviewRequired: true;
  deletionAuthorized: false;
};

const key = (value: unknown): string => (typeof value === 'string' || typeof value === 'number')
  ? String(value).trim() : '';
const targets: Record<string, 'calves' | 'cattle' | 'calvings'> = {
  promotedCattleId: 'cattle',
  sourceCalfId: 'calves',
  calvingId: 'calvings',
  calfId: 'calves',
  cattleId: 'cattle',
};
export function auditAnimalHistoryReferences(input: ReferenceAuditInput): ReferenceAuditResult {
  const collections = { calves: input.calves, cattle: input.cattle,
    calvings: input.calvings, sales: input.sales };
  const indexes = Object.fromEntries(Object.entries(collections).map(([store, rows]) =>
    [store, new Set(rows.map(row => key(row.id)).filter(Boolean))])) as
    Record<keyof ReferenceAuditInput, Set<string>>;
  const findings: ReferenceFinding[] = [];
  for (const [store, rows] of Object.entries(collections)) {
    const seen = new Set<string>();
    for (const row of rows) {
      const id = key(row.id);
      if (seen.has(id) || !id) findings.push({
        kind: 'duplicate-local-key', from: `${store}/${id || '(blank)'}`,
        field: 'id', to: id,
      });
      seen.add(id);
      // Sale motherCowId and Calf motherCowId may be ear tags in legacy data.
      // Do not treat them as stable local cattle IDs here.
      const fields = store === 'calves' ? ['promotedCattleId', 'calvingId']
        : store === 'cattle' ? ['sourceCalfId']
        : store === 'sales' ? ['calfId', 'cattleId', 'calvingId']
        : ['calfId', 'cattleId'];
      for (const field of fields) {
        const reference = key(row[field]);
        if (!reference) continue;
        const targetStore = targets[field];
        if (!indexes[targetStore].has(reference)) findings.push({
          kind: 'missing-reference', from: `${store}/${id}`, field,
          to: `${targetStore}/${reference}`,
        });
      }
    }
  }
  for (const row of input.calves) {
    const target = key(row.promotedCattleId);
    if (!target) continue;
    const matching = input.cattle.filter(cow => key(cow.id) === target);
    if (matching.length === 1 && key(matching[0].sourceCalfId) &&
        key(matching[0].sourceCalfId) !== key(row.id)) {
      findings.push({
        kind: 'promotion-conflict', from: `calves/${key(row.id)}`,
        field: 'promotedCattleId', to: `cattle/${target}`,
      });
    }
  }
  findings.sort((a, b) => a.kind.localeCompare(b.kind) || a.from.localeCompare(b.from)
    || a.field.localeCompare(b.field) || a.to.localeCompare(b.to));
  return {
    rawCounts: {
      calves: input.calves.length, cattle: input.cattle.length,
      calvings: input.calvings.length, sales: input.sales.length,
    },
    findings, humanReviewRequired: true, deletionAuthorized: false,
  };
}
