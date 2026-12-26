import { describe, expect, it, vi } from 'vitest';
import { getSalesList, type SaleRecord } from './salesApi';
import { getReportSummary } from './reportApi';

vi.mock('./salesApi', () => ({ getSalesList: vi.fn() }));
const date = `${new Date().getFullYear()}-03-01`;
const sold = (id: string, fields: Partial<SaleRecord> = {}): SaleRecord => ({
  id, saleDate: date, status: '販売済み', salePrice: '100000', productionCostSnapshot: 40000,
  profitSnapshot: 60000, ...fields,
} as SaleRecord);

describe('management reports follow the current sale list without rewriting historical cost snapshots', () => {
  it('includes only current-year sold records and recomputes the summary after a correction or removal', async () => {
    const first = sold('a');
    const other = sold('b', { saleDate: date.replace('-03-', '-04-'), salePrice: '50000', productionCostSnapshot: 20000, profitSnapshot: 30000 });
    vi.mocked(getSalesList).mockResolvedValue([
      first, other, sold('planned', { status: '出荷予定' }), sold('cancelled', { status: '取消' }),
      sold('old', { saleDate: `${new Date().getFullYear()-1}-03-01` }),
    ]);
    const before = await getReportSummary();
    expect([before.soldCount,before.salesTotal,before.productionCostTotal,before.profitTotal]).toEqual([2,150000,60000,90000]);
    expect(before.monthly.map(m => m.profitTotal)).toEqual([60000,30000]);
    vi.mocked(getSalesList).mockResolvedValue([sold('a', { salePrice:'120000',profitSnapshot:80000 })]);
    const after = await getReportSummary();
    expect([after.soldCount,after.salesTotal,after.productionCostTotal,after.profitTotal]).toEqual([1,120000,40000,80000]);
    expect(after.monthly).toHaveLength(1);
    expect(first.productionCostSnapshot).toBe(40000);
    expect(first.profitSnapshot).toBe(60000);
  });
});
