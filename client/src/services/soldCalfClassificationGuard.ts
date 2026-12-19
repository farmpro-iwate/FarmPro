import {hasSaleAnimalLink,matchesSaleAnimalLink,type SaleAnimalLink} from './saleAnimalLink';
/**
 * Sale-backed calf status; local status flags alone are not sale evidence.
 *
 * A local numeric calfId is device-scoped. A historical sale linked merely
 * by that ID must NOT hide a different temporary calf from the resident view.
 * Conflicting child labels also invalidate a bare matching calvingId.
 * Does not change, delete, or rewrite calf/sale records.
 */
export type SoldCalfViewRow = {
  id: number | string;
  animalUid?:string; syncRecordId?:string; deletedAt?:string;
  calfNumber?: string;
  identificationNumber?: string;
  calvingId?: string;
  birthday?: string;
  managementStatus?: string;
};
export type SoldCalfViewSale = SaleAnimalLink & {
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
  // Keep the last-known status only if the sale records could not be read.
  return sales === null ? calf.managementStatus === '販売済み' : sales.some(sale => matchesCompletedCalfSale(calf, sale));
}

/** Derive a consistent status without rewriting legacy data on read. */
export function effectiveCalfStatus<T extends SoldCalfViewRow>(calf: T, sales: readonly SoldCalfViewSale[] | null): T {
  if (sales === null || calf.managementStatus === '死亡・その他' || calf.managementStatus === '牛台帳へ移行済み') return calf;
  const status = isSoldCalfForList(calf, sales) ? '販売済み' : calf.managementStatus === '販売済み' ? '育成中' : calf.managementStatus;
  return status === calf.managementStatus ? calf : { ...calf, managementStatus: status };
}

/** Evidence from identifiers, not the local numeric ID or sold status alone. */
export function matchesCompletedCalfSale(calf: SoldCalfViewRow, sale: SoldCalfViewSale): boolean {
  return sale.status === '販売済み' && matchesCalfSaleIdentity(calf, sale);
}

export function matchesCalfSaleIdentity(calf: SoldCalfViewRow, sale: SoldCalfViewSale): boolean {
  const number = clean(calf.calfNumber);
  const birth = isoDay(calf.birthday);
  const calving = clean(calf.calvingId);
    if (sale.deletedAt || sale.targetType !== '子牛') return false;
    if(hasSaleAnimalLink(sale))return matchesSaleAnimalLink(sale,calf,'calf');
    const target = clean(sale.targetNumber);
    const saleBirth = isoDay(sale.birthday);
    if (birth && saleBirth && birth !== saleBirth) return false;
    const sameCalving = Boolean(calving && clean(sale.calvingId) === calving);
    // Local IDs are not cross-device evidence; ignore them for classification.
    // A sale explicitly naming a DIFFERENT temporary calf is never evidence
    // for this one, even if an old numeric local ID was reused.
    if (isTemporary(number)) {
      if (target && target !== number) return false;
      // A bare numeric ID without the birth link or matching temporary label
      // is not strong enough to classify an untagged living calf as sold.
      // An untagged sale without its label needs both the calving link and
      // the exact birthday; a bare calving link is not sufficient.
      return Boolean(target && target === number && (sameCalving || !sale.calvingId)) ||
        Boolean(!target && sameCalving && birth && saleBirth && birth === saleBirth);
    }
    const matchingNumber = Boolean(target && (target === number || target === clean(calf.identificationNumber)));
    if (target && !matchingNumber) return false;
    // A device-local calf ID or a bare calving link must not override an
    // unknown sale target. Require a matching formal ear tag.
    return Boolean(matchingNumber &&
      (!sale.calvingId || sameCalving));
}

export function uniqueCompletedCalfSale<T extends SoldCalfViewSale>(
  calf: SoldCalfViewRow, calves: readonly SoldCalfViewRow[], sales: readonly T[] | null,
): T | undefined {
  const matches = sales?.filter(sale => matchesCompletedCalfSale(calf, sale)) ?? [];
  return matches.length === 1 && calves.filter(row => matchesCompletedCalfSale(row, matches[0])).length === 1
    ? matches[0] : undefined;
}

export function unlinkedCompletedCalfSales<T extends SoldCalfViewSale>(
  calves: readonly SoldCalfViewRow[], sales: readonly T[] | null,
): T[] {
  return (sales ?? []).filter(sale => !sale.deletedAt && sale.targetType === '子牛' &&
    sale.status === '販売済み' && !calves.some(calf => matchesCompletedCalfSale(calf, sale)));
}
