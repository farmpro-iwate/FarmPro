/**
 * Conservative sold-calf classification for the calf-list VIEW only.
 *
 * A local numeric calfId is device-scoped. A historical sale linked merely
 * by that ID must NOT hide a different temporary calf from the resident view.
 * Conflicting child labels also invalidate a bare matching calvingId.
 * Does not change, delete, or rewrite calf/sale records.
 */
export type SoldCalfViewRow = {
  id: number | string;
  calfNumber?: string;
  calvingId?: string;
  birthday?: string;
  managementStatus?: string;
};
export type SoldCalfViewSale = {
  calfId?: string | number;
  calvingId?: string;
  targetNumber?: string;
  birthday?: string;
  targetType?: string;
  status?: string;
  deletedAt?: string;
};
const clean = (x: unknown) => String(x ?? '').trim();
const isoDay = (x: unknown) => clean(x).slice(0, 10);
const isTemporary = (num: string) => num.startsWith('TEMP-');
export function isSoldCalfForList(
  calf: SoldCalfViewRow, sales: readonly SoldCalfViewSale[] | null,
): boolean {
  if (calf.managementStatus === '販売済み') return true;
  if (!sales) return false;
  const number = clean(calf.calfNumber);
  const birth = isoDay(calf.birthday);
  const calving = clean(calf.calvingId);
  return sales.some(sale => {
    if (sale.deletedAt || sale.targetType !== '子牛' || sale.status !== '販売済み') return false;
    const target = clean(sale.targetNumber);
    const saleBirth = isoDay(sale.birthday);
    if (birth && saleBirth && birth !== saleBirth) return false;
    const sameCalving = Boolean(calving && clean(sale.calvingId) === calving);
    const sameLocalId = Boolean(clean(sale.calfId) && clean(sale.calfId) === clean(calf.id));
    // A sale explicitly naming a DIFFERENT temporary calf is never evidence
    // for this one, even if an old numeric local ID was reused.
    if (isTemporary(number)) {
      if (target && target !== number) return false;
      // A bare numeric ID without the birth link or matching temporary label
      // is not strong enough to classify an untagged living calf as sold.
      // When a sale has no calf label, even a matching legacy calving link
      // is insufficient: it could refer to a different child record.
      return Boolean(target && target === number && (sameCalving || !sale.calvingId));
    }
    if (target && target !== number) return false;
    // A device-local calf ID or a bare calving link must not override an
    // unknown sale target. Require a matching formal ear tag.
    return Boolean(number && target && target === number &&
      (!sale.calvingId || sameCalving) &&
      (!sale.calfId || sameLocalId || !sameCalving));
  });
}
