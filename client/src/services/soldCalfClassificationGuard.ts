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
  identificationNumber?: string;
  earTag?: string;
  name?: string;
  syncRecordId?: string;
  promotedCattleId?: string | number;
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
  return calf.managementStatus === '販売済み' || Boolean(sales?.some(sale => matchesCompletedCalfSale(calf, sale)));
}

/** Evidence from identifiers, not the local numeric ID or sold status alone. */
export function matchesCompletedCalfSale(calf: SoldCalfViewRow, sale: SoldCalfViewSale): boolean {
  const number = clean(calf.calfNumber);
  const birth = isoDay(calf.birthday);
  const calving = clean(calf.calvingId);
    if (sale.deletedAt || sale.targetType !== '子牛' || sale.status !== '販売済み') return false;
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
      // When a sale has no calf label, even a matching legacy calving link
      // is insufficient: it could refer to a different child record.
      return Boolean(target && target === number && (sameCalving || !sale.calvingId));
    }
    if (target && target !== number) return false;
    // A device-local calf ID or a bare calving link must not override an
    // unknown sale target. Require a matching formal ear tag.
    return Boolean(number && target && target === number &&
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

/** A status flag alone is not a confirmed sale. Keep unverified rows separate
 * from both the resident and confirmed-sale lists until a human corrects them. */
export function isConfirmedSoldCalf(calf: SoldCalfViewRow, sales: readonly SoldCalfViewSale[] | null): boolean {
  return Boolean(sales?.some(sale => matchesCompletedCalfSale(calf, sale)));
}
export function isUnconfirmedSoldCalf(calf: SoldCalfViewRow, sales: readonly SoldCalfViewSale[] | null): boolean {
  return calf.managementStatus === '販売済み' && !isConfirmedSoldCalf(calf, sales);
}

const identifiers = (calf: SoldCalfViewRow) =>
  [calf.calfNumber, calf.identificationNumber, calf.earTag].map(clean).filter(Boolean);

/** More conservative than the display matcher: a partial or ambiguous
 * reference is a reason to stop a destructive/status-correction action. */
export function possibleCalfSaleReference(calf: SoldCalfViewRow, sale: SoldCalfViewSale): boolean {
  if (sale.deletedAt || sale.targetType !== '子牛' || sale.status === '取消') return false;
  const target = clean(sale.targetNumber);
  if (target && identifiers(calf).includes(target)) return true;
  if (clean(calf.calvingId) && clean(calf.calvingId) === clean(sale.calvingId)) return true;
  if (clean(sale.calfId) !== clean(calf.id)) return false;
  // Old device-scoped IDs can point at a wholly different animal.
  // Never trust a bare ID if both the ear tag and the birthday disagree.
  return !(target && identifiers(calf).length && !identifiers(calf).includes(target) &&
    isoDay(calf.birthday) && isoDay(sale.birthday) && isoDay(calf.birthday) !== isoDay(sale.birthday));
}

export function assertUnconfirmedSoldCorrection(calf: SoldCalfViewRow, sales: readonly SoldCalfViewSale[] | null) {
  if (calf.managementStatus !== '販売済み' || !sales) throw new Error('販売状態を確認できません。画面を開き直してください。');
  if (sales.some(sale => sale.status === '販売済み' && possibleCalfSaleReference(calf, sale))) {
    throw new Error('関連する販売済み記録があります。出荷・販売一覧で確認してください。');
  }
  if (calf.promotedCattleId) throw new Error('牛台帳への移行記録があります。先に関連履歴を確認してください。');
}

export const soldDeletionStores = ['sales', 'calvings', 'treatments', 'vaccines', 'blvTests',
  'schedules', 'activityRecords', 'feedings', 'feedingGuide', 'feedingAlertActions',
  'fatteningTransitions', 'expenses', 'photos'] as const;
export type SoldDeletionStore = typeof soldDeletionStores[number];
type RelatedRecord = Record<string, unknown>;

export function hasCalfDeletionReference(calf: SoldCalfViewRow, store: SoldDeletionStore, record: RelatedRecord): boolean {
  if (record.deletedAt) return false;
  if (store === 'sales') return possibleCalfSaleReference(calf, record as SoldCalfViewSale);
  const id = clean(calf.id), number = identifiers(calf);
  const name = clean(calf.name);
  if (store === 'calvings') {
    if (clean(calf.calvingId) && clean(record.id) === clean(calf.calvingId)) return true;
    if (clean(record.calfId) !== id) return false;
    // A stale local calfId is not a reference when the calving identifies a
    // different calf by both date and name/tag (e.g. after restoring a backup).
    const label = clean(record.calfName);
    const birth = isoDay(record.actualCalvingDate);
    return !(label && !number.includes(label) && label !== name &&
      birth && isoDay(calf.birthday) && birth !== isoDay(calf.birthday));
  }
  if (clean(calf.syncRecordId) && [record.animalSyncId, record.calfSyncId].map(clean).includes(clean(calf.syncRecordId))) return true;
  if (clean(calf.calvingId) && clean(record.calvingId) === clean(calf.calvingId)) return true;
  if ([record.calfId].map(clean).includes(id)) return true;
  if ([record.animalId, record.targetId].map(clean).includes(id) &&
      !['成牛','母牛','cattle','cow'].includes(clean(record.animalKind || record.animalType || record.targetType))) return true;
  if ([record.animalEarTag, record.animalIdentificationNumber, record.targetNumber, record.calfNumber, record.earTag, record.target]
    .map(clean).some(n => n && number.includes(n))) return true;
  return Boolean(name && !['耳標未装着','名号未登録','子牛'].includes(name) &&
    [record.animalName, record.targetName, record.calfName, record.target].map(clean).includes(name));
}

export function assertUnconfirmedSoldDeletion(calf: SoldCalfViewRow, related: Record<SoldDeletionStore, readonly RelatedRecord[]>) {
  assertUnconfirmedSoldCorrection(calf, related.sales as readonly SoldCalfViewSale[]);
  if (clean(calf.calvingId) || soldDeletionStores.some(store => related[store].some(record => hasCalfDeletionReference(calf, store, record)))) {
    throw new Error('関連する分娩・診療・販売・経費などの記録があるため削除できません。在籍復帰または関連履歴の確認をしてください。');
  }
}

export function assertCalfCorrectionIdentity(current: SoldCalfViewRow, expected: SoldCalfViewRow) {
  const keys = ['id', 'calfNumber', 'birthday', 'calvingId', 'name', 'identificationNumber'] as const;
  if (keys.some(key => clean(current[key]) !== clean(expected[key]))) {
    throw new Error('対象の子牛が変更されました。画面を開き直してください。');
  }
}
