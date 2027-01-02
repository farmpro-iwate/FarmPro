import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedingList } from './FeedingList';
import { ExpenseList } from './ExpenseList';
import { createFeeding } from '../services/feedingsApi';
import { createExpense, updateExpense, type ExpenseRecord } from '../services/expensesApi';
import { createBreeding, updateBreeding } from '../services/breedingApi';
import type { BreedingInput } from '../types/breeding';
import { clearStore, getAllRecords } from '../storage/repository';

vi.mock('../plans/current-plan', () => ({
  getCurrentFarmProPlanId: () => 'free',
}));

vi.mock('../plans/policy', () => ({
  getFarmProPlan: () => ({ multiDeviceSync: false }),
}));

vi.mock('../services/authClient', () => ({
  getAuthToken: () => '',
  getStoredAuthUser: () => null,
}));

describe('飼料給与・経費の登録から一覧反映まで', () => {
  beforeEach(async () => {
    await clearStore('feedings');
    await clearStore('feedInventory');
    await clearStore('expenses');
    await clearStore('breedings');
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('保存した飼料給与を飼料給与管理の一覧へ表示する', async () => {
    await createFeeding({
      feedingDate: '2026-09-23',
      target: '繁殖牛群',
      feedName: 'テスト配合飼料',
      amount: '12',
      unit: 'kg',
      unitPrice: '80',
      totalPrice: '960',
      purpose: '繁殖',
      memo: '給与テスト',
    });

    expect(await getAllRecords('feedings')).toHaveLength(1);
    expect(await getAllRecords('feedInventory')).toHaveLength(1);

    render(
      <MemoryRouter>
        <FeedingList />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: '飼料給与管理' })).toBeInTheDocument();
    expect((await screen.findAllByText('テスト配合飼料')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('2026-09-23').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/繁殖牛群/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/12kg/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/960円/).length).toBeGreaterThan(0);
  });

  it('給与一覧は未入力を0円にせず、入力した参考金額と明示的な0円を区別する', async () => {
    const base={feedingDate:'2026-09-23',target:'繁殖牛群',feedName:'試験飼料',amount:'12',
      unit:'kg',unitPrice:'',totalPrice:'',purpose:'繁殖',memo:''};
    await createFeeding(base);
    render(<MemoryRouter><FeedingList/></MemoryRouter>);
    expect((await screen.findAllByText('参考金額：未入力')).length).toBeGreaterThan(0);
    expect(screen.queryByText('金額 0円')).not.toBeInTheDocument();
    cleanup();
    await createFeeding({...base,unitPrice:'0',totalPrice:'0'});
    await createFeeding({...base,unitPrice:'80',totalPrice:'960'});
    render(<MemoryRouter><FeedingList/></MemoryRouter>);
    expect((await screen.findAllByText('参考金額：入力済み 960円（2/3件）')).length).toBeGreaterThan(0);
    // The summary is rendered before the asynchronous linked-record lookup ends.
    // Wait for the actual rows instead of racing the loading state.
    expect((await screen.findAllByText('0円')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('未入力')).length).toBeGreaterThan(0);
  });

  it('保存した経費を経費管理の一覧と集計へ表示する', async () => {
    await createExpense({
      paymentDate: '2026-09-23',
      category: '飼料費',
      expenseCategoryMasterId: undefined,
      description: 'テスト飼料購入',
      vendor: 'テスト商店',
      vendorMasterId: undefined,
      amount: '5000',
      paymentMethod: '現金',
      target: '農場全体',
      animalType: undefined,
      animalId: undefined,
      animalEarTag: undefined,
      animalName: undefined,
      sourceType: 'manual',
      sourceId: undefined,
      sourceDetail: undefined,
      memo: '経費テスト',
    });

    expect(await getAllRecords('expenses')).toHaveLength(1);

    render(
      <MemoryRouter>
        <ExpenseList />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: '経費管理' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全期間' }));
    expect((await screen.findAllByText('テスト飼料購入')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('テスト商店').length).toBeGreaterThan(0);
    expect(screen.getAllByText('飼料費').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/5,000円/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/表示件数：1件/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/経費合計：/).length).toBeGreaterThan(0);
  });
  it('Free版：架空の妊娠鑑定を登録し、経費の後日修正と月別表示まで一貫して確認する', async () => {
    const breeding: BreedingInput = {
      cowEarTag: 'TEST-901', cowName: '架空の母牛', heatDate: '2026-11-01',
      breedingMethod: '種付', breedingStatus: '受胎',
      inseminationDate: '2026-11-01', inseminationCost: '',
      bullName: '', inseminatorName: '',
      transferPlannedDate: '', transferDate: '', transferCancelReason: '',
      embryoNumber: '', collectionDate: '', embryoType: '', donorCowName: '', donorCowEarTag: '', embryoSireName: '',
      embryoGrade: '', strawNumber: '', supplierName: '', transferTechnician: '',
      nextHeatExpectedDate: '', recheckExpectedDate: '', expectedCalvingDate: '',
      pregnancyCheckExpectedDate: '2026-11-30',
      pregnancyCheckDate: '2026-12-05', pregnancyResult: '受胎',
      pregnancyCheckCost: '', note: '架空の受入確認用データ',
    };
    const saved = await createBreeding(breeding);
    const fees = () => getAllRecords<ExpenseRecord>('expenses');
    const expense = (await fees()).find((row) => row.sourceDetail === 'pregnancy-check');
    expect(expense).toMatchObject({
      sourceId: String(saved.id), category: '診療費',
      paymentDate: '2026-12-05', amount: '',
    });
    await updateExpense(expense!.id, { ...expense!, amount: '2700' });
    await updateBreeding(saved.id, { ...breeding, note: '鑑定結果の再保存' });
    expect((await fees()).filter((row) => row.sourceDetail === 'pregnancy-check'))
      .toMatchObject([{ id: expense!.id, amount: '2700' }]);

    render(<MemoryRouter><ExpenseList /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('対象月'), { target: { value: '2026-11' } });
    expect(await screen.findByText('条件に合う経費記録はありません。')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('対象月'), { target: { value: '2026-12' } });
    expect((await screen.findAllByText('妊娠鑑定（診療費）')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2,700円/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('金額未確定：0件').length).toBeGreaterThan(0);
    expect((await fees()).filter((row) => row.sourceDetail === 'pregnancy-check')).toHaveLength(1);
  });

});
