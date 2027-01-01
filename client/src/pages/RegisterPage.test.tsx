import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RegisterPage from './RegisterPage';
import * as authClient from '../services/authClient';
import * as settingsApi from '../services/settingsApi';

describe('RegisterPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => cleanup());

  it('登録情報を入力して確認コードを送信できる', async () => {
    const start = vi.spyOn(authClient, 'startFreeRegistration').mockResolvedValue({
      email: 'user@example.com',
    } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <RegisterPage />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/農場名/), '関口農場');
    await user.type(screen.getByLabelText(/お名前/), '関口');
    await user.type(screen.getByLabelText(/メールアドレス/), 'user@example.com');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'password123');

    await user.click(screen.getByRole('button', { name: '確認コードをメール送信' }));

    expect(start).toHaveBeenCalledWith({
      farmName: '関口農場',
      name: '関口',
      email: 'user@example.com',
      password: 'password123',
    });
    expect(await screen.findByLabelText(/6桁の確認コード/)).toBeInTheDocument();
    expect(screen.getByText('確認コードをメールで送信しました。メールに届いた6桁のコードを入力してください。')).toBeInTheDocument();
  });

  it('6桁コードを確認して農場設定へ反映しホームへ進む', async () => {
    vi.spyOn(authClient, 'startFreeRegistration').mockResolvedValue({ email: 'user@example.com' } as any);
    const verify = vi.spyOn(authClient, 'verifyFreeRegistration').mockResolvedValue({
      id: 'u1',
      email: 'user@example.com',
      name: '関口',
      farmName: '関口農場',
      plan: 'free',
    } as any);
    const sync = vi.spyOn(settingsApi, 'syncAccountToFarmSettings').mockResolvedValue(undefined as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/" element={<div>ホームへ進んだ</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/農場名/), '関口農場');
    await user.type(screen.getByLabelText(/お名前/), '関口');
    await user.type(screen.getByLabelText(/メールアドレス/), 'user@example.com');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'password123');
    await user.click(screen.getByRole('button', { name: '確認コードをメール送信' }));

    await user.type(await screen.findByLabelText(/6桁の確認コード/), '123456');
    await user.click(screen.getByRole('button', { name: '確認して無料利用を始める' }));

    expect(verify).toHaveBeenCalledWith('user@example.com', '123456');
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({
      email: 'user@example.com',
      farmName: '関口農場',
      plan: 'free',
    }));
    expect(await screen.findByText('ホームへ進んだ')).toBeInTheDocument();
  });

  it('確認コード再送信で新しいコード送信メッセージを表示する', async () => {
    const start = vi.spyOn(authClient, 'startFreeRegistration').mockResolvedValue({ email: 'user@example.com' } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <RegisterPage />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/農場名/), '関口農場');
    await user.type(screen.getByLabelText(/お名前/), '関口');
    await user.type(screen.getByLabelText(/メールアドレス/), 'user@example.com');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'password123');
    await user.click(screen.getByRole('button', { name: '確認コードをメール送信' }));

    await user.click(screen.getByRole('button', { name: '確認コードを再送信' }));

    expect(start).toHaveBeenCalledTimes(2);
    expect(screen.getByText('確認コードを再送信しました。新しく届いた6桁のコードを入力してください。')).toBeInTheDocument();
  });
  it('メール送信失敗時は確認コード入力へ進まずエラーを表示する', async () => {
    vi.spyOn(authClient, 'startFreeRegistration').mockRejectedValue(new Error('確認メールを送信できませんでした。時間をおいてもう一度お試しください'));
    const user = userEvent.setup();
    render(<MemoryRouter><RegisterPage /></MemoryRouter>);

    await user.type(screen.getByLabelText(/農場名/), 'テスト農場');
    await user.type(screen.getByLabelText(/お名前/), 'テスト担当');
    await user.type(screen.getByLabelText(/メールアドレス/), 'test@example.com');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'password123');
    await user.click(screen.getByRole('button', { name: '確認コードをメール送信' }));

    expect(await screen.findByText('確認メールを送信できませんでした。時間をおいてもう一度お試しください')).toBeInTheDocument();
    expect(screen.queryByLabelText(/6桁の確認コード/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '確認コードをメール送信' })).toBeEnabled();
  });

  it('確認コード再送信に失敗しても既存コード入力画面を保持し失敗を表示する', async () => {
    const start = vi.spyOn(authClient, 'startFreeRegistration')
      .mockResolvedValueOnce({ email: 'test@example.com' } as any)
      .mockRejectedValueOnce(new Error('確認メールを送信できませんでした'));
    const user = userEvent.setup();
    render(<MemoryRouter><RegisterPage /></MemoryRouter>);

    await user.type(screen.getByLabelText(/農場名/), 'テスト農場');
    await user.type(screen.getByLabelText(/お名前/), 'テスト担当');
    await user.type(screen.getByLabelText(/メールアドレス/), 'test@example.com');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'password123');
    await user.click(screen.getByRole('button', { name: '確認コードをメール送信' }));
    expect(await screen.findByLabelText(/6桁の確認コード/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '確認コードを再送信' }));

    expect(start).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('確認メールを送信できませんでした')).toBeInTheDocument();
    expect(screen.getByLabelText(/6桁の確認コード/)).toBeInTheDocument();
    expect(screen.queryByText(/確認コードを再送信しました/)).not.toBeInTheDocument();
  });

  it('送信中のフォーム重複発火を即時ガードする', async () => {
    let complete!: (result: any) => void;
    const pending = new Promise<any>(resolve => { complete = resolve; });
    const start = vi.spyOn(authClient, 'startFreeRegistration').mockReturnValue(pending);
    const user = userEvent.setup();
    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await user.type(screen.getByLabelText(/農場名/), '架空農場');
    await user.type(screen.getByLabelText(/お名前/), '試験');
    await user.type(screen.getByLabelText(/メールアドレス/), 'fixture@example.invalid');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'fixture-password');
    const form = screen.getByRole('button', { name: '確認コードをメール送信' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(start).toHaveBeenCalledTimes(1);
    complete({email:'fixture@example.invalid',verificationRequired:true});
    expect(await screen.findByLabelText(/6桁の確認コード/)).toBeInTheDocument();
  });

  it('再送制限中は入力済みコードを消さず確認を続けられる', async () => {
    vi.spyOn(authClient, 'startFreeRegistration')
      .mockResolvedValueOnce({email:'fixture@example.invalid',verificationRequired:true})
      .mockRejectedValueOnce(new Error('確認メールの再送信は1分ほど待ってからお試しください。'));
    const user = userEvent.setup();
    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await user.type(screen.getByLabelText(/農場名/), '架空農場');
    await user.type(screen.getByLabelText(/お名前/), '試験');
    await user.type(screen.getByLabelText(/メールアドレス/), 'fixture@example.invalid');
    await user.type(screen.getByLabelText(/パスワード（8文字以上）/), 'fixture-password');
    await user.click(screen.getByRole('button', {name:'確認コードをメール送信'}));
    const code = await screen.findByLabelText(/6桁の確認コード/);
    await user.type(code,'123456');
    await user.click(screen.getByRole('button', {name:'確認コードを再送信'}));
    expect(await screen.findByText(/確認メールの再送信は1分ほど待ってから/)).toBeInTheDocument();
    expect(code).toHaveValue('123456');
    expect(screen.getByRole('button',{name:'確認して無料利用を始める'})).toBeEnabled();
  });
});