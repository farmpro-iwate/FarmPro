import { describe, expect, it } from 'vitest';
import { readSaleCostSnapshotForList } from './saleCostSnapshot';
import { emptySaleInput, type SaleRecord } from './salesApi';

const sale = (fields: Partial<SaleRecord> = {}): SaleRecord => ({
  ...emptySaleInput,
  id: 'sale-test',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  status: '販売済み',
  targetType: '子牛',
  targetNumber: '5755',
  salePrice: '100000',
  ...fields,
});

describe('sales list historical cost snapshot is read only', () => {
  it('shows recorded zero production cost and recorded profit without altering the record', () => {
    const record = sale({ productionCostSnapshot: 0, profitSnapshot: 100000 });
    const before = JSON.stringify(record);
    expect(readSaleCostSnapshotForList(record)).toMatchObject({ productionCost: 0, profit: 100000 });
    expect(JSON.stringify(record)).toBe(before);
  });

  it('does not invent a cost or profit when snapshots are missing', () => {
    const record = sale({ calfId: '14' });
    expect(readSaleCostSnapshotForList(record)).toBeNull();
    expect(record.productionCostSnapshot).toBeUndefined();
  });

  it('does not infer profit from partial historical snapshot', () => {
    const record = sale({ productionCostSnapshot: 1200 });
    expect(readSaleCostSnapshotForList(record)).toBeNull();
  });
});
