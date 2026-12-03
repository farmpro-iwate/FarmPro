/**
 * Issue #947: read-only proposal for promoting existing calf sync identity
 * into an immutable animal UID. This module never assigns IDs or writes data.
 * In particular, duplicated calving IDs / local numeric calf IDs are NOT
 * authoritative cross-device identity evidence.
 */
export type CalfUidCandidate = {
  id: number;
  calfNumber?: string;
  syncRecordId?: string;
  animalUid?: string;
  calvingId?: string;
};
export type CalfUidPlan = {
  retain: { localId: number; animalUid: string }[];
  review: { localId: number; reason: string }[];
};
const trim = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

/**
 * For manual calves, manual-calf:<UUID> was already generated independently
 * of local numeric IDs. All other legacy IDs must be reconciled explicitly.
 */
export function planCalfUidMigration(rows: readonly CalfUidCandidate[]): CalfUidPlan {
  const potential = rows.map(row => {
    const stored = trim(row.animalUid);
    const sync = trim(row.syncRecordId);
    const fromManual = sync.startsWith('manual-calf:') ? sync.slice('manual-calf:'.length) : '';
    const candidate = stored || (isUuid(fromManual) ? fromManual : '');
    return { row, candidate, invalid: !!stored && !isUuid(stored) ||
      !!stored && !!fromManual && isUuid(fromManual) && stored !== fromManual };
  });
  const count = new Map<string, number>();
  for (const item of potential) {
    if (item.candidate && !item.invalid) count.set(item.candidate,
      (count.get(item.candidate) || 0) + 1);
  }
  const retain: CalfUidPlan['retain'] = [];
  const review: CalfUidPlan['review'] = [];
  for (const item of potential) {
    const { row, candidate, invalid } = item;
    if (!candidate || invalid) {
      review.push({ localId: row.id, reason: invalid ? '個体UIDの形式または対応が不正' :
        '確定したUUIDがないため個体確認が必要' });
    } else if (count.get(candidate) !== 1) {
      review.push({ localId: row.id, reason: '同じ個体UIDを持つ記録が複数ある' });
    } else {
      retain.push({ localId: row.id, animalUid: candidate });
    }
  }
  return { retain, review };
}
