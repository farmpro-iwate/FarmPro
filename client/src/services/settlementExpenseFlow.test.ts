import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, getRecordById, saveRecordPreservingTimestamps } from '../storage/repository';
import { deleteExpense, getAnimalExpenseTotals, getExpensesList, recordToInput, updateExpense, type ExpenseRecord } from './expensesApi';
import { getCalfProductionCostBreakdown } from './calfProductionCost';
import { getOrCreateSaleCostSnapshot } from './saleCostSnapshot';
import { getMonthlyBalance } from './monthlyBalanceApi';
import { getSalesList, saveSaleCostFields, type SaleRecord } from './salesApi';
import { settlementProfit } from './settlementSellingFees';
import { hasPendingSnapshotWrites } from './snapshotPendingGuard';

const plan = vi.hoisted(() => ({ cloud: true }));
vi.mock('../plans/current-plan', () => ({ getCurrentFarmProPlanId: () => 'standard' }));
vi.mock('../plans/policy', () => ({ getFarmProPlan: () => ({ multiDeviceSync: plan.cloud }) }));
vi.mock('./authClient', () => ({
  getAuthToken: () => 'test-token',
  getStoredAuthUser: () => ({ farmId: 'settlement-expense-flow-test' }),
}));
vi.mock('./feedInventoryApi', () => ({ getAnimalFeedCostTotal: async () => 0 }));
vi.mock('./farmExpenseAllocation', () => ({ getCalfFarmExpenseAllocation: async () => 0 }));
vi.mock('./allFarmExpenseAllocation', () => ({ getAllFarmExpenseAllocation: async () => 0 }));
vi.mock('./cattleFarmExpenseAllocation', () => ({ getCattleFarmExpenseAllocation: async () => 0 }));
vi.mock('./breedingCattleAcquisitionAllocation', () => ({ getBreedingCattleAcquisitionAllocationForCalf: async () => ({ amount: 0 }) }));
vi.mock('./salesApi', () => ({ getSalesList: vi.fn(), updateSale: vi.fn(), saveSaleCostFields: vi.fn(), recordToInput: (record: unknown) => record }));

const sale = {
  id: 'local-sale', syncRecordId: 'sale:shared-sale', status: '販売済み', targetType: '子牛',
  calfId: 'device-two-calf', targetNumber: 'TEST5954', salePrice: '500000', saleDate: '2026-10-27',
  productionCostSnapshot: 200000, profitSnapshot: 300000,
  createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z',
} as SaleRecord;
const production = {
  id: 'expense:production', amount: '200000', category: 'その他', description: '生産費',
  paymentDate: '2026-10-27', target: 'TEST5954', animalType: 'calf', animalId: 'device-one-calf',
  animalEarTag: 'TEST5954', memo: '', createdAt: '2026-10-20T00:00:00.000Z',
  updatedAt: '2026-10-20T00:00:00.000Z', cloudUpdatedAt: '2026-10-20T00:00:00.000Z',
};
const fee = {
  ...production, id: 'settlement:fee-1', amount: '10000', category: '手数料', description: '市場手数料',
  memo: '販売精算 TEST-001', settlementSaleId: sale.syncRecordId, settlementNumber: 'TEST-001',
  settlementExpenseKind: 'created', createdAt: '2026-10-27T00:00:00.000Z',
  updatedAt: '2026-10-27T00:00:00.000Z', cloudUpdatedAt: '2026-10-27T00:00:00.000Z',
};
let cloud: Record<string, unknown>[];

beforeEach(async () => {
  plan.cloud = true;
  for (const store of ['expenses', 'sales', 'calves', 'metadata'] as const) await clearStore(store);
  await saveRecordPreservingTimestamps('sales', { ...sale });
  await saveRecordPreservingTimestamps('calves', { id: 'device-two-calf', calfNumber: 'TEST5954', birthday: '2026-01-01' });
  vi.mocked(getSalesList).mockImplementation(() => getAllRecords<SaleRecord>('sales'));
  vi.mocked(saveSaleCostFields).mockImplementation(async (expected, fields) => {
    const current = await getRecordById<SaleRecord>('sales', expected.id);
    if (!current || current.updatedAt !== expected.updatedAt) throw new Error('Fixture sale revision mismatch');
    await saveRecordPreservingTimestamps('sales', { ...current, ...fields });
  });
  cloud = [{ ...production }, { ...fee }];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(
    JSON.stringify(String(input).includes('/settlement-adjustments') ? [] : cloud),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )));
});

describe('formal settlement -> expense sync -> production cost -> sale/monthly profit', () => {
  it('imports once on another device, excludes new fee from cost and shows 290000 without changing fixed snapshots', async () => {
    const expenses = await getExpensesList({ requireCloudSync: true });
    expect(expenses).toHaveLength(2);
    expect(expenses.find((item) => item.id === fee.id)).toMatchObject({
      settlementSaleId: sale.syncRecordId, settlementExpenseKind: 'created', syncRecordId: fee.id,
    });
    const costs = await getCalfProductionCostBreakdown(sale.calfId!, sale.targetNumber);
    expect(costs.total).toBe(200000);
    expect(costs.includedExpenseIds).toEqual(['expense:production']);
    expect(costs.includedExpenseAmounts).toEqual({ 'expense:production': 200000 });
    expect(settlementProfit(sale, expenses, { productionCost: 200000, profit: 300000 }).profit).toBe(290000);
    const monthly = await getMonthlyBalance();
    expect(monthly.rows[0]).toMatchObject({
      salesProfitAmount: 290000, salesProfitNeedsReview: false,
      expenseTotalAmount: 210000, expenseCount: 2, balanceAmount: 290000,
    });
    expect(await getExpensesList({ requireCloudSync: true })).toHaveLength(2);
    expect(await getRecordById('sales', sale.id)).toEqual(sale);
  });

  it('shows confirmed adjustment separately without changing sale, expense or profit totals', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => new Response(JSON.stringify(
      String(input).includes('/settlement-adjustments')
        ? [{ saleId: 'sale:shared-sale', saleDate: '2026-10-27', paymentDate: '2026-10-28', adjustmentYen: 200 }]
        : cloud,
    ), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const balance = await getMonthlyBalance();
    expect(balance.rows[0]).toMatchObject({
      salesTotalAmount: 500000, expenseTotalAmount: 210000,
      balanceAmount: 290000, settlementAdjustmentAmount: 200,
      adjustedBalanceAmount: 290200, salesProfitAmount: 290000,
    });
    expect(balance.totals).toMatchObject({
      balanceAmount: 290000, settlementAdjustmentAmount: 200, adjustedBalanceAmount: 290200,
    });
    expect(await getRecordById('sales', sale.id)).toEqual(sale);
  });

  it('fails closed on adjustment network failure instead of showing a false cash balance', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => new Response(
      JSON.stringify(String(input).includes('/settlement-adjustments') ? { message: 'unavailable' } : cloud),
      { status: String(input).includes('/settlement-adjustments') ? 503 : 200 },
    ));
    await expect(getMonthlyBalance()).rejects.toThrow('調整額を取得できません');
  });

  it('marks monthly sale profit unverified when a historical cost snapshot is missing', async () => {
    const unsnapshotted = { ...sale, productionCostSnapshot: undefined, profitSnapshot: undefined };
    await saveRecordPreservingTimestamps('sales', unsnapshotted);
    const before = await getRecordById('sales', sale.id);
    const monthly = await getMonthlyBalance();
    expect(monthly.rows[0]).toMatchObject({
      salesTotalAmount: 500000, salesProfitNeedsReview: true,
      salesProfitAmount: 0, expenseTotalAmount: 210000, balanceAmount: 290000,
    });
    expect(monthly.totals.salesProfitNeedsReview).toBe(true);
    expect(await getRecordById('sales', sale.id)).toEqual(before);
  });

  it('records exact expense provenance in a new snapshot so a linked fee is not counted twice', async () => {
    cloud[1] = { ...fee, settlementExpenseKind: 'linked', memo: '以前に登録した市場手数料' };
    const noSnapshot = { ...sale, productionCostSnapshot: undefined, profitSnapshot: undefined };
    await saveRecordPreservingTimestamps('sales', noSnapshot);
    const snapshot = await getOrCreateSaleCostSnapshot(noSnapshot);
    expect(snapshot?.productionCost).toBe(210000);
    expect(snapshot?.breakdown?.includedExpenseIds).toContain(fee.id);
    expect(snapshot?.breakdown?.includedExpenseAmounts?.[fee.id]).toBe(10000);
    const monthly = await getMonthlyBalance();
    expect(monthly.rows[0]).toMatchObject({ salesProfitAmount: 290000, salesProfitNeedsReview: false });
  });

  it('preserves old snapshots and marks profit uncertain when a linked old fee has no cost provenance', async () => {
    cloud[1] = { ...fee, settlementExpenseKind: 'linked', memo: '以前に登録した市場手数料' };
    const monthly = await getMonthlyBalance();
    expect(monthly.rows[0].salesProfitNeedsReview).toBe(true);
    expect(monthly.totals.salesProfitNeedsReview).toBe(true);
    expect(monthly.rows[0].balanceAmount).toBe(290000);
    expect(await getRecordById('sales', sale.id)).toEqual(sale);
  });

  it('never overwrites a local expense when a cloud key maps to an occupied local ID', async () => {
    const existing = { id: 'collision', syncRecordId: 'different-cloud-key', amount: '123' };
    await saveRecordPreservingTimestamps('expenses', existing);
    cloud = [{ ...fee, id: 'expense:collision' }];
    await expect(getExpensesList({ requireCloudSync: true })).rejects.toThrow('同期ID');
    expect(await getRecordById('expenses', 'collision')).toMatchObject(existing);
  });
});

describe('settled expense edit/delete protection', () => {
  it('rejects edits/deletes of recognized settled expenses before any local change', async () => {
    const records = await getExpensesList({ requireCloudSync: true });
    const existing = records.find((record) => record.id === fee.id)!;
    await expect(updateExpense(existing.id, { ...recordToInput(existing), amount: '999' })).rejects.toThrow('精算確定済み');
    await expect(deleteExpense(existing.id)).rejects.toThrow('精算確定済み');
    expect(await getRecordById('expenses', existing.id)).toEqual(existing);
  });

  it('preserves a stale device record when the server rejects a newly finalized fee', async () => {
    const existing = { ...production, id: 'production', syncRecordId: production.id, cloudSyncPending: true } as unknown as ExpenseRecord;
    await saveRecordPreservingTimestamps('expenses', existing);
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({
      code: 'SETTLEMENT_EXPENSE_IMMUTABLE', message: '精算確定済みの経費は変更できません',
    }), { status: 409 }));
    await expect(updateExpense(existing.id, { ...recordToInput(existing), amount: '999' })).rejects.toThrow('精算確定済み');
    await expect(deleteExpense(existing.id)).rejects.toThrow('精算確定済み');
    expect(await getRecordById('expenses', existing.id)).toEqual(existing);
  });

  it('retains existing Free local editing behavior for never-synced expenses', async () => {
    plan.cloud = false;
    const { cloudUpdatedAt: _revision, ...localOnly } = production;
    const existing = { ...localOnly, id: 'production' } as unknown as ExpenseRecord;
    await saveRecordPreservingTimestamps('expenses', existing);
    const updated = await updateExpense(existing.id, { ...recordToInput(existing), amount: '999' });
    expect(updated.amount).toBe('999');
    expect(fetch).not.toHaveBeenCalled();
    await deleteExpense(existing.id);
    expect(await getRecordById('expenses', existing.id)).toBeUndefined();
  });

  it('retains Free local deletion of a previously synced expense and requires explicit cloud confirmation', async () => {
    plan.cloud = false;
    const existing = { ...production, id: 'production' } as unknown as ExpenseRecord;
    await saveRecordPreservingTimestamps('expenses', existing);
    const updated = await updateExpense(existing.id, { ...recordToInput(existing), amount: '999' });
    expect(updated.amount).toBe('999');
    expect(fetch).not.toHaveBeenCalled();
    await deleteExpense(existing.id);
    expect(await getRecordById('expenses', existing.id)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(await getAllRecords('metadata')).toEqual([expect.objectContaining({ expenseSyncDeletePending: true })]);
    expect(hasPendingSnapshotWrites({ metadata: await getAllRecords('metadata') } as any)).toBe(true);

    plan.cloud = true;
    const pending: ExpenseRecord[] = [];
    expect(await getExpensesList({ onPendingDeletion: rows => pending.push(...rows) })).toEqual([]);
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(existing.id);
    await expect(getExpensesList({ requireCloudSync: true })).rejects.toThrow('クラウドで未確認');
    expect(fetch).not.toHaveBeenCalled();

    const requests: Array<{ method: string; revision: string | null }> = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      const method = init?.method ?? 'GET';
      requests.push({ method, revision: new Headers(init?.headers).get('If-Match') });
      if (method === 'DELETE') {
        cloud[0] = { ...cloud[0], deletedAt: '2026-12-01T00:00:00.000Z', cloudUpdatedAt: '2026-12-01T00:00:00.000Z' };
        return new Response(null, { status: 204 });
      }
      return Response.json(cloud);
    });
    await expect(deleteExpense(existing.id)).rejects.toThrow('明示的に確認');
    expect(requests).toEqual([]);
    await deleteExpense(existing.id, { confirmPendingCloudDeletion: true });
    expect(requests).toEqual([{ method: 'GET', revision: null }, { method: 'DELETE', revision: JSON.stringify(production.cloudUpdatedAt) }]);
    expect(await getAllRecords('metadata')).toEqual([]);
    const rows = await getExpensesList({ requireCloudSync: true });
    expect(rows.map(row => row.id)).not.toContain(existing.id);
    expect(rows.map(row => row.id)).not.toContain(production.id);
  });

  it.each(['changed', 'settled'] as const)('holds explicit cloud deletion when the remote expense was %s', async change => {
    plan.cloud = false;
    const existing = { ...production, id: 'production', syncRecordId: production.id } as unknown as ExpenseRecord;
    await saveRecordPreservingTimestamps('expenses', existing);
    await deleteExpense(existing.id);
    plan.cloud = true;
    const markerBefore = await getAllRecords('metadata');
    cloud[0] = { ...cloud[0], ...(change === 'settled' ? { settlementSaleId: sale.syncRecordId } : { cloudUpdatedAt: '2026-12-02T00:00:00.000Z' }) };
    await expect(deleteExpense(existing.id, { confirmPendingCloudDeletion: true })).rejects.toThrow('クラウドの経費が変更または精算');
    expect(await getAllRecords('metadata')).toEqual(markerBefore);
    expect(await getAllRecords('expenses')).toEqual([]);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls[0][1]?.method ?? 'GET').toBe('GET');
  });
  it('preserves the receipt after a lost deletion acknowledgement and accepts a confirmed tombstone on explicit retry', async () => {
    plan.cloud = false;
    const existing = { ...production, id: 'production', syncRecordId: production.id } as unknown as ExpenseRecord;
    await saveRecordPreservingTimestamps('expenses', existing);
    await deleteExpense(existing.id);
    plan.cloud = true;
    let deletes = 0;
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      if (init?.method === 'DELETE') {
        deletes += 1;
        cloud[0] = { ...cloud[0], deletedAt: '2026-12-01T00:00:00.000Z', cloudUpdatedAt: '2026-12-01T00:00:00.000Z' };
        throw new TypeError('fixture: lost DELETE acknowledgement');
      }
      return Response.json(cloud);
    });
    await expect(deleteExpense(existing.id, { confirmPendingCloudDeletion: true })).rejects.toThrow('lost DELETE');
    expect(await getAllRecords('metadata')).toEqual([expect.objectContaining({ expenseSyncDeletePending: true })]);
    expect(await getAllRecords('expenses')).toEqual([]);
    await deleteExpense(existing.id, { confirmPendingCloudDeletion: true });
    expect(deletes).toBe(1);
    expect(await getAllRecords('metadata')).toEqual([]);
  });

});
