import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalfList } from './CalfList';
import * as calfApi from '../services/calfApi';
import * as cattleApi from '../services/api';
import * as calvingApi from '../services/calvingsApi';
import * as storage from '../storage/repository';

vi.mock('../components/CalfCertificateEntry', () => ({ CalfCertificateEntry: () => null }));

const base = { sex: '雌', motherName: '', birthday: '2026-01-01', managementStatus: '販売済み', createdAt: '2026-01-01' };
const confirmed = { ...base, id: 1, calfNumber: '6408', name: '販売確認牛' };
const testCalf = { ...base, id: 2, calfNumber: '0000', name: 'テスト子牛001' };
const resident = { ...base, id: 3, calfNumber: '6409', name: '在籍牛', managementStatus: '育成中' };
const sales = [{ id: 'sale-1', targetType: '子牛', status: '販売済み', targetNumber: '6408', birthday: '2026-01-01' }];

describe('販売済み子牛の状態訂正', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([confirmed, testCalf, resident] as any);
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([] as any);
    vi.spyOn(calvingApi, 'getCalfRecoveryCandidates').mockResolvedValue([]);
    vi.spyOn(storage, 'getAllRecords').mockResolvedValue(sales as any);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => cleanup());
  it('販売済みには確認済みだけが表示され、未確認牛の操作から削除できる', async () => {
    const user = userEvent.setup();
    const del = vi.spyOn(calfApi, 'deleteCalf').mockResolvedValue(undefined);
    render(<MemoryRouter initialEntries={['/calves?state=sold']}><CalfList /></MemoryRouter>);
    await screen.findByRole('button', { name: '販売確認牛の操作' });
    expect(screen.queryByText('テスト子牛001')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '販売確認牛の操作' }));
    expect(screen.queryByRole('menuitem', { name: '削除' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '在籍に戻す' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('link', { name: /販売記録未確認 1頭を確認/ }));
    await user.click(await screen.findByRole('button', { name: 'テスト子牛001の操作' }));
    expect(screen.getByRole('menuitem', { name: '在籍に戻す' })).toBeEnabled();
    await user.click(screen.getByRole('menuitem', { name: '削除' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(2, { unconfirmedSoldHistory: true, expected: expect.objectContaining({ id: 2, calfNumber: '0000' }) }));
  });
  it('未確認牛を復帰でき、確認済み販売牛は復帰・削除を出さない', async () => {
    const user = userEvent.setup();
    const restore = vi.spyOn(calfApi, 'restoreUnconfirmedSoldCalf').mockResolvedValue({ ...testCalf, managementStatus: '育成中' } as any);
    render(<MemoryRouter initialEntries={['/calves?state=unconfirmed-sale']}><CalfList /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: 'テスト子牛001の操作' }));
    await user.click(screen.getByRole('menuitem', { name: '在籍に戻す' }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith('2', expect.objectContaining({ id: 2, calfNumber: '0000' })));
  });
});
