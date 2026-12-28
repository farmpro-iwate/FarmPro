import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FeedInventoryList } from './FeedInventoryList';
import * as inventoryApi from '../services/feedInventoryApi';

vi.mock('../components/FeedPurchaseExpenseDialog', () => ({
  FeedPurchaseExpenseDialog: ({ record, onClose }: any) => record ? (
    <div role="dialog" aria-label="飼料購入の経費確認">
      <span>{record.feedName}の購入金額 {record.totalPrice}円</span>
      <button onClick={onClose}>閉じる</button>
    </div>
  ) : null,
}));

beforeEach(() => {
  vi.restoreAllMocks();
  const base = { ...inventoryApi.emptyFeedInventoryInput, quantity: '2', totalPrice: '2200',
    taxExcludedPrice: '2000', supplier: '検証用飼料店',
    createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' };
  vi.spyOn(inventoryApi, 'getFeedInventoryList').mockResolvedValue([
    { ...base, id: 'purchase-fixture', transactionDate: '2026-11-04', feedName: '購入飼料' },
    { ...base, id: 'outbound-fixture', transactionDate: '2026-11-03', feedName: '使用飼料', transactionType: '出庫' },
    { ...base, id: 'homegrown-fixture', transactionDate: '2026-11-02', feedName: '自家製牧草', sourceType: 'homegrown' },
    { ...base, id: 'adjustment-fixture', transactionDate: '2026-11-01', feedName: '棚卸飼料', transactionType: '調整' },
  ]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('過去の購入入庫から経費を確認でき、出庫・自家製・調整には登録入口を出さない', async () => {
  const user = userEvent.setup();
  const save = vi.spyOn(inventoryApi, 'createFeedInventory');
  const update = vi.spyOn(inventoryApi, 'updateFeedInventory');
  render(<MemoryRouter><FeedInventoryList /></MemoryRouter>);
  await screen.findAllByRole('button', { name: 'その他の操作' });
  await user.click(screen.getAllByRole('button', { name: 'その他の操作' })[0]);
  await user.click(screen.getByRole('menuitem', { name: '経費を確認・登録' }));
  expect(screen.getByRole('dialog', { name: '飼料購入の経費確認' })).toBeInTheDocument();
  expect(screen.getByText('購入飼料の購入金額 2200円')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '閉じる' }));

  for (const index of [1, 2, 3]) {
    await user.click(screen.getAllByRole('button', { name: 'その他の操作' })[index]);
    expect(screen.queryByRole('menuitem', { name: '経費を確認・登録' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '記録を修正' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
  }
  expect(save).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

it('rechecks on foreground, shows retry only on failed reception and hides it on success', async () => {
  const user = userEvent.setup();
  const get = vi.mocked(inventoryApi.getFeedInventoryList);
  const records = await get();
  get.mockClear();
  get.mockImplementationOnce(async warning => {
    warning?.('飼料在庫の同期を確認できませんでした。端末の記録を表示しています。');
    return records;
  });
  render(<MemoryRouter><FeedInventoryList /></MemoryRouter>);
  await screen.findByRole('button', { name: '再確認' });
  expect(screen.getAllByText('購入飼料').length).toBeGreaterThan(0);
  await user.click(screen.getByRole('button', { name: '再確認' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '再確認' })).not.toBeInTheDocument());
  expect(get).toHaveBeenCalledTimes(2);
  act(() => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole('button', { name: '再確認' })).not.toBeInTheDocument();
});


it('在庫カードの入出庫は選択した飼料・単位を既存フォームへ引き継ぎ、修正は完全一致の履歴だけを表示する', async () => {
  const user = userEvent.setup();
  const base = { ...inventoryApi.emptyFeedInventoryInput, quantity:'2',
    createdAt:'2026-12-01T00:00:00Z', updatedAt:'2026-12-01T00:00:00Z' };
  const make = (id:string, feedName:string, unit:string, transactionDate:string, bagWeightKg='') =>
    ({...base,id,feedName,unit,transactionDate,bagWeightKg});
  vi.mocked(inventoryApi.getFeedInventoryList).mockResolvedValue([
    make('kg','試験飼料 & A','kg','2026-12-05'),
    make('bag','試験飼料 & A','袋','2026-12-04','20'),
    make('roll','試験飼料 & A','ロール','2026-12-03'),
    make('count','試験飼料 & A','個','2026-12-02'),
    make('other','試験飼料 & A 補助','kg','2026-12-01'),
  ]);
  const create = vi.spyOn(inventoryApi,'createFeedInventory');
  const update = vi.spyOn(inventoryApi,'updateFeedInventory');
  render(<MemoryRouter><FeedInventoryList /></MemoryRouter>);
  const link = await screen.findByRole('link',{name:'試験飼料 & A（kg）の入庫'});
  const query = new URL(link.getAttribute('href')!, 'https://example.invalid').searchParams;
  expect(Object.fromEntries(query)).toEqual({source:'inventory-card',feedName:'試験飼料 & A',unit:'kg',bagWeightKg:'20'});
  for (const unit of ['kg','ロール','個']) {
    const stocktake = screen.getByRole('link',{name:`試験飼料 & A（${unit}）の棚卸`});
    const target = new URL(stocktake.getAttribute('href')!, 'https://example.invalid');
    expect(target.pathname).toBe('/feed-inventory/stocktake');
    expect(Object.fromEntries(target.searchParams)).toEqual({source:'inventory-card',feedName:'試験飼料 & A',unit});
  }
  expect(screen.queryByRole('link',{name:'月末棚卸'})).not.toBeInTheDocument();
  expect(screen.queryByText('全飼料の月末確認は「月末棚卸」から進められます。',{exact:false})).not.toBeInTheDocument();
  expect(screen.queryByText('飼料QRを読み取る')).not.toBeInTheDocument();
  expect(screen.queryByText('飼料QR発行・印刷')).not.toBeInTheDocument();
  const outbound = screen.getByRole('link',{name:'試験飼料 & A（ロール）の出庫'});
  expect(new URL(outbound.getAttribute('href')!, 'https://example.invalid').searchParams.get('mode')).toBe('use');
  await user.click(screen.getByRole('button',{name:'試験飼料 & A（kg）の修正'}));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getAllByRole('link').map(x=>x.getAttribute('href'))).toEqual(['/feed-inventory/kg/edit','/feed-inventory/bag/edit']);
  await user.click(within(dialog).getByRole('button',{name:'閉じる'}));
  await user.click(await screen.findByRole('button',{name:'試験飼料 & A（個）の修正'}));
  expect(within(screen.getByRole('dialog')).getAllByRole('link').map(x=>x.getAttribute('href'))).toEqual(['/feed-inventory/count/edit']);
  expect(create).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

it('shows signed stock and uncertain instead of misleading cost after an inventory shortage, without hiding movements', async () => {
  const base={...inventoryApi.emptyFeedInventoryInput,feedName:'残高確認飼料',createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z'};
  const rows = [
    {...base,id:'in',transactionDate:'2026-11-01',quantity:'10',totalPrice:'1000'},
    {...base,id:'out-a',transactionDate:'2026-11-02',transactionType:'出庫',quantity:'7'},
    {...base,id:'out-b',transactionDate:'2026-11-02',transactionType:'出庫',quantity:'7'},
    {...base,id:'restock',transactionDate:'2026-11-03',quantity:'10',totalPrice:'1200'},
  ];
  vi.mocked(inventoryApi.getFeedInventoryList).mockResolvedValue(rows);
  render(<MemoryRouter><FeedInventoryList /></MemoryRouter>);
  expect(await screen.findByText('過去に在庫が不足しています。入庫日・数量を確認してください。金額は未確定です。')).toBeInTheDocument();
  expect(screen.getByText('6kg')).toBeInTheDocument();
  expect(screen.getAllByText('未確定')).toHaveLength(10);
  // Both desktop table and responsive mobile record cards remain rendered.
  expect(screen.getAllByRole('button',{name:'その他の操作'})).toHaveLength(rows.length * 2);
});

it('shows exact reviewed recovery amount and never commits before explicit confirmation',async()=>{
 const user=userEvent.setup();
 const base={...inventoryApi.emptyFeedInventoryInput,feedName:'復旧試験',createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z'};
 const out={...base,id:'out',transactionDate:'2026-11-02',transactionType:'出庫',quantity:'12',costing:{
  targetType:'farm' as const,allocationMethod:'none' as const,costUnit:'kg',usedQuantity:12,usedCost:0,averageUnitCost:0,valuationIssue:'stock-shortage' as const,allocations:[],calculatedAt:'2026-11-02'}};
 const rows=[{...base,id:'in',transactionDate:'2026-11-01',quantity:'20',totalPrice:'2000'},out];
 vi.mocked(inventoryApi.getFeedInventoryList).mockResolvedValue(rows);
 const preview=vi.spyOn(inventoryApi,'previewFeedValuationRecovery').mockResolvedValue({feedName:'復旧試験',unit:'kg',expected:[],changes:[{id:'out',usedCost:1200,averageUnitCost:100}],localRows:rows,dbName:'fixture',plan:'free',identity:'fixture'});
 const commit=vi.spyOn(inventoryApi,'confirmFeedValuationRecovery').mockResolvedValue(undefined);
 render(<MemoryRouter><FeedInventoryList/></MemoryRouter>);
 await user.click(await screen.findByRole('button',{name:'使用金額を確認'}));
 expect(await screen.findByText('2026-11-02 出庫 12kg：1,200円')).toBeInTheDocument();
 expect(preview).toHaveBeenCalledTimes(1);expect(commit).not.toHaveBeenCalled();
 await user.click(screen.getByRole('button',{name:'金額を確定'}));
 expect(commit).toHaveBeenCalledTimes(1);
});

it('shows farmer-facing amounts for weight, roll and count stock without changing the tax-exclusive values', async () => {
  const base={...inventoryApi.emptyFeedInventoryInput,transactionDate:'2026-11-01',quantity:'10',
    totalPrice:'1100',taxExcludedPrice:'1000',createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z'};
  vi.mocked(inventoryApi.getFeedInventoryList).mockResolvedValue([
    {...base,id:'kg',feedName:'購入飼料kg',unit:'kg'},
    {...base,id:'roll',feedName:'牧草ロール',unit:'ロール',sourceType:'homegrown'},
    {...base,id:'count',feedName:'購入飼料個',unit:'個'},
  ]);
  render(<MemoryRouter><FeedInventoryList /></MemoryRouter>);
  expect(await screen.findAllByText('平均単価（税抜）')).toHaveLength(3);
  expect(screen.getAllByText('在庫金額（税抜）')).toHaveLength(3);
  expect(screen.getByText('100円/kg')).toBeInTheDocument();
  expect(screen.getByText('100円/ロール')).toBeInTheDocument();
  expect(screen.getByText('100円/個')).toBeInTheDocument();
  expect(screen.getAllByText('1,000円')).toHaveLength(3);
  expect(screen.queryByRole('button',{name:'使用金額を確認'})).not.toBeInTheDocument();
});

it('未入力の購入金額と明示0円を区別し、未解消の不足に金額確認ボタンを出さない',async()=>{
 const base={...inventoryApi.emptyFeedInventoryInput,transactionDate:'2026-11-01',quantity:'10',
  createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z'};
 vi.mocked(inventoryApi.getFeedInventoryList).mockResolvedValue([
  {...base,id:'unknown',feedName:'金額不明',totalPrice:''},
  {...base,id:'zero',feedName:'無料飼料',totalPrice:'0',taxExcludedPrice:'0'},
  {...base,id:'short-in',feedName:'不足飼料',totalPrice:'1000'},
  {...base,id:'short-out',feedName:'不足飼料',transactionDate:'2026-11-02',transactionType:'出庫',quantity:'12',
    costing:{targetType:'farm',allocationMethod:'none',costUnit:'kg',usedQuantity:12,usedCost:0,averageUnitCost:0,valuationIssue:'stock-shortage',allocations:[],calculatedAt:'2026-11-02'}}
 ]);
 render(<MemoryRouter><FeedInventoryList/></MemoryRouter>);
 expect(await screen.findByText('0円/kg')).toBeInTheDocument();
 expect(screen.getAllByText('未確定').length).toBeGreaterThan(0);
 expect(screen.queryByRole('button',{name:'使用金額を確認'})).not.toBeInTheDocument();
});
