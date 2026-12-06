import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExpenseTargetFields } from './ExpenseTargetFields';
import { emptyExpenseInput, type ExpenseInput } from '../services/expensesApi';

vi.mock('../services/api', () => ({
  getCattleList: vi.fn(async () => [{ id: 9, earTag: 'TEST-901', name: 'テスト母牛' }]),
}));
vi.mock('../services/calfApi', () => ({
  getCalfList: vi.fn(async () => [{ id: 11, calfNumber: 'TEST-CALF', name: 'テスト子牛' }]),
}));

afterEach(() => cleanup());

function Fixture({ initial = {} }: { initial?: Partial<ExpenseInput> }) {
  const [form, setForm] = (require('react') as typeof import('react')).useState<ExpenseInput>({
    ...emptyExpenseInput, ...initial,
  });
  return <div>
    <ExpenseTargetFields form={form} onChange={setForm} />
    <output data-testid="record">{JSON.stringify(form)}</output>
  </div>;
}

describe('経費の対象区分（農場全体／個体）', () => {
  it('新規登録で個体を選ぶと牛台帳のIDと耳標が保持され、農場全体へ戻すと紐付けが消える', async () => {
    const user = userEvent.setup();
    render(<Fixture />);
    expect(screen.getByRole('combobox', { name: '対象区分' })).toHaveTextContent('農場全体');
    await user.click(screen.getByRole('combobox', { name: '対象区分' }));
    await user.click(screen.getByRole('option', { name: '個体' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '対象牛' })).toBeInTheDocument());
    await user.click(screen.getByRole('combobox', { name: '対象牛' }));
    await user.click(await screen.findByRole('option', { name: /牛台帳：TEST-901 テスト母牛/ }));
    expect(JSON.parse(screen.getByTestId('record').textContent || '{}')).toMatchObject({
      animalType: 'cattle', animalId: '9', animalEarTag: 'TEST-901',
      animalName: 'テスト母牛', target: 'TEST-901 テスト母牛',
    });
    await user.click(screen.getByRole('combobox', { name: '対象区分' }));
    await user.click(screen.getByRole('option', { name: '農場全体' }));
    const next = JSON.parse(screen.getByTestId('record').textContent || '{}');
    expect(next.animalId).toBeUndefined();
    expect(next.animalType).toBeUndefined();
  });

  it('繁殖記録由来の経費は対象牛の変更を禁止する', () => {
    render(<Fixture initial={{
      sourceType: 'breeding', sourceId: 'b1', animalType: 'cattle',
      animalId: '9', animalEarTag: 'TEST-901', animalName: 'テスト母牛',
      target: 'TEST-901 テスト母牛',
    }} />);
    expect(screen.getByRole('combobox', { name: '対象区分' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('textbox', { name: '対象牛' })).toBeDisabled();
    expect(screen.getByText(/元の記録で管理します/)).toBeInTheDocument();
  });
});
