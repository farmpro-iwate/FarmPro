import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HomeAnnouncement } from './HomeAnnouncement';

const consentTitle = '任意の利用状況集計について';
const feedTitle = '飼料在庫管理が使いやすくなりました';
const qrTitle = 'QR管理を開始しました';

function renderHome(now = '2027-01-02T12:00:00+09:00') {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  return render(<MemoryRouter><Routes>
    <Route path="/" element={<HomeAnnouncement />} />
    <Route path="/settings" element={<h1>設定画面</h1>} />
  </Routes></MemoryRouter>);
}
function header(title: string) {
  return screen.getByRole('button', { name: new RegExp(title) });
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('HomeAnnouncement', () => {
  it('initially shows exactly three collapsed headlines and no links or detail', () => {
    renderHome();
    const notices = screen.getAllByRole('region', { name: 'お知らせ' });
    expect(notices).toHaveLength(1);
    const announcement = within(notices[0]);
    expect(announcement.getByRole('heading', { name: 'お知らせ' })).toBeVisible();
    expect(announcement.getAllByRole('button')).toHaveLength(3);
    for (const title of [consentTitle, feedTitle, qrTitle]) {
      const button = header(title);
      expect(button).toBeVisible();
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(document.getElementById(button.getAttribute('aria-controls')!)).not.toBeVisible();
    }
    expect(announcement.queryByRole('link')).not.toBeInTheDocument();
    expect(announcement.queryByText(/Free版の使いやすさ/)).not.toBeInTheDocument();
    expect(announcement.queryByText(/在庫状況の各カード/)).not.toBeInTheDocument();
    expect(announcement.queryByText('880円')).not.toBeInTheDocument();
  });

  it('expands inline and independently, then collapses without a route or consent mutation', () => {
    renderHome();
    const consent = header(consentTitle);
    fireEvent.click(consent);
    expect(consent).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Free版の使いやすさやStandard版の案内を改善するため、利用状況を集計します。Free登録数は既存アカウント情報から集計し、その他の計測は初期状態OFFで、本人の同意がある場合だけ行います。')).toBeVisible();
    expect(screen.getByText('牛の登録有無・繁殖雌牛10頭上限の到達有無・記録保存日・Standard案内の閲覧・確認できた移行日を計測します。牛の個体情報、農場の経営情報、記録内容は収集しません。')).toBeVisible();
    expect(screen.getByText('設定画面の「利用状況の集計」で詳細を確認でき、同意・取消は任意です。同意しなくても機能・料金・利用条件は変わりません。')).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(header(feedTitle)).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(header(feedTitle));
    expect(screen.getByText('在庫状況の各カードから入庫・出庫・記録の修正・棚卸ができます。QRの発行や読み取りは不要です。')).toBeVisible();
    expect(screen.getByText('月末棚卸も各飼料カードから行えます。これまでの飼料記録と発行済みQRは保持されます。')).toBeVisible();
    expect(consent).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(consent);
    expect(consent).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /利用状況の集計/ })).not.toBeInTheDocument();
    expect(header(feedTitle)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'お知らせ' })).toBeVisible();
  });

  it('supports keyboard activation and navigates to existing settings only on the explicit link', async () => {
    renderHome();
    const user = userEvent.setup();
    await user.tab();
    expect(header(consentTitle)).toHaveFocus();
    await user.keyboard('{Enter}');
    const settings = screen.getByRole('link', { name: '利用状況の集計（設定画面）へ' });
    expect(settings).toHaveAttribute('href', '/settings');
    await user.click(settings);
    expect(screen.getByRole('heading', { name: '設定画面' })).toBeVisible();
  });

  it('preserves QR explanation, pricing and the existing external comic link', () => {
    renderHome();
    fireEvent.click(header(qrTitle));
    expect(screen.getByText('牛房のQRをスマホで読み取ると、牛房の一覧から牛を選んでカルテを開けます。')).toBeVisible();
    expect(screen.getByText('Standard・Pro向けの有料オプション')).toBeVisible();
    expect(screen.getByText('880円', { exact: true })).toBeVisible();
    expect(screen.getByText('銀行振込：年額9,680円（税込）')).toBeVisible();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('4コマを見る');
    expect(links[0]).toHaveAttribute('href', 'https://farmpro-app.jp/#qr-comic');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.click(header(qrTitle));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows NEW only within the seven-day JST publication window', () => {
    renderHome('2027-01-02T23:59:59+09:00');
    expect(within(header(feedTitle)).getByText('NEW')).toBeVisible();
    expect(screen.getAllByText('NEW')).toHaveLength(1);
    expect(within(header(consentTitle)).queryByText('NEW')).not.toBeInTheDocument();
    expect(within(header(qrTitle)).queryByText('NEW')).not.toBeInTheDocument();
  });

  it('expires NEW at JST midnight on day eight', () => {
    renderHome('2027-01-03T00:00:00+09:00');
    expect(screen.queryByText('NEW')).not.toBeInTheDocument();
  });

  it('does not mark future-dated announcements NEW', () => {
    renderHome('2026-12-26T23:59:59+09:00');
    expect(within(header(feedTitle)).queryByText('NEW')).not.toBeInTheDocument();
    expect(within(header(consentTitle)).getByText('NEW')).toBeVisible();
  });
});
