import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VaccineForm } from './VaccineForm';
import * as vaccineApi from '../services/vaccineApi';
import * as expensesApi from '../services/expensesApi';
import * as cattleApi from '../services/api';
import * as scheduleApi from '../services/scheduleApi';
import * as calfApi from '../services/calfApi';

vi.mock('../components/CattlePicker', () => ({
  CattlePicker: ({ onSelect }: any) => (
    <button type="button" onClick={() => onSelect({ earTag: '9130', name: 'はな' })}>繁殖牛を選択</button>
  ),
}));

vi.mock('../components/CalfPicker', () => ({
  CalfPicker: ({ onSelect }: any) => (
    <button type="button" onClick={() => onSelect({ calfNumber: 'C-001', name: '子牛A' })}>子牛を選択</button>
  ),
}));

vi.mock('../components/MedicineSearchField', () => ({
  MedicineSearchField: ({ value, onChange }: any) => (
    <input aria-label="ワクチン名" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

describe('VaccineForm', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([] as any);
    vi.spyOn(expensesApi, 'upsertExpenseBySource').mockResolvedValue(undefined as any);
    vi.spyOn(expensesApi, 'deleteExpenseBySource').mockResolvedValue(undefined as any);
  });

  afterEach(() => cleanup());

  it('必須項目が不足している場合は保存しない', async () => {
    const createVaccine = vi.spyOn(vaccineApi, 'createVaccine').mockResolvedValue({ id: 1 } as any);
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/vaccines/new']}>
        <VaccineForm mode="create" />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(alertSpy).toHaveBeenCalledWith('必須項目を入力してください');
    expect(createVaccine).not.toHaveBeenCalled();
  });

  it.each([true, false])('予定の対象が一致する場合だけ接種記録を紐付ける（%s）', async (same) => {
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([{ id: 1, earTag: '9130', name: 'はな' }, { id: 2, earTag: '9999', name: '別牛' }] as any);
    vi.spyOn(scheduleApi, 'getSchedule').mockResolvedValue({ id: 5, status: '未完了', title: 'ワクチン接種', targetNumber: same ? '9130' : '9999' } as any);
    const save = vi.spyOn(vaccineApi, 'createVaccine').mockResolvedValue({ id: 55 } as any);
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/vaccines/new?targetNumber=9130&targetName=%E3%81%AF%E3%81%AA&plannedScheduleId=5&returnTo=/']}>
      <Routes><Route path="/vaccines/new" element={<VaccineForm mode="create" />} /><Route path="/" element={<div>ホームに戻る</div>} /></Routes>
    </MemoryRouter>);
    await user.type(screen.getByLabelText('ワクチン名'), '試験用');
    await user.type(screen.getByLabelText('接種日'), '2026-12-23');
    await user.click(screen.getByRole('combobox', { name: /状態/ }));
    await user.click(screen.getByRole('option', { name: '接種済み' }));
    await user.click(screen.getByRole('button', { name: '保存' }));
    if (same) {
      expect(await screen.findByText('ホームに戻る')).toBeInTheDocument();
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ sourceScheduleId: 'schedule:5', status: '接種済み' }));
    } else {
      expect(await screen.findByText(/予定の対象または作業内容が変わりました/)).toBeInTheDocument();
      expect(save).not.toHaveBeenCalled();
    }
  });

  it('接種済みで費用がある場合は接種日を必須にする', async () => {
    const createVaccine = vi.spyOn(vaccineApi, 'createVaccine').mockResolvedValue({ id: 1 } as any);
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/vaccines/new?targetNumber=9130&targetName=%E3%81%AF%E3%81%AA']}>
        <VaccineForm mode="create" />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText('ワクチン名'), '5種混合');
    await user.click(screen.getByRole('combobox', { name: /状態/ }));
    await user.click(screen.getByRole('option', { name: '接種済み' }));
    await user.type(screen.getByLabelText('ワクチン費用（円）'), '2500');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(alertSpy).toHaveBeenCalledWith('ワクチン費用を経費へ反映するには接種日を入力してください');
    expect(createVaccine).not.toHaveBeenCalled();
  });

  it('接種済み保存時に医薬品費へ連携し元画面へ戻る', async () => {
    const createVaccine = vi.spyOn(vaccineApi, 'createVaccine').mockResolvedValue({
      id: 55,
      targetType: '成牛',
      targetNumber: '9130',
      targetName: 'はな',
      vaccineName: '5種混合',
      vaccinationDate: '2026-09-29',
      status: '接種済み',
    } as any);
    const upsertExpense = vi.spyOn(expensesApi, 'upsertExpenseBySource');
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/vaccines/new?targetNumber=9130&targetName=%E3%81%AF%E3%81%AA&returnTo=%2Fcattle%2F1']}>
        <Routes>
          <Route path="/vaccines/new" element={<VaccineForm mode="create" />} />
          <Route path="/cattle/:id" element={<div>個体カルテへ戻った</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText('ワクチン名'), '5種混合');
    await user.type(screen.getByLabelText('接種日'), '2026-09-29');
    await user.type(screen.getByLabelText('次回予定日'), '2027-09-29');
    await user.click(screen.getByRole('combobox', { name: /状態/ }));
    await user.click(screen.getByRole('option', { name: '接種済み' }));
    await user.type(screen.getByLabelText('ワクチン費用（円）'), '2500');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(createVaccine).toHaveBeenCalledWith(expect.objectContaining({
      targetType: '成牛',
      targetNumber: '9130',
      targetName: 'はな',
      vaccineName: '5種混合',
      vaccinationDate: '2026-09-29',
      nextDueDate: '2027-09-29',
      status: '接種済み',
      vaccineCost: '2500',
    }));

    expect(upsertExpense).toHaveBeenCalledWith(expect.objectContaining({
      paymentDate: '2026-09-29',
      category: '医薬品費',
      description: 'ワクチン：5種混合',
      amount: '2500',
      sourceType: 'vaccine',
      sourceId: '55',
    }));

    expect(await screen.findByText('個体カルテへ戻った')).toBeInTheDocument();
  });

  it('未接種では費用が入力されていても経費へ反映しない', async () => {
    vi.spyOn(vaccineApi, 'createVaccine').mockResolvedValue({ id: 56 } as any);
    const deleteExpense = vi.spyOn(expensesApi, 'deleteExpenseBySource');
    const upsertExpense = vi.spyOn(expensesApi, 'upsertExpenseBySource');
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/vaccines/new?targetNumber=9130&targetName=%E3%81%AF%E3%81%AA']}>
        <VaccineForm mode="create" />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText('ワクチン名'), '5種混合');
    await user.type(screen.getByLabelText('ワクチン費用（円）'), '2500');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(upsertExpense).not.toHaveBeenCalled();
    expect(deleteExpense).toHaveBeenCalledWith('vaccine', '56', '医薬品費');
  });

  it('支払方法なしでも金額欄を表示し、接種済みなら経費に登録する', async () => {
    const create = vi.spyOn(vaccineApi, 'createVaccine').mockImplementation(async input => ({ ...input, id: 60 }));
    const upsert = vi.spyOn(expensesApi, 'upsertExpenseBySource');
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/vaccines/new?targetNumber=9130&targetName=%E3%81%AF%E3%81%AA']}>
      <VaccineForm mode="create" />
    </MemoryRouter>);
    await user.type(screen.getByLabelText('ワクチン名'), '5種混合');
    expect(screen.queryByLabelText('支払方法')).not.toBeInTheDocument();
    expect(screen.getByLabelText('ワクチン費用（円）')).toBeInTheDocument();
    await user.type(screen.getByLabelText('接種日'), '2026-12-04');
    await user.click(screen.getByRole('combobox', { name: /状態/ }));
    await user.click(screen.getByRole('option', { name: '接種済み' }));
    await user.type(screen.getByLabelText('ワクチン費用（円）'), '1719');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      paymentMethod: '', vaccineCost: '1719',
    }));
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      sourceType: 'vaccine', category: '医薬品費', amount: '1719', paymentMethod: '',
    }));
  });

  it('金額未確定の接種済み記録を空欄で保存し、経費を作らない', async () => {
    const create = vi.spyOn(vaccineApi, 'createVaccine').mockImplementation(async input => ({ ...input, id: 61 }));
    const upsert = vi.spyOn(expensesApi, 'upsertExpenseBySource');
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/vaccines/new?targetNumber=9130&targetName=%E3%81%AF%E3%81%AA']}>
      <VaccineForm mode="create" />
    </MemoryRouter>);
    await user.type(screen.getByLabelText('ワクチン名'), '5種混合');
    await user.type(screen.getByLabelText('接種日'), '2026-12-04');
    await user.click(screen.getByRole('combobox', { name: /状態/ }));
    await user.click(screen.getByRole('option', { name: '接種済み' }));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ vaccineCost: '' }));
    expect(upsert).not.toHaveBeenCalled();
  });

  it('以前の精算書払いは金額を編集できるが、経費を自動二重登録しない', async () => {
    vi.spyOn(vaccineApi, 'getVaccine').mockResolvedValue({
      id: 70, targetType: '子牛', targetNumber: '6892', targetName: '耳標未装着',
      vaccineName: '5種混合', vaccineCost: '', paymentMethod: '精算書払い',
      vaccinationDate: '2026-11-25', nextDueDate: '', status: '接種済み', note: '',
    });
    const update = vi.spyOn(vaccineApi, 'updateVaccine').mockImplementation(async (id, input) => ({ ...input, id: Number(id) }));
    const upsert = vi.spyOn(expensesApi, 'upsertExpenseBySource');
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/vaccines/70/edit']}><Routes>
      <Route path="/vaccines/:id/edit" element={<VaccineForm mode="edit" />} />
      <Route path="/vaccines" element={<div>一覧へ戻った</div>} />
    </Routes></MemoryRouter>);
    const costField = await screen.findByLabelText('ワクチン費用（円）');
    expect(screen.queryByLabelText('支払方法')).not.toBeInTheDocument();
    await user.type(costField, '2500');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(update).toHaveBeenCalledWith('70', expect.objectContaining({
      paymentMethod: '精算書払い', vaccineCost: '2500',
    }));
    expect(upsert).not.toHaveBeenCalled();
    expect(await screen.findByText('一覧へ戻った')).toBeInTheDocument();
  });

  it('保存された耳標状態は自動変更せず、子牛台帳の名号を照合して表示する', async () => {
    vi.mocked(calfApi.getCalfList).mockResolvedValue([{
      id: 9, calfNumber: '6892', temporaryCalfNumber: '', birthday: '2026-11-11', name: 'こはる',
    }] as any);
    vi.spyOn(vaccineApi, 'getVaccine').mockResolvedValue({
      id: 70, targetType: '子牛', targetNumber: '6892', targetName: '耳標未装着',
      vaccineName: '5種混合', vaccineCost: '', paymentMethod: '精算書払い',
      vaccinationDate: '2026-11-25', nextDueDate: '', status: '接種済み', note: '',
    });
    const update = vi.spyOn(vaccineApi, 'updateVaccine');
    render(<MemoryRouter initialEntries={['/vaccines/70/edit']}><Routes>
      <Route path="/vaccines/:id/edit" element={<VaccineForm mode="edit" />} />
    </Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('textbox', { name: /対象名/ })).toHaveValue('こはる'));
    expect(screen.queryByRole('button', { name: '台帳の名号を入力欄に反映' })).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it('子牛台帳の名号が空欄なら名号未登録を示し、既存ワクチン記録は保持する', async () => {
    vi.mocked(calfApi.getCalfList).mockResolvedValue([{
      id: 9, calfNumber: '6892', temporaryCalfNumber: '', birthday: '2026-11-11', name: '',
    }] as any);
    vi.spyOn(vaccineApi, 'getVaccine').mockResolvedValue({
      id: 70, targetType: '子牛', targetNumber: '6892', targetName: '耳標未装着',
      vaccineName: '5種混合', vaccineCost: '', paymentMethod: '',
      vaccinationDate: '2026-11-25', nextDueDate: '', status: '接種済み', note: '',
    });
    const update = vi.spyOn(vaccineApi, 'updateVaccine');
    render(<MemoryRouter initialEntries={['/vaccines/70/edit']}><Routes>
      <Route path="/vaccines/:id/edit" element={<VaccineForm mode="edit" />} />
    </Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('textbox', { name: /対象名/ })).toHaveValue('名号未登録'));
    expect(screen.queryByRole('button', { name: '台帳の名号を入力欄に反映' })).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  function renderEdit() {
    vi.spyOn(vaccineApi, 'getVaccine').mockResolvedValue({
      id: 123, targetType: '成牛', targetNumber: '9130', targetName: 'はな',
      vaccineName: '5種混合', vaccineCost: '2500', paymentMethod: '現金払い', vaccinationDate: '2026-11-01',
      nextDueDate: '2027-11-01', status: '接種済み', note: '保存済みの内容',
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MemoryRouter initialEntries={['/vaccines/123/edit']}><Routes>
      <Route path="/vaccines/:id/edit" element={<VaccineForm mode="edit" />} />
      <Route path="/vaccines" element={<div>ワクチン一覧へ戻った</div>} />
    </Routes></MemoryRouter>);
  }

  it('削除失敗時は理由を表示し編集画面と入力内容を残す', async () => {
    const deletion = vi.spyOn(vaccineApi, 'deleteVaccine').mockRejectedValue(new TypeError('fixture: offline'));
    const user = userEvent.setup();
    renderEdit();
    await user.click(await screen.findByRole('button', { name: '削除' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('ワクチン記録の削除を確認できませんでした');
    expect(screen.getByLabelText('ワクチン名')).toHaveValue('5種混合');
    expect(screen.getByLabelText('メモ')).toHaveValue('保存済みの内容');
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
    expect(screen.queryByText('ワクチン一覧へ戻った')).not.toBeInTheDocument();
    expect(deletion).toHaveBeenCalledExactlyOnceWith(123);
  });

  it.each(['削除済み', '原本変更'])('保存応答で%sの競合を確認したら経費を更新せずフォームに理由を残す', async reason => {
    const conflict = new vaccineApi.VaccineSyncConflictError(`ワクチン記録は${reason}のため保存を完了できませんでした。`);
    const update = vi.spyOn(vaccineApi, 'updateVaccine').mockRejectedValue(conflict);
    const user = userEvent.setup();
    renderEdit();
    await user.click(await screen.findByRole('button', { name: '保存' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(conflict.message);
    expect(update).toHaveBeenCalledOnce();
    expect(expensesApi.upsertExpenseBySource).not.toHaveBeenCalled();
    expect(expensesApi.deleteExpenseBySource).not.toHaveBeenCalled();
    expect(screen.queryByText('ワクチン一覧へ戻った')).not.toBeInTheDocument();
    expect(screen.getByLabelText('ワクチン名')).toHaveValue('5種混合');
    expect(screen.getByLabelText('ワクチン費用（円）')).toHaveValue(2500);
  });

  it('記録削除後に経費だけ残った場合は明示し削除済み記録を保存し直せない', async () => {
    vi.spyOn(vaccineApi, 'deleteVaccine').mockRejectedValue(new vaccineApi.VaccineExpenseCleanupError());
    const update = vi.spyOn(vaccineApi, 'updateVaccine');
    const user = userEvent.setup();
    renderEdit();
    await user.click(await screen.findByRole('button', { name: '削除' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('ワクチン記録の削除は完了しましたが、関連経費の削除を完了できませんでした');
    const save = screen.getByRole('button', { name: '保存' });
    expect(save).toBeDisabled();
    expect(screen.getByRole('button', { name: '削除' })).toBeDisabled();
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: '戻る' })).toBeInTheDocument();
  });

  it('削除処理中の再削除と保存を止め成功後だけ一覧へ戻る', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>(done => { resolve = done; });
    const deletion = vi.spyOn(vaccineApi, 'deleteVaccine').mockReturnValue(pending);
    const update = vi.spyOn(vaccineApi, 'updateVaccine');
    const user = userEvent.setup();
    renderEdit();
    await user.click(await screen.findByRole('button', { name: '削除' }));
    expect(screen.getByRole('button', { name: '削除中...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(deletion).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
    await act(async () => { resolve(); await pending; });
    expect(await screen.findByText('ワクチン一覧へ戻った')).toBeInTheDocument();
  });
});
