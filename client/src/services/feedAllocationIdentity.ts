/**
 * Legacy allocation IDs are sender-local IndexedDB keys. Do not use them
 * alone to assign cloud-sourced feed costs. This resolver is read-only and
 * never mutates an allocation or a historical sale snapshot.
 */
export type FeedIdentityAnimal = {
  id: string | number;
  [key: string]: unknown;
};
type Allocation = { animalType: 'calf' | 'cattle'; animalId: string; earTag: string; animalName: string; allocatedCost: number; };
type FeedRow = {
  transactionType: string;
  transactionDate: string;
  costing?: { allocations: readonly Allocation[]; valuationIssue?: string };
  deletedAt?: string;
};
const text = (v: unknown) => String(v ?? '').trim();
const date = (v: unknown) => text(v).slice(0, 10);
const validDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v));
function tags(row: FeedIdentityAnimal) {
  return [row.earTag, row.calfNumber, row.temporaryCalfNumber, row.identificationNumber].map(text).filter(Boolean);
}
export class FeedIdentityUnconfirmedError extends Error {
  constructor() {
    super('飼料費の個体照合が未確定です。耳標・名号・出庫記録を確認してください。確定原価は変更しません。');
    this.name = 'FeedIdentityUnconfirmedError';
  }
}
export class FeedCostUnconfirmedError extends FeedIdentityUnconfirmedError {
  constructor() {
    super();
    this.name = 'FeedCostUnconfirmedError';
    this.message = '飼料原価が未確定です。在庫・入出庫記録を確認してください。確定原価は変更しません。';
  }
}
const error = () => new FeedIdentityUnconfirmedError();

export function sumPortableFeedCosts(
  records: readonly FeedRow[], animals: readonly FeedIdentityAnimal[],
  kind: 'calf' | 'cattle', targetId: string, expectedTag = '',
): number {
  const requested = animals.filter(row => text(row.id) === text(targetId));
  if (requested.length !== 1 || requested[0].deletedAt) throw error();
  const target = requested[0];
  if (text(expectedTag) && !tags(target).includes(text(expectedTag))) throw error();
  let total = 0;
  for (const record of records) {
    if (record.deletedAt || record.transactionType !== '出庫' || !record.costing) continue;
    let matchedTarget = false;
    for (const item of record.costing.allocations) {
      if (item.animalType !== kind) continue;
      const cost = Number(item.allocatedCost);
      if (!Number.isFinite(cost)) throw error();
      if (cost === 0 && !record.costing.valuationIssue) continue;
      const tag = text(item.earTag);
      const name = text(item.animalName);
      const candidates = animals.filter(row => tag && tags(row).includes(tag));
      const candidate = candidates.length === 1 ? candidates[0] : undefined;
      const birth = candidate && date(candidate.birthday || candidate.birthDate);
      const when = date(record.transactionDate);
      // Full official identifiers or an explicit calving-derived temporary ID
      // can be matched without a name. Short tags require corroborating name.
      const strongTag = /^\d{10}$/.test(tag) ||
        Boolean(candidate && text(candidate.calvingId) && tag === 'TEMP-' + text(candidate.calvingId));
      const nameMatches = candidate && (name ? name === text(candidate.name) : strongTag);
      if (candidate && !candidate.deletedAt && nameMatches && birth && validDate(birth) &&
          validDate(when) && birth <= when) {
        if (candidate === target) {
          if (matchedTarget) throw error();
          matchedTarget = true;
          if (record.costing.valuationIssue) throw new FeedCostUnconfirmedError();
          total += cost;
        }
        continue;
      }
      // With an absent tag, the cost has no portable identity. With a
      // conflicting tag or duplicate candidates, only the potentially affected
      // animal's result is blocked; do not silently substitute a zero total.
      if (!tag || tags(target).includes(tag) || (name && name === text(target.name)) || text(item.animalId) === text(targetId)) throw error();
    }
  }
  return total;
}
