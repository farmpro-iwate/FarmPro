import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeedInventoryStocktakePage } from './FeedInventoryStocktakePage';
import * as inventoryApi from '../services/feedInventoryApi';

vi.mock('../services/useFeedQrAccess', () => ({ useFeedQrAccess: () => ({ available: true, owner: true }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function setup(params: string) {
  const base = { ...inventoryApi.emptyFeedInventoryInput, quantity: '2', feedName: '試験飼料 & A',
    transactionDate: '2026-12-01', createdAt: '', updatedAt: '' };
  vi.spyOn(inventoryApi, 'getFeedInventoryList').mockResolvedValue([
    { ...base, id: 'bag', unit: '袋', bagWeightKg: '20', totalWeightKg: '40' },
    { ...base, id: 'roll', unit: 'ロール' },
    { ...base, id: 'count', unit: '個' },
  ]);
  render(<MemoryRouter initialEntries={['/feed-inventory/stocktake' + params]}><FeedInventoryStocktakePage /></MemoryRouter>);
}
describe('在庫カードからの棚卸', () => {
  it.each(['kg', 'ロール', '個'])('カードの単位 %s で飼料を選択し、月末実在庫を入力できる', async unit => {
    setup('?' + new URLSearchParams({ source: 'inventory-card', feedName: '試験飼料 & A', unit }));
    expect(await screen.findByDisplayValue('試験飼料 & A（' + unit + '）')).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: '月末実在庫（' + unit + '）' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '棚卸を確定' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'QRで棚卸する' })).not.toBeInTheDocument();
  });
  it('未知の飼料・単位を選択してもゼロ在庫として確定しない', async () => {
    setup('?source=inventory-card&feedName=unknown&unit=kg');
    expect(await screen.findByText('選択した飼料・単位の帳簿記録を確認できません。在庫管理へ戻って再確認してください。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '棚卸を確定' })).toBeDisabled();
  });
  it('月末棚卸の通常入口にもQRを表示しない', async () => {
    setup('');
    expect(await screen.findByText('今回確認済み：0 / 3品目・単位（未確認は変更しません）')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'QRで棚卸する' })).not.toBeInTheDocument();
  });
});
