import { planCalfUidMigration, type CalfUidCandidate } from './calfUidMigrationPlan';

/**
 * Issue #947: proposal only. No writes, no new UIDs and no auto-merge.
 * Every relationship is evaluated within ONE farm/device snapshot.
 * Local numeric calf IDs are scoped to this snapshot, never shared across devices.
 */
export type CalfUidLinkCandidate = CalfUidCandidate & {
  identificationNumber?: string;
};
export type CalvingUidLinkCandidate = { id: string; calfId?: string };
export type SaleUidLinkCandidate = {
  id: string;
  targetType?: string;
  calfId?: string;
  calvingId?: string;
  targetNumber?: string;
  animalUid?: string;
  deletedAt?: string;
};
export type UidRelationshipPlan = {
  calfUids: ReturnType<typeof planCalfUidMigration>;
  calvings: { id: string; calfLocalId: number; animalUid: string }[];
  sales: { id: string; calfLocalId: number; animalUid: string }[];
  review: { type: 'calving' | 'sale'; id: string; reason: string }[];
};

const value = (v: unknown) => String(v ?? '').trim();

/** Generates a reviewable plan. It never changes animal, calving or sale rows. */
export function planCalfUidRelationships(
  calves: readonly CalfUidLinkCandidate[],
  calvings: readonly CalvingUidLinkCandidate[],
  sales: readonly SaleUidLinkCandidate[],
): UidRelationshipPlan {
  const calfUids = planCalfUidMigration(calves);
  const known = new Map(calfUids.retain.map(row => [row.localId, row.animalUid]));
  const calfById = new Map<number, CalfUidLinkCandidate[]>();
  const calvingById = new Map<string, CalvingUidLinkCandidate[]>();
  for (const calf of calves) calfById.set(calf.id, [...(calfById.get(calf.id) ?? []), calf]);
  for (const calving of calvings) calvingById.set(value(calving.id),
    [...(calvingById.get(value(calving.id)) ?? []), calving]);
  const approvedCalvings: UidRelationshipPlan['calvings'] = [];
  const approvedSales: UidRelationshipPlan['sales'] = [];
  const review: UidRelationshipPlan['review'] = [];
  for (const calving of calvings) {
    const id = value(calving.id);
    const localId = Number(value(calving.calfId));
    const calf = calfById.get(localId) || [];
    const idMatches = calves.filter(row => value(row.calvingId) === id);
    if (!id || !Number.isSafeInteger(localId) || calf.length !== 1 ||
        idMatches.length !== 1 || idMatches[0] !== calf[0] ||
        calvingById.get(id)?.length !== 1 || !known.has(localId)) {
      review.push({ type: 'calving', id, reason: '子牛・分娩の一対一参照または個体UIDを確認できない' });
      continue;
    }
    approvedCalvings.push({ id, calfLocalId: localId, animalUid: known.get(localId)! });
  }
  for (const sale of sales) {
    const id = value(sale.id);
    if (sale.targetType !== '子牛' || sale.deletedAt) continue;
    const localId = Number(value(sale.calfId));
    const matches = calfById.get(localId) || [];
    const calf = matches.length === 1 ? matches[0] : undefined;
    // Never infer sale identity from a calving ID, shared local ID or name.
    // Require an explicit, unique calf reference AND corroborating number.
    const saleNumber = value(sale.targetNumber);
    const calfNumber = value(calf?.calfNumber);
    const sameNumber = !!saleNumber && !!calfNumber && saleNumber === calfNumber;
    const contradictoryCalving = !!sale.calvingId && !!calf?.calvingId &&
      value(sale.calvingId) !== value(calf.calvingId);
    // A sale cannot inherit a UID through a birth event that is already
    // linked to multiple local calves, even if the number appears to match.
    const ambiguousCalving = !!calf?.calvingId &&
      (calves.filter(row => value(row.calvingId) === value(calf.calvingId)).length !== 1 ||
       calvingById.get(value(calf.calvingId))?.length !== 1);
    const duplicateSaleCalfId = sales.filter(other =>
      other.targetType === '子牛' && !other.deletedAt && value(other.calfId) === value(sale.calfId)).length > 1;
    const duplicateNumber = calves.filter(row => value(row.calfNumber) === saleNumber).length > 1;
    const storedUid = value(sale.animalUid);
    if (!id || !calf || !known.has(localId) || !sameNumber ||
        contradictoryCalving || ambiguousCalving || duplicateSaleCalfId || duplicateNumber ||
        !!storedUid && storedUid !== known.get(localId)) {
      review.push({ type: 'sale', id, reason: '販売先の子牛と固有IDを一意に確認できない' });
      continue;
    }
    approvedSales.push({ id, calfLocalId: localId, animalUid: known.get(localId)! });
  }
  return { calfUids, calvings: approvedCalvings, sales: approvedSales, review };
}
