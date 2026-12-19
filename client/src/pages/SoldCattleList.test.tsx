import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoldCattleList } from './SoldCattleList';
import * as salesApi from '../services/salesApi';
import * as cattleApi from '../services/api';
import * as calfApi from '../services/calfApi';
import * as expensesApi from '../services/expensesApi';
import * as cloudSettlement from '../services/cloudSettlementStatus';
import * as localSettlement from '../services/manualSettlementSave';
import * as plan from '../plans/current-plan';

afterEach(() => cleanup());

describe('SoldCattleList actions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([] as any);
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([] as any);
    vi.spyOn(expensesApi, 'getExpensesList').mockResolvedValue([]);
    vi.spyOn(plan, 'getCurrentFarmProPlanId').mockReturnValue('free');
    vi.spyOn(localSettlement, 'getSavedSettlement').mockResolvedValue(null);
  });

  it('販売済み牛一覧から編集と削除ができる', async () => {
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([
      {
        id: 'sale-1',
        targetType: '成牛',
        targetNumber: '7358',
        targetName: 'はなみつ',
        cattleId: '123',
        status: '販売済み',
        saleDate: '2026-09-23',
        salePrice: '10000',
        productionCostSnapshot: 909,
        profitSnapshot: 9091,
      },
    ] as any);
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([
      {
        id: '123',
        earTag: '7358',
        name: 'はなみつ',
      },
    ] as any);

    const deleteSale = vi.spyOn(salesApi, 'deleteSale').mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <SoldCattleList />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText('はなみつ')).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: '編集' })[0]).toHaveAttribute('href', '/sales/sale-1/edit');

    await user.click(screen.getAllByRole('button', { name: '削除' })[0]);

    expect(deleteSale).toHaveBeenCalledWith('sale-1');
    expect(screen.queryAllByText('はなみつ')).toHaveLength(0);
  });
});

describe('SoldCattleList registered settlements', () => {
  const sale = {
    id: 'fixture-local-sale', syncRecordId: 'sale:fixture-shared', targetType: '子牛',
    targetNumber: 'FIXTURE-TAG', targetName: 'Fixture calf', status: '販売済み',
    saleDate: '2026-01-01', salePrice: '500000'
  } as salesApi.SaleRecord;
  const expense = {
    id: 'fixture-local-fee', syncRecordId: 'fixture-shared-fee', settlementSaleId: sale.syncRecordId,
    settlementNumber: 'FIXTURE-STATEMENT', settlementExpenseKind: 'created',
    amount: '10000', target: sale.targetNumber, animalEarTag: sale.targetNumber,
    animalType: 'calf', animalId: 'other-device-id', memo: '販売精算 FIXTURE-STATEMENT'
  } as expensesApi.ExpenseRecord;
  const detail = (adjustment = 0) => ({
    settlement: { saleId: sale.syncRecordId!, settlementNumber: 'FIXTURE-STATEMENT',
      grossYen: 500000, expectedNetYen: 490000 + adjustment, adjustmentYen: adjustment,
      deductions: [{ label: 'Fee', amountYen: 10000 }], expenseIds: ['fixture-shared-fee'], createdAt: '2026-01-02' },
    expenses: []
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(plan, 'getCurrentFarmProPlanId').mockReturnValue('standard');
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([]);
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([]);
    vi.spyOn(expensesApi, 'getExpensesList').mockResolvedValue([expense]);
    vi.spyOn(cloudSettlement, 'getCloudSettlementDetails').mockResolvedValue(detail());
  });

  it('displays actual settlement payout and deductions on both layouts without inventing profit for missing costs', async () => {
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([sale]);
    render(<MemoryRouter><SoldCattleList /></MemoryRouter>);
    expect((await screen.findAllByText('490,000円')).length).toBe(2);
    expect(screen.getAllByText('10,000円')).toHaveLength(2);
    expect(screen.getAllByText('未確定')).toHaveLength(2);
    expect(screen.getAllByText('要確認')).toHaveLength(2);
    expect(cloudSettlement.getCloudSettlementDetails).toHaveBeenCalledWith(sale.syncRecordId);
  });

  it('applies the deduction once to a frozen profit for each layout', async () => {
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([{ ...sale, productionCostSnapshot: 200000, profitSnapshot: 300000 }]);
    vi.spyOn(expensesApi, 'getExpensesList').mockResolvedValue([expense, {...expense, id: 'different-local-key'}]);
    render(<MemoryRouter><SoldCattleList /></MemoryRouter>);
    expect((await screen.findAllByText('290,000円')).length).toBe(2);
    expect(screen.queryByText('300,000円')).not.toBeInTheDocument();
  });

  it('does not deduct a linked fee already included in fixed costs', async () => {
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([{ ...sale, productionCostSnapshot: 210000, profitSnapshot: 290000,
      productionCostBreakdownSnapshot: { acquisition: 0, feed: 0, medical: 0, breeding: 0, other: 210000,
        farmCommon: 0, total: 210000, includedExpenseIds: [expense.syncRecordId!],
        includedExpenseAmounts: { [expense.syncRecordId!]: 10000 } } }]);
    vi.spyOn(expensesApi, 'getExpensesList').mockResolvedValue([{ ...expense, settlementExpenseKind: 'linked' }]);
    render(<MemoryRouter><SoldCattleList /></MemoryRouter>);
    expect((await screen.findAllByText('290,000円')).length).toBe(2);
    expect(screen.queryByText('280,000円')).not.toBeInTheDocument();
  });

  it('uses actual payout including an adjustment and does not guess the profit', async () => {
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([{ ...sale, productionCostSnapshot: 200000, profitSnapshot: 300000 }]);
    vi.spyOn(cloudSettlement, 'getCloudSettlementDetails').mockResolvedValue(detail(500));
    render(<MemoryRouter><SoldCattleList /></MemoryRouter>);
    expect((await screen.findAllByText('490,500円')).length).toBe(2);
    expect(screen.getAllByText('要確認')).toHaveLength(2);
  });

  it('withholds profit on missing expense data but still shows confirmed payout', async () => {
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([{ ...sale, productionCostSnapshot: 200000, profitSnapshot: 300000 }]);
    vi.spyOn(expensesApi, 'getExpensesList').mockRejectedValue(new Error('offline'));
    render(<MemoryRouter><SoldCattleList /></MemoryRouter>);
    expect((await screen.findAllByText('490,000円')).length).toBe(2);
    expect(screen.getAllByText('要確認')).toHaveLength(2);
    expect(screen.queryByText('300,000円')).not.toBeInTheDocument();
  });

  it('reads a Free statement locally instead of requesting a paid endpoint', async () => {
    vi.spyOn(plan, 'getCurrentFarmProPlanId').mockReturnValue('free');
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([sale]);
    vi.spyOn(localSettlement, 'getSavedSettlement').mockResolvedValue({
      id: 'fixture-statement', saleId: sale.id, settlementNumber: 'FIXTURE-STATEMENT',
      grossYen: 500000, expectedNetYen: 490000, adjustmentYen: 0, deductions: [{label: 'Fee', amountYen: 10000}],
    });
    render(<MemoryRouter><SoldCattleList /></MemoryRouter>);
    expect((await screen.findAllByText('490,000円')).length).toBe(2);
    expect(localSettlement.getSavedSettlement).toHaveBeenCalledWith(sale.id);
    expect(cloudSettlement.getCloudSettlementDetails).not.toHaveBeenCalled();
  });
});
