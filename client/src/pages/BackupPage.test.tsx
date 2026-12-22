import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFarmProBackupFile } from '../storage/backup-import';
import { restoreFarmProBackup } from '../storage/backup-restore';
import { FARM_PRO_DB_VERSION, FARM_PRO_STORE_NAMES } from '../storage/db';
import type { FarmProBackup } from '../storage/backup';
import { BackupPage } from './BackupPage';

vi.mock('../storage/backup-import', () => ({
  readFarmProBackupFile: vi.fn(),
}));

vi.mock('../storage/backup-restore', () => ({
  restoreFarmProBackup: vi.fn(),
}));

function createValidBackup(): FarmProBackup {
  const stores = Object.fromEntries(
    FARM_PRO_STORE_NAMES.map((storeName) => [storeName, []]),
  ) as unknown as FarmProBackup['stores'];

  return {
    format: 'farmpro-backup',
    schemaVersion: FARM_PRO_DB_VERSION,
    appVersion: '1.0.0',
    exportedAt: '2026-07-19T08:00:00.000Z',
    stores,
  };
}

async function prepareRestoreConfirmation() {
  const user = userEvent.setup();
  const backup = createValidBackup();
  const backupFile = new File(
    [JSON.stringify(backup)],
    'farmpro-backup.json',
    { type: 'application/json' },
  );

  vi.mocked(readFarmProBackupFile).mockResolvedValue(backup);

  render(<MemoryRouter><BackupPage /></MemoryRouter>);

  const fileInput = document.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;

  await user.upload(fileInput, backupFile);

  const restoreButton = await screen.findByRole('button', {
    name: 'この内容で復元する',
  });

  return { user, backup, restoreButton };
}

describe('BackupPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem('farmpro.authUser');
  });

  it('農場管理者は外部ブラウザを開かず既存画面内で整理ページへ移動できる', async () => {
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({ id: 'test-owner', farmId: 'test-farm', name: 'Test', role: 'owner', active: true, plan: 'standard' }));
    const user = userEvent.setup();
    function Result() { const location = useLocation(); return <div>{location.pathname + location.search}</div>; }
    render(<MemoryRouter initialEntries={['/backups']}><Routes><Route path="/backups" element={<BackupPage />} /><Route path="/device-sync" element={<Result />} /></Routes></MemoryRouter>);
    const link = screen.getByRole('link', { name: '照合済み端末記録の整理' });
    expect(link.getAttribute('target')).toBeNull();
    await user.click(link);
    expect(screen.getByText('/device-sync?repair=legacy')).toBeInTheDocument();
    expect(restoreFarmProBackup).not.toHaveBeenCalled();
  });
  it.each([{ role: 'member', plan: 'standard' }, { role: 'owner', plan: 'free' }])('対象外のユーザーには整理へのリンクを表示しない %j', ({role, plan}) => {
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({ id: 'test-user', farmId: 'test-farm', name: 'Test', role, active: true, plan }));
    render(<MemoryRouter><BackupPage /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: '照合済み端末記録の整理' })).toBeNull();
  });
  it('復元確認でキャンセルした場合は復元しない', async () => {
    const { user, restoreButton } = await prepareRestoreConfirmation();

    vi.spyOn(window, 'confirm').mockReturnValue(false);

    await user.click(restoreButton);

    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(restoreFarmProBackup).not.toHaveBeenCalled();
  });

  it('復元確認でOKした場合は復元する', async () => {
    const { user, backup, restoreButton } = await prepareRestoreConfirmation();

    vi.mocked(restoreFarmProBackup).mockResolvedValue();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await user.click(restoreButton);

    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(restoreFarmProBackup).toHaveBeenCalledWith(backup);
  });
});
