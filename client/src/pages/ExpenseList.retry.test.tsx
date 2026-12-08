import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExpenseList } from './ExpenseList';
import { EXPENSE_SYNC_STATUS_EVENT, getExpensesList, retryUnsentExpenses, type ExpenseRecord } from '../services/expensesApi';

vi.mock('../services/expensesApi', () => ({
  EXPENSE_SYNC_STATUS_EVENT: 'farmpro:expense-sync-status',
  expenseSyncContext: () => ({ farmId: null, userId: null, token: null, cloudEnabled: false }),
  assertExpenseSyncContext: vi.fn(),
  getExpensesList: vi.fn(),
  retryUnsentExpenses: vi.fn(),
  deleteExpense: vi.fn(),
  paymentMethodOptions: ['現金'],
}));

const pending: ExpenseRecord = {
  id: 'et-fee', syncRecordId: 'expense:et-fee', cloudSyncPending: true,
  category: '種付け・繁殖費', sourceType: 'breeding', sourceId: 'et-1', sourceDetail: 'transfer-procedure',
  paymentDate: '2026-11-01', description: '移植料', amount: '10000',
  vendor: '', paymentMethod: '現金', target: '試験牛', memo: '', createdAt: '', updatedAt: '',
};
const synced: ExpenseRecord = { ...pending, cloudSyncPending: false };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getExpensesList).mockResolvedValue([pending]);
});
afterEach(() => { cleanup(); });

describe('calf story expense source targeting', () => {
  it('shows only the selected historical expense even when another month is current', async () => {
    const another: ExpenseRecord = {
      ...pending, id: 'other-expense', paymentDate: '2026-12-04',
      description: '別の経費', amount: '9999',
    };
    vi.mocked(getExpensesList).mockResolvedValue([pending, another]);
    render(<MemoryRouter initialEntries={['/expenses?recordId=et-fee&month=all']}><ExpenseList /></MemoryRouter>);
    expect((await screen.findAllByText('移植料')).length).toBeGreaterThan(0);
    expect(screen.queryByText('別の経費')).not.toBeInTheDocument();
    expect(screen.getByText('表示件数：1件')).toBeInTheDocument();
  });

  it('does not substitute another expense when the requested source record is missing', async () => {
    render(<MemoryRouter initialEntries={['/expenses?recordId=missing&month=all']}><ExpenseList /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('条件に合う経費記録はありません。')).toBeInTheDocument());
    expect(screen.queryByText('移植料')).not.toBeInTheDocument();
  });
});

describe('chronological expense listing', () => {
  it('shows more recent occurrence dates first without modifying original expense records', async () => {
    vi.mocked(getExpensesList).mockResolvedValue([
      pending,
      { ...pending, id: 'later', paymentDate: '2026-12-04', description: '12月の医薬品費', amount: '1719' },
    ]);
    render(<MemoryRouter initialEntries={['/expenses?month=all']}><ExpenseList /></MemoryRouter>);
    const newer = (await screen.findAllByText('12月の医薬品費'))[0];
    const older = screen.getAllByText('移植料')[0];
    expect(newer.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getExpensesList).toHaveBeenCalledOnce();
  });
});

describe('ExpenseList expense sync status', () => {
  it('送信待ち件数を表示し、同期完了event後は金額を変えず警告を解除する', async () => {
    render(<MemoryRouter><ExpenseList /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '全期間' }));
    expect(await screen.findByText('同期確認待ちの経費が1件あります。記録はこの端末に保存されています。')).toBeInTheDocument();
    expect(screen.getAllByText('10,000円').length).toBeGreaterThan(0);

    vi.mocked(getExpensesList).mockResolvedValue([synced]);
    fireEvent(window, new Event(EXPENSE_SYNC_STATUS_EVENT));
    await waitFor(() => expect(screen.queryByText(/同期確認待ちの経費/)).not.toBeInTheDocument());
    expect(screen.getAllByText('10,000円').length).toBeGreaterThan(0);
    expect(screen.getAllByText('移植料').length).toBeGreaterThan(0);
    expect(retryUnsentExpenses).not.toHaveBeenCalled();
  });

  it('初回取得中の複数eventを1回の再取得にまとめ、完了後の最新状態を取りこぼさない', async () => {
    let resolve!: (records: ExpenseRecord[]) => void;
    const initial = new Promise<ExpenseRecord[]>((done) => { resolve = done; });
    vi.mocked(getExpensesList).mockReturnValueOnce(initial).mockResolvedValue([synced]);
    render(<MemoryRouter><ExpenseList /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '全期間' }));
    fireEvent(window, new Event(EXPENSE_SYNC_STATUS_EVENT));
    fireEvent(window, new Event(EXPENSE_SYNC_STATUS_EVENT));
    fireEvent(window, new Event(EXPENSE_SYNC_STATUS_EVENT));
    expect(getExpensesList).toHaveBeenCalledOnce();

    await act(async () => { resolve([pending]); });
    await waitFor(() => expect(getExpensesList).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/同期確認待ちの経費/)).not.toBeInTheDocument();
    expect(screen.getAllByText('移植料').length).toBeGreaterThan(0);
    expect(retryUnsentExpenses).not.toHaveBeenCalled();
  });

  it('再送未完了のeventでは記録と警告を保持し、画面を閉じた後は再取得しない', async () => {
    const view = render(<MemoryRouter><ExpenseList /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '全期間' }));
    await screen.findByText(/同期確認待ちの経費が1件/);
    fireEvent(window, new Event(EXPENSE_SYNC_STATUS_EVENT));
    await waitFor(() => expect(getExpensesList).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/同期確認待ちの経費が1件/)).toBeInTheDocument();
    expect(screen.getAllByText('10,000円').length).toBeGreaterThan(0);

    view.unmount();
    fireEvent(window, new Event(EXPENSE_SYNC_STATUS_EVENT));
    expect(getExpensesList).toHaveBeenCalledTimes(2);
    expect(retryUnsentExpenses).not.toHaveBeenCalled();
  });
  it('経費発生日による月別表示と未確定金額の件数を分けて集計する', async () => {
    const pendingAmount: ExpenseRecord = {
      ...pending, id: 'dec-pending', syncRecordId: 'expense:dec-pending',
      paymentDate: '2026-12-05', description: '金額未確定の診療費',
      category: '診療費', amount: '', cloudSyncPending: false,
    };
    vi.mocked(getExpensesList).mockResolvedValue([pending, pendingAmount]);
    render(<MemoryRouter><ExpenseList /></MemoryRouter>);

    // Fix the selection explicitly: the test must not depend on today's date.
    fireEvent.change(screen.getByLabelText('対象月'), { target: { value: '2026-11' } });
    expect((await screen.findAllByText('移植料')).length).toBeGreaterThan(0);
    expect(screen.queryByText('金額未確定の診療費')).not.toBeInTheDocument();
    expect(screen.getAllByText('経費合計：')[0].parentElement).toHaveTextContent('10,000円');
    expect(screen.getAllByText('金額未確定：0件').length).toBeGreaterThan(0);
    expect(screen.getByText('全体').parentElement).toHaveTextContent('1件');
    expect(screen.getByText('繁殖費').parentElement).toHaveTextContent('1件');
    expect(screen.getByText('診療・医薬品').parentElement).toHaveTextContent('0件');

    fireEvent.change(screen.getByLabelText('対象月'), { target: { value: '2026-12' } });
    expect((await screen.findAllByText('金額未確定の診療費')).length).toBeGreaterThan(0);
    expect(screen.queryByText('移植料')).not.toBeInTheDocument();
    expect(screen.getAllByText('金額未確定：1件').length).toBeGreaterThan(0);
    expect(screen.getByText('全体').parentElement).toHaveTextContent('1件');
    expect(screen.getByText('繁殖費').parentElement).toHaveTextContent('0件');
    expect(screen.getByText('診療・医薬品').parentElement).toHaveTextContent('1件');

    fireEvent.click(screen.getByRole('button', { name: '全期間' }));
    expect(screen.getAllByText('移植料').length).toBeGreaterThan(0);
    expect(screen.getAllByText('金額未確定の診療費').length).toBeGreaterThan(0);
    expect(screen.getByText('金額未確定：1件')).toBeInTheDocument();
  });

});
