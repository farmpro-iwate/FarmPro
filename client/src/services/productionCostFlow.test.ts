import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getAllRecords,
  getRecordById,
  saveRecordPreservingTimestamps,
} from '../storage/repository';
import { buildFeedCostingSnapshot } from './feedCostingSnapshot';
import { getAnimalFeedCostTotal } from './feedInventoryApi';
import { getCalfProductionCostBreakdown } from './calfProductionCost';
import { getOrCreateSaleCostSnapshot, refreshSaleProfitFromFixedCost } from './saleCostSnapshot';
import { FeedIdentityUnconfirmedError } from './feedAllocationIdentity';
import { getRetainedCalfProductionCost } from './cattleAcquisitionCost';
import { getMonthlyBalance } from './monthlyBalanceApi';
import { getFeedAllocationTargets } from './feedAllocationTargets';
import { getSalesList, recordToInput, saveSaleCostFields, updateSale } from './salesApi';
import { getAnimalExpenseTotals, getExpensesList } from './expensesApi';
import { getCalfFarmExpenseAllocation } from './farmExpenseAllocation';
import { getAllFarmExpenseAllocation } from './allFarmExpenseAllocation';
import { getBreedingCattleAcquisitionAllocationForCalf } from './breedingCattleAcquisitionAllocation';

vi.mock('../storage/repository', () => ({
  getAllRecords: vi.fn(),
  getRecordById: vi.fn(),
  saveRecord: vi.fn(),
  saveRecordPreservingTimestamps: vi.fn(),
  deleteRecord: vi.fn(),
}));

vi.mock('../plans/current-plan', () => ({
  getCurrentFarmProPlanId: () => 'free',
}));

vi.mock('../plans/policy', () => ({
  getFarmProPlan: () => ({ multiDeviceSync: false }),
}));

vi.mock('./feedAllocationTargets', () => ({
  getFeedAllocationTargets: vi.fn(),
}));

vi.mock('./expensesApi', () => ({
  getAnimalExpenseTotals: vi.fn(),
  getExpensesList: vi.fn(),
}));

vi.mock('./farmExpenseAllocation', () => ({
  getCalfFarmExpenseAllocation: vi.fn(),
}));

vi.mock('./allFarmExpenseAllocation', () => ({
  getAllFarmExpenseAllocation: vi.fn(),
}));

vi.mock('./breedingCattleAcquisitionAllocation', () => ({
  getBreedingCattleAcquisitionAllocationForCalf: vi.fn(),
}));

vi.mock('./salesApi', () => ({
  getSalesList: vi.fn(),
  recordToInput: vi.fn(),
  updateSale: vi.fn(),
  saveSaleCostFields: vi.fn(),
}));

type AnyRecord = Record<string, any>;

describe('飼料原価から販売利益・月別収支までの連動', () => {
  const stores: Record<string, AnyRecord[]> = {
    feedInventory: [],
    calves: [],
    sales: [],
    expenses: [],
  };

  beforeEach(() => {
    for (const key of Object.keys(stores)) stores[key] = [];

    vi.mocked(getAllRecords).mockImplementation(async (storeName: any) => {
      return [...(stores[String(storeName)] ?? [])] as any;
    });

    vi.mocked(getRecordById).mockImplementation(async (storeName: any, id: any) => {
      return (stores[String(storeName)] ?? []).find((item) => String(item.id) === String(id)) as any;
    });

    vi.mocked(saveRecordPreservingTimestamps).mockImplementation(async (storeName: any, record: any) => {
      const key = String(storeName);
      const rows = stores[key] ?? (stores[key] = []);
      const index = rows.findIndex((item) => String(item.id) === String(record.id));
      const saved = {
        ...record,
        createdAt: record.createdAt ?? '2026-09-01T00:00:00.000Z',
        updatedAt: record.updatedAt ?? '2026-09-01T00:00:00.000Z',
      };
      if (index >= 0) rows[index] = saved;
      else rows.push(saved);
      return saved as any;
    });

    vi.mocked(saveSaleCostFields).mockImplementation(async (expected, fields) => {
      const current = await getRecordById('sales', expected.id);
      if (!current || current.updatedAt !== expected.updatedAt) throw new Error('Fixture sale revision mismatch');
      await saveRecordPreservingTimestamps('sales', { ...current, ...fields });
    });

    vi.mocked(getFeedAllocationTargets).mockResolvedValue([
      {
        animalType: 'calf',
        animalId: 'calf-1',
        earTag: '1001',
        animalName: 'テスト子牛',
        weight: 1,
      },
    ] as any);

    vi.mocked(getAnimalExpenseTotals).mockResolvedValue({
      medical: 0,
      breeding: 0,
      other: 0,
    } as any);
    vi.mocked(getExpensesList).mockImplementation(async () => [...stores.expenses] as any);
    vi.mocked(getCalfFarmExpenseAllocation).mockResolvedValue(0);
    vi.mocked(getAllFarmExpenseAllocation).mockResolvedValue(0);
    vi.mocked(getBreedingCattleAcquisitionAllocationForCalf).mockResolvedValue({
      amount: 0,
      allocationParity: 8,
    } as any);

    vi.mocked(getSalesList).mockImplementation(async () => [...stores.sales] as any);
    vi.mocked(recordToInput).mockImplementation((record: any) => record as any);
    vi.mocked(updateSale).mockImplementation(async (id: any) => {
      return stores.sales.find((item) => String(item.id) === String(id)) as any;
    });
  });

  it('保留原価は販売値を保持し、原価・利益を0円で確定しない', async () => {
    stores.calves.push({ id: 1, calfNumber: '1001', name: 'テスト子牛', birthday: '2026-01-01' });
    stores.feedInventory.push({
      id: 'shared-feed', cloudUpdatedAt: '2026-09-10T00:00:00Z', transactionType: '出庫',
      transactionDate: '2026-09-10', feedName: 'テスト飼料',
      costing: { targetType: 'individual', allocationMethod: 'individual', allocations: [
        { animalType: 'calf', animalId: '9', earTag: '1001', animalName: '別名の記録', allocatedCost: 1000 },
      ] },
    });
    const sale = { id: 'unconfirmed-sale', targetType: '子牛', targetNumber: '1001',
      calfId: '1', salePrice: '100000', saleDate: '2026-09-20', status: '販売済み' } as any;
    stores.sales.push(sale);
    vi.mocked(saveSaleCostFields).mockClear();
    const before = JSON.stringify(stores);

    await expect(getCalfProductionCostBreakdown('1', '1001')).rejects.toBeInstanceOf(FeedIdentityUnconfirmedError);
    await expect(getRetainedCalfProductionCost(1)).rejects.toBeInstanceOf(FeedIdentityUnconfirmedError);
    expect(await getOrCreateSaleCostSnapshot(sale)).toBeNull();
    expect(await refreshSaleProfitFromFixedCost(sale.id)).toBeNull();
    expect(saveSaleCostFields).not.toHaveBeenCalled();
    expect(JSON.stringify(stores)).toBe(before);

    const monthly = await getMonthlyBalance();
    expect(monthly.rows[0].salesTotalAmount).toBe(100000);
    expect(monthly.rows[0].salesProductionCostNeedsReview).toBe(true);
    expect(monthly.rows[0].salesProfitNeedsReview).toBe(true);
    expect(monthly.totals.salesProductionCostNeedsReview).toBe(true);
  });

  it('同時出庫で在庫不足になった場合は既存記録を保持し、新規販売原価・月別利益を確定しない', async () => {
    const input = {transactionDate:'2026-09-10',feedName:'不足試験',transactionType:'出庫',quantity:'7',unit:'kg',bagWeightKg:'',totalWeightKg:'',unitPrice:'',totalPrice:'',supplier:'',memo:''};
    stores.feedInventory.push({...input,id:'opening',transactionDate:'2026-09-01',transactionType:'入庫',quantity:'10',totalPrice:'1000'});
    const target={animalType:'calf' as const,animalId:'calf-1',earTag:'1001',animalName:'試験牛',weight:1};
    const first=await buildFeedCostingSnapshot(input,'individual',target);
    const second=await buildFeedCostingSnapshot(input,'individual',target);
    expect(first.usedCost).toBe(700);
    expect(second.valuationIssue).toBeUndefined();
    stores.feedInventory.push({...input,id:'first',costing:first},{...input,id:'second',costing:second});
    stores.calves.push({id:'calf-1',calfNumber:'1001',name:'試験牛',birthday:'2026-01-01'});
    const sale={id:'shortage-sale',targetType:'子牛',targetNumber:'1001',calfId:'calf-1',salePrice:'100000',saleDate:'2026-09-20',status:'販売済み'} as any;
    stores.sales.push(sale);
    vi.mocked(saveSaleCostFields).mockClear();
    const before=JSON.stringify(stores);
    await expect(getAnimalFeedCostTotal('calf','calf-1')).rejects.toThrow('飼料原価が未確定');
    expect(await getOrCreateSaleCostSnapshot(sale)).toBeNull();
    const monthly=await getMonthlyBalance();
    expect(monthly.totals.salesProductionCostNeedsReview).toBe(true);
    expect(monthly.totals.salesProfitNeedsReview).toBe(true);
    expect(saveSaleCostFields).not.toHaveBeenCalled();
    expect(JSON.stringify(stores)).toBe(before);
  });

  it('旧確定原価があり内訳だけ未確認の場合も、原価を維持して販売価格訂正後の利益を更新する', async () => {
    stores.calves.push({ id: 1, calfNumber: '1001', name: 'テスト子牛', birthday: '2026-01-01' });
    stores.feedInventory.push({
      id: 'shared-feed', cloudUpdatedAt: '2026-09-10T00:00:00Z', transactionType: '出庫',
      transactionDate: '2026-09-10', feedName: 'テスト飼料',
      costing: { targetType: 'individual', allocationMethod: 'individual', allocations: [
        { animalType: 'calf', animalId: '9', earTag: '1001', animalName: '別名の記録', allocatedCost: 1000 },
      ] },
    });
    const sale = { id: 'fixed-sale', targetType: '子牛', targetNumber: '1001', calfId: '1',
      salePrice: '110000', saleDate: '2026-09-20', status: '販売済み', updatedAt: '2026-09-21T00:00:00Z',
      productionCostSnapshot: 20000, profitSnapshot: 80000, costSnapshotAt: '2026-09-20T00:00:00Z' } as any;
    stores.sales.push(sale);
    vi.mocked(saveSaleCostFields).mockClear();
    expect(await getOrCreateSaleCostSnapshot(sale)).toMatchObject({ productionCost: 20000, profit: 80000 });
    expect(saveSaleCostFields).not.toHaveBeenCalled();
    expect(await refreshSaleProfitFromFixedCost(sale.id)).toMatchObject({ productionCost: 20000, profit: 90000 });
    expect(stores.sales[0]).toMatchObject({ productionCostSnapshot: 20000, profitSnapshot: 90000, costSnapshotAt: sale.costSnapshotAt });
    expect(stores.sales[0].productionCostBreakdownSnapshot).toBeUndefined();
  });

  it('入庫→出庫按分→個体別生産費→販売スナップショット→月別収支へ同じ原価を引き継ぐ', async () => {
    stores.feedInventory.push({
      id: 'feed-in-1',
      transactionDate: '2026-09-01',
      feedName: '配合飼料',
      transactionType: '入庫',
      quantity: '100',
      unit: 'kg',
      bagWeightKg: '',
      totalWeightKg: '',
      unitPrice: '100',
      totalPrice: '10000',
      taxExcludedPrice: '',
      supplier: '',
      memo: '',
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    });

    const costing = await buildFeedCostingSnapshot(
      {
        transactionDate: '2026-09-10',
        feedName: '配合飼料',
        transactionType: '出庫',
        quantity: '10',
        unit: 'kg',
        bagWeightKg: '',
        totalWeightKg: '',
        unitPrice: '',
        totalPrice: '',
        taxExcludedPrice: '',
        taxAmount: '',
        supplier: '',
        memo: '',
      },
      'individual',
    );

    expect(costing.averageUnitCost).toBe(100);
    expect(costing.usedCost).toBe(1000);
    expect(costing.allocations).toHaveLength(1);
    expect(costing.allocations[0].allocatedCost).toBe(1000);

    stores.feedInventory.push({
      id: 'feed-out-1',
      transactionDate: '2026-09-10',
      feedName: '配合飼料',
      transactionType: '出庫',
      quantity: '10',
      unit: 'kg',
      bagWeightKg: '',
      totalWeightKg: '',
      unitPrice: '100',
      totalPrice: '1000',
      taxExcludedPrice: '',
      supplier: '',
      memo: '',
      costing,
      createdAt: '2026-09-10T00:00:00.000Z',
      updatedAt: '2026-09-10T00:00:00.000Z',
    });

    stores.calves.push({
      id: 'calf-1',
      calfNumber: '1001',
      earTag: '1001',
      name: 'テスト子牛',
      birthday: '2026-01-01',
      sex: '雌',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const feedCost = await getAnimalFeedCostTotal('calf', 'calf-1');
    expect(feedCost).toBe(1000);

    const productionCost = await getCalfProductionCostBreakdown('calf-1', '1001');
    expect(productionCost.feed).toBe(1000);
    expect(productionCost.total).toBe(1000);

    const sale = {
      id: 'sale-1',
      targetType: '子牛',
      targetNumber: '1001',
      targetName: 'テスト子牛',
      sex: '雌',
      birthday: '2026-01-01',
      motherName: '',
      calfId: 'calf-1',
      cattleId: '',
      calvingId: '',
      motherCowId: '',
      shippingPlanDate: '',
      shippingDate: '2026-09-20',
      saleDate: '2026-09-20',
      buyer: 'テスト市場',
      marketName: 'テスト市場',
      saleWeight: '300',
      salePrice: '100000',
      status: '販売済み',
      reason: '',
      memo: '',
      createdAt: '2026-09-20T00:00:00.000Z',
      updatedAt: '2026-09-20T00:00:00.000Z',
    } as any;

    stores.sales.push(sale);

    const snapshot = await getOrCreateSaleCostSnapshot(sale);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.productionCost).toBe(1000);
    expect(snapshot?.profit).toBe(99000);

    const savedSale = stores.sales.find((item) => item.id === 'sale-1');
    expect(savedSale?.productionCostSnapshot).toBe(1000);
    expect(savedSale?.profitSnapshot).toBe(99000);

    const monthly = await getMonthlyBalance();
    const september = monthly.rows.find((row) => row.yearMonth === '2026-09');

    expect(september).toBeDefined();
    expect(september?.salesTotalAmount).toBe(100000);
    expect(september?.salesProductionCostAmount).toBe(1000);
    expect(september?.salesProfitAmount).toBe(99000);
    expect(september?.salesSoldCount).toBe(1);
  });

  it('月別収支は最新化された経費一覧を使って集計する', async () => {
    stores.sales.push({
      id: 'sale-sync-check',
      saleDate: '2026-09-20',
      salePrice: '1376000',
      saleWeight: '300',
      status: '販売済み',
    });
    stores.expenses.push({
      id: 'expense-sync-check',
      paymentDate: '2026-09-10',
      category: 'その他',
      amount: '22660',
    });

    const monthly = await getMonthlyBalance();
    const september = monthly.rows.find((row) => row.yearMonth === '2026-09');

    expect(getExpensesList).toHaveBeenCalled();
    expect(september?.expenseTotalAmount).toBe(22660);
    expect(september?.balanceAmount).toBe(1353340);
  });
  it('子牛群への5kg出庫を個体別飼料原価へ反映する', async () => {
    stores.feedInventory.push({
      id: 'feed-in-group',
      transactionDate: '2026-09-01',
      feedName: '腹づくり',
      transactionType: '入庫',
      quantity: '200',
      unit: 'kg',
      bagWeightKg: '',
      totalWeightKg: '',
      unitPrice: '57.6',
      totalPrice: '11520',
      taxExcludedPrice: '',
      supplier: '',
      memo: '',
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    });

    vi.mocked(getFeedAllocationTargets).mockResolvedValueOnce(
      Array.from({ length: 6 }, (_, index) => ({
        animalType: 'calf' as const,
        animalId: `calf-${index + 1}`,
        earTag: `10${index + 1}`,
        animalName: `子牛${index + 1}`,
        ageDays: 17,
        weight: 1,
      })) as any,
    );

    const costing = await buildFeedCostingSnapshot(
      {
        transactionDate: '2026-09-25',
        feedName: '腹づくり',
        transactionType: '出庫',
        quantity: '5',
        unit: 'kg',
        bagWeightKg: '',
        totalWeightKg: '',
        unitPrice: '',
        totalPrice: '',
        taxExcludedPrice: '',
        taxAmount: '',
        supplier: '',
        memo: 'AIで記録から登録',
      },
      'calfGroup',
    );

    expect(costing.usedQuantity).toBe(5);
    expect(costing.usedCost).toBeCloseTo(288, 6);
    expect(costing.allocations).toHaveLength(6);
    expect(costing.allocations.reduce((sum, item) => sum + item.allocatedQuantity, 0)).toBeCloseTo(5, 6);
    expect(costing.allocations.reduce((sum, item) => sum + item.allocatedCost, 0)).toBeCloseTo(288, 6);

    stores.feedInventory.push({
      id: 'feed-out-group',
      transactionDate: '2026-09-25',
      feedName: '腹づくり',
      transactionType: '出庫',
      quantity: '5',
      unit: 'kg',
      bagWeightKg: '',
      totalWeightKg: '',
      unitPrice: String(costing.averageUnitCost),
      totalPrice: String(costing.usedCost),
      taxExcludedPrice: '',
      supplier: '',
      memo: 'AIで記録から登録',
      costing,
      createdAt: '2026-09-25T00:00:00.000Z',
      updatedAt: '2026-09-25T00:00:00.000Z',
    });

    const firstCalfFeedCost = await getAnimalFeedCostTotal('calf', 'calf-1');
    expect(firstCalfFeedCost).toBeCloseTo(48, 6);
  });

});
