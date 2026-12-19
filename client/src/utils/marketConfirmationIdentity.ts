import { analysisDate, type AnalysisRecord } from './maternalAnalysis';
import { buildMarketGroups, marketGroupId, normalizeMarketName, validateMarketBenchmark,
  type MarketBenchmark, type MarketGroup, type MarketSale, type MarketTaxBasis } from './marketComparison';

/** A portable candidate contains no local calf/cattle key. It binds a user
 * confirmation to the exact completed sale and the reference prices/tax basis.
 * This module is deliberately read-only; publication/revocation is handled by a separate
 * versioned server protocol and explicit selection. */
export type PortableMarketConfirmation = {
  version: 1; saleSyncId: string; targetNumber: string; birthday: string;
  date: string; market: string; sex: '雄' | '去勢' | '雌'; price: number;
  taxBasis: MarketTaxBasis; averageYen: number | null; overallAverageYen: number | null;
};
const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
function completedPrice(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number' || text(v) === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function makeCandidate(group: MarketGroup, sale: MarketSale, reference: MarketBenchmark,
  sales: readonly AnalysisRecord[]): PortableMarketConfirmation | null {
  if (!validateMarketBenchmark(reference) || reference.id !== marketGroupId(group) || !reference.taxBasis ||
      reference.averageYen === null && (reference.overallAverageYen ?? null) === null) return null;
  const child = sale.child;
  const candidates = sales.filter(r => text(r.id) === child.saleRecordId);
  if (candidates.length !== 1) return null;
  const row = candidates[0], syncId = typeof row.syncRecordId === 'string' ? row.syncRecordId : '';
  if (!child.number || child.number.length > 128 || child.number.trim() !== child.number || !syncId || syncId.trim() !== syncId || syncId.length > 300 ||
      sales.filter(r => r.syncRecordId === syncId).length !== 1 ||
      row.deletedAt || row.status !== '販売済み' || row.targetType !== '子牛' ||
      text(row.targetNumber) !== child.number || analysisDate(row.birthday) !== child.birthday ||
      analysisDate(row.saleDate) !== group.date || normalizeMarketName(row.marketName) !== group.market ||
      text(row.sex) !== group.sex || completedPrice(row.salePrice) !== sale.price) return null;
  return {version:1,saleSyncId:syncId,targetNumber:child.number,birthday:child.birthday,date:group.date,
    market:group.market,sex:group.sex,price:sale.price,taxBasis:reference.taxBasis,
    averageYen:reference.averageYen,overallAverageYen:reference.overallAverageYen??null};
}
export function planPortableMarketConfirmations(children: Parameters<typeof buildMarketGroups>[0],
  references: readonly MarketBenchmark[], sales: readonly AnalysisRecord[]): PortableMarketConfirmation[] {
  const proofs: PortableMarketConfirmation[] = [];
  for (const group of buildMarketGroups(children)) {
    const matching = references.filter(r => r.id === group.id);
    if (matching.length !== 1 || !validateMarketBenchmark(matching[0])) continue;
    const reference = matching[0];
    for (const sale of group.sales) {
      if (!reference.confirmedSaleKeys.includes(sale.fingerprint)) continue;
      const proof = makeCandidate(group, sale, reference, sales);
      if (proof) proofs.push(proof);
    }
  }
  return proofs;
}
/** Resolve a validated remote candidate to a local current sale fingerprint.
 * No union, persistence, automatic confirmation or local ID copying happens here. */
export function resolvePortableMarketConfirmation(proof: unknown,
  children: Parameters<typeof buildMarketGroups>[0], references: readonly MarketBenchmark[],
  sales: readonly AnalysisRecord[]): string | null {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return null;
  const proofRecord = proof as Record<string, unknown>;
  const matches: string[] = [];
  for (const group of buildMarketGroups(children)) {
    const refs = references.filter(r => r.id === group.id);
    if (refs.length !== 1) continue;
    for (const sale of group.sales) {
      const candidate = makeCandidate(group,sale,refs[0],sales);
      if (candidate && Object.keys(proofRecord).length === Object.keys(candidate).length &&
          Object.entries(candidate).every(([key,value]) => proofRecord[key] === value)) matches.push(sale.fingerprint);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}
