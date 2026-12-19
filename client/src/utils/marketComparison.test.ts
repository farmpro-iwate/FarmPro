import { describe, expect, it } from 'vitest';
import type { AnalysisOffspring } from './maternalAnalysis';
import { buildMarketGroups, compareMarketSale, compareMarketWeight, summarizeMarketWeight, getMarketSale, marketGroupId, summarizeMarketComparison,
  validateMarketBenchmarkInput, type MarketBenchmark, type MarketTaxBasis } from './marketComparison';

function child(extra: Partial<AnalysisOffspring> = {}): AnalysisOffspring {
  return { key: 'calf:1', number: '0123', name: '検証子牛', birthday: '2025-01-01',
    sex: '雄', sire: '', birthMother: 'mother1', geneticMother: 'mother1', et: false, sources: ['出荷販売'],
    shippingDate: '2025-09-30', shippingAge: 272, saleDate: '2025-10-01', price: 800000, weight: 300,
    saleConflict: false, saleRecordId: 'sale-1', marketName: '検証市場', saleSex: '去勢', ...extra };
}
function reference(c: AnalysisOffspring, averageYen: number | null = 750000, taxBasis: MarketTaxBasis = '税込',
  overallAverageYen: number | null = null): MarketBenchmark {
  const eligible = getMarketSale(c)!;
  return { ...eligible.group, id: marketGroupId(eligible.group), farmId: 'farm',
    averageYen, overallAverageYen, taxBasis, source: '検証用資料', confirmedSaleKeys: [eligible.sale.fingerprint], revision: 1 };
}
describe('same-day market comparison', () => {
  it('uses the actual sale day, exact normalized market, confirmed sale sex and recorded price', () => {
    const sale = child();
    const ref = reference(sale, 750000, '税込', 700000);
    expect(compareMarketSale(sale, [ref])).toMatchObject({
      status: 'compared', sameSex: { averageYen: 750000, difference: 50000, ratio: 800000 / 750000 * 100, taxBasis: '税込' },
      overall: { averageYen: 700000, difference: 100000 },
    });
    expect(compareMarketSale({ ...sale, marketName: ' 検証市場 ' }, [ref]).status).toBe('compared');
    for (const changed of [{ saleDate: '2025-10-02' }, { marketName: '別市場' }, { saleSex: '雄' }]) {
      expect(compareMarketSale({ ...sale, ...changed }, [ref]).status).toBe('missing-reference');
    }
    expect(compareMarketSale({ ...sale, price: 810000 }, [ref]).status).toBe('unconfirmed');
    expect(compareMarketSale({ ...sale, saleRecordId: 'different' }, [ref]).status).toBe('unconfirmed');
    expect(compareMarketSale({ ...sale, number: '0124' }, [ref]).status).toBe('unconfirmed');
  });
  it('does not infer a sale from an imported price, shipping date, unknown sex, contradictory sex, duplicated sale or missing price', () => {
    const sale = child(), ref = reference(sale);
    for (const changed of [{ saleRecordId: '' }, { saleDate: '' }, { saleDate: '2025-02-30' }, { saleSex: '' },
      { saleSex: '不明' }, { sex: '雌' }, { marketName: '' }, { price: null }, { saleConflict: true }]) {
      expect(compareMarketSale({ ...sale, ...changed }, [ref]).status).toBe('missing-sale');
    }
    expect(buildMarketGroups([sale, { ...sale, key: 'calf:2' }])).toHaveLength(0);
    expect(summarizeMarketComparison([sale, { ...sale, key: 'calf:2' }], [ref]).count).toBe(0);
  });
  it('never uses all-market average as a same-sex average, and supports overall-only input', () => {
    const sale = child(), ref = reference(sale, null, '税込', 700000);
    expect(compareMarketSale(sale, [ref])).toMatchObject({ status: 'overall-only', overall: { difference: 100000 } });
    const sum = summarizeMarketComparison([sale], [ref]);
    expect(sum).toMatchObject({ count: 0, averageDifference: null, averageRatio: null, overall: { count: 1, averageDifference: 100000 } });
  });
  it('keeps unconfirmed sales out of both means and uses the average of individual ratios', () => {
    const a = child(), b = child({ saleRecordId: 'sale-2', key: 'calf:2', number: '0124', price: 600000, saleDate: '2025-10-02' });
    const no = child({ saleRecordId: 'sale-3', key: 'calf:3', number: '0125', price: 900000 });
    const result = summarizeMarketComparison([a, b, no], [reference(a, 750000), reference(b, 700000)]);
    expect(result.count).toBe(2);
    expect(result.totalDifference).toBe(-50000);
    expect(result.averageDifference).toBe(-25000);
    expect(result.averageRatio).toBeCloseTo((800000 / 750000 * 100 + 600000 / 700000 * 100) / 2);
    expect(compareMarketSale(no, [reference(a)]).status).toBe('unconfirmed');
  });
  it('separates yen amounts with different tax basis while preserving comparable percentages', () => {
    const a = child(), b = child({ saleRecordId: 'sale-2', key: 'calf:2', number: '0124', price: 600000, saleDate: '2025-10-02' });
    const result = summarizeMarketComparison([a, b], [reference(a, 750000, '税込'), reference(b, 700000, '税抜')]);
    expect(result).toMatchObject({ count: 2, totalDifference: null, averageDifference: null,
      byTaxBasis: [{ taxBasis: '税込', totalDifference: 50000 }, { taxBasis: '税抜', totalDifference: -100000 }] });
    expect(result.averageRatio).not.toBeNull();
  });
  it('rejects zero/invalid averages, wrong-day confirmations, duplicate references, and contradictory overall averages', () => {
    const a = child(), b = child({ saleRecordId: 'sale-2', key: 'calf:2', number: '0124', sex: '雌', saleSex: '雌' });
    const ref = reference(a, 750000, '税込', 700000), conflicting = reference(b, 650000, '税込', 710000);
    expect(validateMarketBenchmarkInput({ ...ref, averageYen: 0 })).toBe(false);
    expect(validateMarketBenchmarkInput({ ...ref, averageYen: null, overallAverageYen: null })).toBe(false);
    expect(validateMarketBenchmarkInput({ ...ref, source: '' })).toBe(true);
    const { source: _source, ...withoutSource } = ref;
    expect(validateMarketBenchmarkInput(withoutSource)).toBe(true);
    expect(compareMarketSale(a, [withoutSource]).status).toBe('compared');
    expect(validateMarketBenchmarkInput({ ...ref, source: 123 })).toBe(false);
    expect(validateMarketBenchmarkInput({ ...ref, confirmedSaleKeys: conflicting.confirmedSaleKeys })).toBe(false);
    expect(compareMarketSale(a, [ref, ref]).status).toBe('conflicting-reference');
    expect(compareMarketSale(a, [ref, conflicting])).toMatchObject({ status: 'compared', overallConflict: true });
    expect(summarizeMarketComparison([a, b], [ref, conflicting]).overall.count).toBe(0);
    expect(compareMarketSale({ ...a, price: 0 }, [reference({ ...a, price: 0 })])).toMatchObject({ status: 'compared', sameSex: { difference: -750000, ratio: 0 } });
  });
});

describe('market weight comparison', () => {
  it('accepts weight without price or tax and excludes invalid weights, dates and conflicting records', () => {
    const sale = child();
    const ref = { ...reference(sale), averageYen: null, taxBasis: null, confirmedSaleKeys: [], averageWeightKg: 285.5, overallAverageWeightKg: 290 };
    expect(validateMarketBenchmarkInput(ref)).toBe(true);
    expect(compareMarketWeight(sale, [ref])).toMatchObject({ sameSex: { averageKg: 285.5, difference: 14.5 }, overall: { difference: 10 } });
    expect(compareMarketSale(sale, [ref]).status).toBe('missing-reference');
    expect(compareMarketWeight({ ...sale, weight: null }, [ref]).sameSex?.difference).toBeNull();
    expect(compareMarketWeight({ ...sale, saleDate: '2025-10-02' }, [ref])).toEqual({});
    expect(compareMarketWeight({ ...sale, saleConflict: true }, [ref])).toEqual({});
    expect(summarizeMarketWeight([sale, { ...sale, key: 'duplicate' }], [ref]).sameSex.count).toBe(0);
    expect(summarizeMarketWeight([sale], [ref]).sameSex).toEqual({ count: 1, averageDifference: 14.5 });
    for (const averageWeightKg of [0, -1, NaN, Infinity]) expect(validateMarketBenchmarkInput({ ...ref, averageWeightKg })).toBe(false);
    const other = { ...reference(child({ sex: '雌', saleSex: '雌' })), overallAverageWeightKg: 291 };
    expect(compareMarketWeight(sale, [ref, other])).toMatchObject({ overallConflict: true, overall: undefined });
  });
});
