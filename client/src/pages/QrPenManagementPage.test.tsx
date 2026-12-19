import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QrPenManagementPage } from './QrPenManagementPage';
import type { QrPenManagementSnapshot } from '../services/qrPenManagementApi';
const mocks = vi.hoisted(() => ({ load: vi.fn(), create: vi.fn(), move: vi.fn(), current: vi.fn() }));
vi.mock('../services/qrPenManagementApi', () => ({
  getQrPenManagementSnapshot: mocks.load, createQrManagementPen: mocks.create, moveQrManagementAnimal: mocks.move,
  isQrPenSessionCurrent: mocks.current, qrCandidateKey: (a: { kind: string; id: string }) => a.kind + ':' + a.id,
}));
const pen1 = '11111111-1111-4111-8111-111111111111', pen2 = '22222222-2222-4222-8222-222222222222';
const remoteId = 'qra1_' + 'a'.repeat(64);
const fixture: QrPenManagementSnapshot = {
  revision: 5, session: { userId: 'owner', farmId: 'fixture', token: 'fixture-token', plan: 'standard', role: 'owner' },
  pens: [
    { id: pen1, name: '第1牛房', placementCount: 1, unverifiedCount: 0 },
    { id: pen2, name: '第2牛房', placementCount: 0, unverifiedCount: 0 },
  ],
  animals: [{ id: remoteId, syncId: 'ear:9001', localId: 77, kind: 'cattle', earTag: '9001', identificationNumber: 'official-9001', name: 'さくら',
    birthday: '2020-01-01', sex: '雌', fromPenId: pen1, active: true, canPlace: true }],
  excludedCount: 1,
};
beforeEach(() => {
  vi.resetAllMocks(); mocks.current.mockReturnValue(true); mocks.load.mockResolvedValue(fixture);
  mocks.create.mockResolvedValue(undefined); mocks.move.mockResolvedValue(undefined);
});
afterEach(cleanup);
const open = () => render(<MemoryRouter><QrPenManagementPage /></MemoryRouter>);
async function chooseMove() {
  await screen.findByText('登録済みの牛房（2件）');
  fireEvent.change(screen.getByLabelText('移動する個体'), { target: { value: 'cattle:' + remoteId } });
  fireEvent.change(screen.getByLabelText('移動先'), { target: { value: pen2 } });
  fireEvent.click(screen.getByRole('button', { name: '配置・移動内容を確認' }));
  return screen.getByRole('dialog');
}
describe('QR pen management screen', () => {
  it('creates a named pen only after explicit review and then reloads the latest roster', async () => {
    open(); await screen.findByText('登録済みの牛房（2件）');
    fireEvent.change(screen.getByLabelText('牛房名'), { target: { value: '第3牛房' } });
    fireEvent.click(screen.getByRole('button', { name: '作成内容を確認' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('牛房名：第3牛房')).toBeInTheDocument();
    expect(mocks.create).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '確認して保存' }));
    expect(await screen.findByText('牛房を登録しました。')).toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(fixture, '第3牛房');
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });
  it('shows the physical animal and the current and next pen before saving a move', async () => {
    open();
    let dialog = await chooseMove();
    expect(within(dialog).getByText(/耳標 9001.*さくら/)).toBeInTheDocument();
    expect(within(dialog).getByText('現在：第1牛房')).toBeInTheDocument();
    expect(within(dialog).getByText('変更後：第2牛房')).toBeInTheDocument();
    expect(mocks.move).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消し' }));
    expect(mocks.move).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: '配置・移動内容を確認' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '確認して保存' }));
    expect(await screen.findByText('牛房の配置を保存しました。')).toBeInTheDocument();
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith(fixture, fixture.animals[0], pen2);
  });
  it('invalidates a stale screen when a move conflicts and never silently retries it', async () => {
    mocks.move.mockRejectedValueOnce(new Error('牛房が更新されました。最新の一覧を確認してください。'));
    open(); const dialog = await chooseMove();
    fireEvent.click(within(dialog).getByRole('button', { name: '確認して保存' }));
    expect(await screen.findByText('牛房が更新されました。最新の一覧を確認してください。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '配置・移動内容を確認' })).not.toBeInTheDocument();
    expect(mocks.move).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledTimes(1);
  });
  it('gives members read-only access and hides management controls when entitlement is denied', async () => {
    mocks.load.mockResolvedValueOnce({ ...fixture, session: { ...fixture.session, role: 'member' } });
    open(); await screen.findByText('登録済みの牛房（2件）');
    expect(screen.getByText(/代表者のみ行えます/)).toBeInTheDocument();
    expect(screen.queryByLabelText('牛房名')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '配置・移動内容を確認' })).not.toBeInTheDocument();
    cleanup();
    mocks.load.mockRejectedValueOnce(new Error('有効なQR管理オプションが必要です。'));
    open();
    expect(await screen.findByText('有効なQR管理オプションが必要です。')).toBeInTheDocument();
    expect(screen.queryByLabelText('牛房名')).not.toBeInTheDocument();
  });
});
