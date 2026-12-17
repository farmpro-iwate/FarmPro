import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SafeTreatmentDeleteButton } from './SafeTreatmentDeleteButton';
import * as api from '../services/treatmentApi';
import * as safe from '../utils/safeTreatmentDeletion';

vi.mock('../services/treatmentApi', () => ({
  getTreatment: vi.fn(),
  getTreatmentSyncContext: vi.fn(),
  assertTreatmentSyncContext: vi.fn(),
}));
vi.mock('../utils/safeTreatmentDeletion', () => ({
  deleteTreatmentSafely: vi.fn(),
  checkRelatedExpenseDeletion: vi.fn(),
  deleteRelatedExpenses: vi.fn(),
  EXPENSE_CLEANUP_ERROR: '関連経費を削除できませんでした。',
}));

const row = {
  id: 9084, syncRecordId: 'care-9084', targetNumber: '9084',
  targetName: 'さちこ', treatmentDate: '2026-06-29',
};
const context = { farmId: 'farm-a', userId: 'user-a', token: null, cloudEnabled: false, planId: 'free' };

describe('animal card treatment deletion safeguards', () => {
  beforeEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.mocked(api.getTreatmentSyncContext).mockReturnValue(context);
    vi.mocked(api.getTreatment).mockResolvedValue(row as any);
    vi.mocked(safe.deleteTreatmentSafely).mockResolvedValue({ deleted: true, cleanupPending: false });
    vi.mocked(safe.checkRelatedExpenseDeletion).mockResolvedValue(undefined);
    vi.mocked(safe.deleteRelatedExpenses).mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('does not delete if the stored record belongs to a different cow', async () => {
    vi.mocked(api.getTreatment).mockResolvedValue({ ...row, targetNumber: '9999' } as any);
    const onDeleted = vi.fn();
    render(<SafeTreatmentDeleteButton row={row} onDeleted={onDeleted} />);
    await userEvent.click(screen.getByRole('button', { name: '削除の確認' }));
    expect(await screen.findByText(/個体または治療記録の内容が変わりました/)).toBeInTheDocument();
    expect(safe.deleteTreatmentSafely).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('on failed settled-expense preflight, retains the record on the card', async () => {
    vi.mocked(safe.deleteTreatmentSafely).mockRejectedValue(new Error('精算確定済みの関連経費があります'));
    const onDeleted = vi.fn();
    render(<SafeTreatmentDeleteButton row={row} onDeleted={onDeleted} />);
    await userEvent.click(screen.getByRole('button', { name: '削除の確認' }));
    expect(await screen.findByText(/精算確定済みの関連経費があります/)).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('removes a confirmed record only once after successful deletion', async () => {
    const onDeleted = vi.fn();
    render(<SafeTreatmentDeleteButton row={row} onDeleted={onDeleted} />);
    await userEvent.click(screen.getByRole('button', { name: '削除の確認' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('9084'));
    expect(safe.deleteTreatmentSafely).toHaveBeenCalledOnce();
  });

  it('retries only expense cleanup after partial deletion, never deletes treatment twice', async () => {
    vi.mocked(safe.deleteTreatmentSafely).mockResolvedValue({ deleted: true, cleanupPending: true });
    const onDeleted = vi.fn();
    render(<SafeTreatmentDeleteButton row={row} onDeleted={onDeleted} />);
    await userEvent.click(screen.getByRole('button', { name: '削除の確認' }));
    expect(await screen.findByRole('button', { name: '関連経費の削除を再確認' })).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '関連経費の削除を再確認' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('9084'));
    expect(safe.deleteRelatedExpenses).toHaveBeenCalledOnce();
    expect(safe.deleteTreatmentSafely).toHaveBeenCalledOnce();
  });
});
