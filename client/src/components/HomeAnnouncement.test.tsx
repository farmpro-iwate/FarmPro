import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HomeAnnouncement } from './HomeAnnouncement';

describe('HomeAnnouncement', () => {
  it('shows one current announcement directly, with only the comic linking to the sales site', () => {
    render(<HomeAnnouncement />);
    const notices = screen.getAllByRole('region', { name: 'お知らせ' });
    expect(notices).toHaveLength(1);
    const announcement = within(notices[0]);
    expect(announcement.getByRole('heading', { name: 'お知らせ' })).toBeVisible();
    expect(announcement.getByRole('heading', { name: '飼料QR管理を追加しました' })).toBeVisible();
    expect(announcement.getByText('飼料ごとのQRを発行・印刷し、保管場所に掲示。スマホで読み取ると在庫確認・入庫・出庫の登録ができます。')).toBeVisible();
    expect(announcement.getByText('既存のQR管理オプションに追加料金なしで含まれます。')).toBeVisible();
    expect(announcement.getByRole('heading', { name: 'QR管理を開始しました' })).toBeVisible();
    expect(announcement.getByText('牛房のQRをスマホで読み取ると、牛房の一覧から牛を選んでカルテを開けます。')).toBeVisible();
    expect(announcement.getByText('Standard・Pro向けの有料オプション')).toBeVisible();
    expect(announcement.getByText('880円', { exact: true })).toBeVisible();
    expect(announcement.getByText('銀行振込：年額9,680円（税込）')).toBeVisible();
    const links = announcement.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('4コマを見る');
    expect(links[0]).toHaveAttribute('href', 'https://farmpro-app.jp/#qr-comic');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(announcement.queryByRole('img')).not.toBeInTheDocument();
  });
});

