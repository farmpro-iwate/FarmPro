import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LogoutPage } from './LogoutPage';
import * as authClient from '../services/authClient';

describe('LogoutPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('logoutを実行してログイン画面へ戻る', async () => {
    const logout = vi.spyOn(authClient, 'logout').mockResolvedValue(true);

    render(
      <MemoryRouter initialEntries={['/logout']}>
        <Routes>
          <Route path="/logout" element={<LogoutPage />} />
          <Route path="/login" element={<div>ログイン画面へ戻った</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(logout).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('ログイン画面へ戻った')).toBeInTheDocument();
  });

  it('通知解除に失敗してもログアウトは完了し、端末設定の案内を出す', async () => {
    vi.spyOn(authClient, 'logout').mockResolvedValue(false);
    render(
      <MemoryRouter initialEntries={['/logout']}>
        <Routes><Route path="/logout" element={<LogoutPage />} /><Route path="/login" element={<div>ログイン</div>} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('端末通知の停止またはLINE本人確認の終了を確認できませんでした');
    expect(screen.getByRole('link', { name: 'ログイン画面へ' })).toBeInTheDocument();
  });
});

