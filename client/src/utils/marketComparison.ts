import { analysisDate, offspringComparisonSex, type AnalysisOffspring } from './maternalAnalysis';

export const MARKET_REFERENCE_PREFIX = 'maternal-market-average:v1:';
export type MarketSex = '雄' | '去勢' | '雌';
export type MarketTaxBasis = '税込' | '税抜';
export type MarketGroupKey = { market: string; date: string; sex: MarketSex };
export type MarketBenchmarkInput = MarketGroupKey & {
  /** Same-sex reference; all-market average can be entered separately as context. */
  averageYen: number | null; overallAverageYen?: number | null; taxBasis: MarketTaxBasis | null; source?: string; confirmedSaleKeys: string[];
  averageWeightKg?: number | null; overallAverageWeightKg?: number | null;
};
export type MarketBenchmark = MarketBenchmarkInput & {
  id: string; farmId: string; revision: number; createdAt?: string; updatedAt?: string;
};
export type MarketSale = { fingerprint: string; child: AnalysisOffspring; price: number };
export type MarketGroup = MarketGroupKey & { id: string; sales: MarketSale[] };

const isSex = (value: unknown): value is MarketSex => value === '雄' || value === '去勢' || value === '雌';
const positiveYen = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const positiveKg = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const saleYen = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export function normalizeMarketName(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
}
export function marketGroupId(group: MarketGroupKey): string {
  return MARKET_REFERENCE_PREFIX + JSON.stringify([group.date, normalizeMarketName(group.market), group.sex]);
}

function confirmedSaleGroup(key: string): MarketGroupKey | null {
  try {
    const row = JSON.parse(key);
    if (!Array.isArray(row) || row.length !== 8 ||
        !row.slice(0, 7).every(s => typeof s === 'string') ||
        !row[0] || !row[1] || !row[2] || !row[3] || analysisDate(row[3]) !== row[3] ||
        analysisDate(row[4]) !== row[4] || row[4] < row[3] ||
        !row[5] || normalizeMarketName(row[5]) !== row[5] || !isSex(row[6]) || !saleYen(row[7])) return null;
    return { date: row[4], market: row[5], sex: row[6] };
  } catch { return null; }
}
/** No fallback to shipping date, calf sex, similar market names or imported historical prices. */
export function getMarketSale(child: AnalysisOffspring): { group: MarketGroupKey; sale: MarketSale } | null {
  const date = analysisDate(child.saleDate), birthday = analysisDate(child.birthday);
  const market = normalizeMarketName(child.marketName);
  const sex = offspringComparisonSex({ ...child, sex: '' });
  if (child.saleConflict || !child.saleRecordId || !child.key || !child.number ||
      !date || !birthday || date < birthday || !market || market.length > 200 ||
      !isSex(sex) || offspringComparisonSex(child) !== sex || !saleYen(child.price)) return null;
  const group = { date, market, sex };
  // Confirmations apply to the exact sale/amount/date/market/sex; editing one field
  // invalidates the old comparison instead of silently reusing its tax confirmation.
  const fingerprint = JSON.stringify([child.saleRecordId, child.key, child.number, birthday, date, market, sex, child.price]);
  return { group, sale: { fingerprint, child, price: child.price } };
}
export function buildMarketGroups(children: readonly AnalysisOffspring[]): MarketGroup[] {
  const eligible = children.flatMap(child => { const sale = getMarketSale(child); return sale ? [sale] : []; });
  const counts = new Map<string, number>();
  for (const item of eligible) {
    const id = item.sale.child.saleRecordId!;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const groups = new Map<string, MarketGroup>();
  for (const { group, sale } of eligible) {
    if (counts.get(sale.child.saleRecordId!) !== 1) continue;
    const id = marketGroupId(group);
    const existing = groups.get(id) || { ...group, id, sales: [] };
    existing.sales.push(sale);
    groups.set(id, existing);
  }
  return [...groups.values()].sort((a, b) => b.date.localeCompare(a.date) || a.market.localeCompare(b.market, 'ja') || a.sex.localeCompare(b.sex, 'ja'));
}
export function validateMarketBenchmarkInput(raw: unknown): raw is MarketBenchmarkInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as MarketBenchmarkInput;
  if (typeof r.market !== 'string' || !r.market || r.market.length > 200 || normalizeMarketName(r.market) !== r.market ||
      typeof r.date !== 'string' || !r.date || analysisDate(r.date) !== r.date ||
      !isSex(r.sex) || (r.averageYen !== null && !positiveYen(r.averageYen)) ||
      (r.overallAverageYen !== undefined && r.overallAverageYen !== null && !positiveYen(r.overallAverageYen)) ||
      (r.averageWeightKg != null && !positiveKg(r.averageWeightKg)) ||
      (r.overallAverageWeightKg != null && !positiveKg(r.overallAverageWeightKg)) ||
      (!positiveYen(r.averageYen) && !positiveYen(r.overallAverageYen) && !positiveKg(r.averageWeightKg) && !positiveKg(r.overallAverageWeightKg)) ||
      (r.taxBasis !== '税込' && r.taxBasis !== '税抜' && r.taxBasis !== null) ||
      ((positiveYen(r.averageYen) || positiveYen(r.overallAverageYen)) && r.taxBasis === null) ||
      (r.source !== undefined && (typeof r.source !== 'string' || r.source.length > 200)) ||
      !Array.isArray(r.confirmedSaleKeys) || r.confirmedSaleKeys.length > 2000 ||
      new Set(r.confirmedSaleKeys).size !== r.confirmedSaleKeys.length) return false;
  if (r.taxBasis === null && r.confirmedSaleKeys.length) return false;
  return r.confirmedSaleKeys.every(key => {
    if (typeof key !== 'string' || key.length > 1600) return false;
    const group = confirmedSaleGroup(key);
    return group !== null && marketGroupId(group) === marketGroupId(r);
  });
}
export function validateMarketBenchmark(raw: unknown): raw is MarketBenchmark {
  if (!validateMarketBenchmarkInput(raw)) return false;
  const r = raw as MarketBenchmark;
  return r.id === marketGroupId(r) && typeof r.farmId === 'string' && Boolean(r.farmId.trim()) &&
    Number.isSafeInteger(r.revision) && r.revision >= 1;
}
export type MarketValueComparison = {
  averageYen: number; difference: number; ratio: number; source: string; taxBasis: MarketTaxBasis;
};
export type MarketComparison =
  | { status: 'compared'; sameSex: MarketValueComparison; overall?: MarketValueComparison; overallConflict: boolean }
  | { status: 'overall-only'; overall?: MarketValueComparison; overallConflict: boolean }
  | { status: 'missing-sale' | 'missing-reference' | 'unconfirmed' | 'conflicting-reference' };

function valueComparison(price: number, average: number, reference: MarketBenchmark, taxBasis: MarketTaxBasis): MarketValueComparison {
  return { averageYen: average, difference: price - average, ratio: price / average * 100,
    source: reference.source ?? '', taxBasis };
}
/** Use only one exact valid group, with explicit confirmation of the current sale and matching tax basis. */
export function compareMarketSale(child: AnalysisOffspring, references: readonly MarketBenchmark[]): MarketComparison {
  const eligible = getMarketSale(child);
  if (!eligible) return { status: 'missing-sale' };
  const matches = references.filter(r => r.id === marketGroupId(eligible.group));
  if (!matches.length) return { status: 'missing-reference' };
  if (matches.length !== 1 || !validateMarketBenchmark(matches[0])) return { status: 'conflicting-reference' };
  const reference = matches[0];
  if (!reference.taxBasis) return { status: 'missing-reference' };
  if (!reference.confirmedSaleKeys.includes(eligible.sale.fingerprint)) return { status: 'unconfirmed' };
  // The all-market average is context, never a substitute for the sex-specific reference.
  // If another sex group reports a contradictory overall average in the same tax basis,
  // refuse the overall value instead of choosing one.
  const overallCandidates = references.filter(r => validateMarketBenchmark(r) &&
    r.farmId === reference.farmId && r.date === reference.date && r.market === reference.market &&
    r.taxBasis === reference.taxBasis && positiveYen(r.overallAverageYen));
  const values = new Set(overallCandidates.map(r => r.overallAverageYen));
  const overallConflict = values.size > 1;
  const candidate = values.size === 1 ? (overallCandidates.find(r => r.id === reference.id) || overallCandidates[0]) : undefined;
  const overall = candidate && positiveYen(candidate.overallAverageYen) ? valueComparison(eligible.sale.price, candidate.overallAverageYen, candidate, reference.taxBasis) : undefined;
  return positiveYen(reference.averageYen)
    ? { status: 'compared', sameSex: valueComparison(eligible.sale.price, reference.averageYen, reference, reference.taxBasis), overall, overallConflict }
    : { status: 'overall-only', overall, overallConflict };
}
function summarizePairs(pairs: MarketValueComparison[]) {
  const count = pairs.length;
  const byTaxBasis = (['税込', '税抜'] as const).flatMap(taxBasis => {
    const same = pairs.filter(p => p.taxBasis === taxBasis);
    if (!same.length) return [];
    const totalDifference = same.reduce((sum, p) => sum + p.difference, 0);
    return [{ taxBasis, count: same.length, totalDifference, averageDifference: totalDifference / same.length }];
  });
  // Yen amounts of different tax bases are not silently combined. Ratios are dimensionless.
  return {
    count, byTaxBasis, totalDifference: byTaxBasis.length === 1 ? byTaxBasis[0].totalDifference : null,
    averageDifference: byTaxBasis.length === 1 ? byTaxBasis[0].averageDifference : null,
    averageRatio: count ? pairs.reduce((sum, p) => sum + p.ratio, 0) / count : null,
  };
}
export function summarizeMarketComparison(children: readonly AnalysisOffspring[], references: readonly MarketBenchmark[]) {
  const groups = buildMarketGroups(children);
  const results = groups.flatMap(group => group.sales.map(({ child }) => compareMarketSale(child, references)));
  const sameSex = results.flatMap(r => r.status === 'compared' ? [r.sameSex] : []);
  const overall = results.flatMap(r => (r.status === 'compared' || r.status === 'overall-only') && r.overall ? [r.overall] : []);
  return { ...summarizePairs(sameSex), overall: summarizePairs(overall) };
}

export type MarketWeightValue = { averageKg: number; difference: number | null; ratio: number | null };
/** Weight comparisons use the same verified sale identity, not a price confirmation or tax basis. */
export function compareMarketWeight(child: AnalysisOffspring, references: readonly MarketBenchmark[]): {
  sameSex?: MarketWeightValue; overall?: MarketWeightValue; overallConflict?: boolean
} {
  const eligible = getMarketSale(child);
  if (!eligible) return {};
  const matches = references.filter(r => r.id === marketGroupId(eligible.group));
  if (matches.length !== 1 || !validateMarketBenchmark(matches[0])) return {};
  const reference = matches[0];
  const pair = (average: number): MarketWeightValue => ({
    averageKg: average, difference: positiveKg(child.weight) ? child.weight - average : null,
    ratio: positiveKg(child.weight) ? child.weight / average * 100 : null
  });
  const overall = new Set(references.filter(r => validateMarketBenchmark(r) &&
    r.farmId === reference.farmId && r.date === reference.date && r.market === reference.market &&
    positiveKg(r.overallAverageWeightKg)).map(r => r.overallAverageWeightKg as number));
  return {
    sameSex: positiveKg(reference.averageWeightKg) ? pair(reference.averageWeightKg) : undefined,
    overall: overall.size === 1 ? pair([...overall][0]) : undefined,
    overallConflict: overall.size > 1
  };
}
export function summarizeMarketWeight(children: readonly AnalysisOffspring[], references: readonly MarketBenchmark[]) {
  const rows = buildMarketGroups(children).flatMap(group => group.sales.map(({ child }) => compareMarketWeight(child, references)));
  const summarize = (values: (MarketWeightValue | undefined)[]) => {
    const pairs = values.filter((v): v is MarketWeightValue & { difference: number; ratio: number } => v?.difference != null && v.ratio != null);
    return { count: pairs.length, averageDifference: pairs.length ? pairs.reduce((sum, p) => sum + p.difference, 0) / pairs.length : null };
  };
  return { sameSex: summarize(rows.map(r => r.sameSex)), overall: summarize(rows.map(r => r.overall)) };
}
