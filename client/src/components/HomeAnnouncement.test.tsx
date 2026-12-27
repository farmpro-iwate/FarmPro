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
    expect(announcement.getByRole('heading', { name: '任意の利用状況集計について' })).toBeVisible();
    expect(announcement.getByText('Free版の使いやすさやStandard版の案内を改善するため、利用状況を集計します。Free登録数は既存アカウント情報から集計し、その他の計測は初期状態OFFで、本人の同意がある場合だけ行います。')).toBeVisible();
    expect(announcement.getByText('牛の登録有無・繁殖雌牛10頭上限の到達有無・記録保存日・Standard案内の閲覧・確認できた移行日を計測します。牛の個体情報、農場の経営情報、記録内容は収集しません。')).toBeVisible();
    expect(announcement.getByText('設定画面の「利用状況の集計」で詳細を確認でき、同意・取消は任意です。同意しなくても機能・料金・利用条件は変わりません。')).toBeVisible();
    expect(announcement.getByRole('heading', { name: '飼料在庫管理が使いやすくなりました' })).toBeVisible();
    expect(announcement.getByText('在庫状況の各カードから入庫・出庫・記録の修正・棚卸ができます。QRの発行や読み取りは不要です。')).toBeVisible();
    expect(announcement.getByText('月末棚卸も各飼料カードから行えます。これまでの飼料記録と発行済みQRは保持されます。')).toBeVisible();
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

