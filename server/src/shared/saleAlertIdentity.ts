// Shared read-only sale identity and one-to-one completed shipping classification.
export type SaleAlertRecord = {
  id: string; targetType?: string; targetNumber?: string; birthday?: string;
  calfId?: string; cattleId?: string; targetAnimalUid?: string;
  targetAnimalSyncId?: string; targetAnimalKind?: string;
  status?: string; shippingPlanDate?: string; shippingDate?: string; saleDate?: string; salePrice?: string;
};
type SaleAnimalIdentity = Omit<SaleAlertRecord, 'id'>;
const saleLinkKeys = ['targetAnimalUid', 'targetAnimalSyncId', 'targetAnimalKind'] as const;
const hasLink = (row: SaleAnimalIdentity) => saleLinkKeys.some(key => row[key] !== undefined);
const clean = (value: unknown) => String(value ?? '').trim();

/** Keep the existing conservative identity comparison; never match names. */
export function isSameSaleAnimal(a: SaleAnimalIdentity, b: SaleAnimalIdentity) {
  if (a.targetType !== b.targetType) return false;
  if (hasLink(a) && hasLink(b)) return saleLinkKeys.every(key => a[key] === b[key]);
  const numberA = clean(a.targetNumber);
  const numberB = clean(b.targetNumber);
  if (!numberA || !numberB || numberA !== numberB) return false;
  const birthA = clean(a.birthday).slice(0, 10);
  const birthB = clean(b.birthday).slice(0, 10);
  return !birthA || !birthB || birthA === birthB;
}
export function findPlannedSoldPairs<T extends SaleAlertRecord>(rows: T[]) {
  return rows.filter(row => row.status === '出荷予定').flatMap(planned => rows
    .filter(sold => sold.id !== planned.id && sold.status === '販売済み' && isSameSaleAnimal(planned, sold))
    .map(sold => ({ planned, sold })));
}
export function findSupersededShippingPairs<T extends SaleAlertRecord>(rows: T[]): { planned: T; sold: T }[] {
  const planned = rows.filter(row => row.targetType === '子牛' && row.status === '出荷予定');
  const sold = rows.filter(row => row.targetType === '子牛' && row.status === '販売済み');
  return planned.flatMap(plan => {
    if (!plan.shippingPlanDate || plan.saleDate || plan.shippingDate || plan.salePrice) return [];
    const matches = sold.filter(sale =>
      Boolean(sale.saleDate && sale.salePrice && sale.saleDate === plan.shippingPlanDate) &&
      isSameSaleAnimal(plan, sale) &&
      Boolean(plan.targetNumber && sale.targetNumber && plan.targetNumber.trim() === sale.targetNumber.trim()) &&
      Boolean(plan.birthday && sale.birthday && plan.birthday.slice(0, 10) === sale.birthday.slice(0, 10)) &&
      !(plan.calfId && sale.calfId && String(plan.calfId) !== String(sale.calfId))
    );
    if (matches.length !== 1) return [];
    const otherPlans = planned.filter(other => other.id !== plan.id &&
      other.shippingPlanDate === plan.shippingPlanDate && isSameSaleAnimal(other, matches[0]));
    return otherPlans.length === 0 ? [{ planned: plan, sold: matches[0] }] : [];
  });
}
export function findSupersededShippingPlans<T extends SaleAlertRecord>(rows: T[]): T[] {
  return findSupersededShippingPairs(rows).map(pair => pair.planned);
}
