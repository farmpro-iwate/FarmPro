import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExpenseList } from './ExpenseList';
import { ExpenseEditForm } from './ExpenseEditForm';

const fixture = vi.hoisted(() => ({
  row: {
    id: 'test-expense-11', paymentDate: '2026-11-05', category: '診療費',
    description: '架空の妊娠鑑定', vendor: '', amount: '2700',
    paymentMethod: '', target: 'TEST-901', memo: '',
    sourceType: 'manual', createdAt: '', updatedAt: '',
  },
}));

vi.mock('../services/expensesApi', () => ({
  emptyExpenseInput: { paymentDate: '', category: '', description: '', vendor: '', amount: '', paymentMethod: '', target: '', memo: '' },
  EXPENSE_SYNC_STATUS_EVENT: 'farmpro:expense-sync-status',
  expenseSyncContext: () => ({ farmId: null, userId: null, token: null, cloudEnabled: false }),
  assertExpenseSyncContext: vi.fn(),
  getExpensesList: vi.fn(async () => [{ ...fixture.row }]),
  getExpense: vi.fn(async () => ({ ...fixture.row })),
  recordToInput: vi.fn((row: typeof fixture.row) => ({ ...row })),
  updateExpense: vi.fn(async (_id: string, input: typeof fixture.row) => ({ ...input })),
  deleteExpense: vi.fn(),
  retryUnsentExpenses: vi.fn(),
}));
vi.mock('../plans/current-plan', () => ({ getCurrentFarmProPlanId: () => 'free' }));
vi.mock('../components/ExpenseCategorySearchField', () => ({
  ExpenseCategorySearchField: () => <span>経費科目：診療費</span>,
}));
vi.mock('../components/PartnerSearchField', () => ({
  PartnerSearchField: () => <span>支払先</span>,
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

function mount(initial: string) {
  render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path="/expenses" element={<ExpenseList />} />
        <Route path="/expenses/:id/edit" element={<ExpenseEditForm />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('経費編集後の対象月を維持', () => {
  it('11月の経費を編集して更新すると11月の一覧へ戻る', async () => {
    mount('/expenses?month=2026-11');
    expect(await screen.findByLabelText('対象月')).toHaveValue('2026-11');
    const editLink = screen.getAllByRole('link', { name: '編集' })[0];
    expect(editLink).toHaveAttribute('href', '/expenses/test-expense-11/edit?month=2026-11');
    fireEvent.click(editLink);
    expect(await screen.findByRole('heading', { name: '経費 編集' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('金額'), { target: { value: '3200' } });
    fireEvent.click(screen.getByRole('button', { name: '更新' }));
    await waitFor(() => expect(screen.getByLabelText('対象月')).toHaveValue('2026-11'));
    expect(screen.getByText('2026年11月の集計')).toBeInTheDocument();
  });

  it('全期間から編集すると全期間の一覧へ戻る', async () => {
    mount('/expenses?month=all');
    expect(await screen.findByRole('button', { name: '全期間' })).toBeInTheDocument();
    const editLink = screen.getAllByRole('link', { name: '編集' })[0];
    expect(editLink).toHaveAttribute('href', '/expenses/test-expense-11/edit?month=all');
    fireEvent.click(editLink);
    await screen.findByRole('heading', { name: '経費 編集' });
    fireEvent.click(screen.getByRole('button', { name: '一覧へ戻る' }));
    await waitFor(() => expect(screen.getByText('全期間の集計')).toBeInTheDocument());
  });
});
