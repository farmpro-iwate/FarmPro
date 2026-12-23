import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedSearchField } from './FeedSearchField';
import { getMasterList, getMasterListForPageOpen, createMaster, attachFeedBarcode } from '../services/masterApi';
import type { Master } from '../types/master';

vi.mock('../services/masterApi', () => ({
  getMasterList: vi.fn(),
  getMasterListForPageOpen: vi.fn(),
  createMaster: vi.fn(),
  attachFeedBarcode: vi.fn(),
}));
vi.mock('./FeedBarcodeCamera', () => ({
  FeedBarcodeCamera: ({ onScan }: { onScan: (value: string) => void }) =>
    <button type="button" onClick={() => onScan('4901234567894')}>試験用カメラ読み取り</button>,
}));
const code = '4901234567894';
const feed: Master = { category: 'feed', id: 1, name: '配合飼料A', code: 'internal-1', barcode: code,
  active: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(getMasterList).mockResolvedValue([]); });
afterEach(cleanup);

describe('feed inventory barcode workflow', () => {
  async function open(feeds: Master[]) {
    vi.mocked(getMasterListForPageOpen).mockResolvedValue(feeds);
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<FeedSearchField enableBarcode value="" onChange={onChange} />);
    const button = screen.getByRole('button', { name: 'バーコード読み取り' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    return { user, onChange };
  }
  it('selects an existing feed only after confirmation, without creating a master', async () => {
    const { user, onChange } = await open([feed]);
    await user.click(screen.getByRole('button', { name: '試験用カメラ読み取り' }));
    await screen.findByText(/登録済み：配合飼料A/);
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'この飼料を選択' }));
    expect(onChange).toHaveBeenCalledWith(feed.name);
    expect(createMaster).not.toHaveBeenCalled();
  });
  it('manual entry of an unknown code opens a new master with the code prefilled; no stock or master saved automatically', async () => {
    const { user, onChange } = await open([]);
    await user.type(screen.getByLabelText(/JANコード（8桁・13桁）/), code);
    await user.click(screen.getByRole('button', { name: '照合する' }));
    await screen.findByText(/未登録のJANコード/);
    expect(createMaster).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '飼料を新規登録' }));
    expect(await screen.findByLabelText('JANコード')).toHaveValue(code);
    expect(onChange).not.toHaveBeenCalled();
    vi.mocked(createMaster).mockResolvedValue(feed);
    await user.type(screen.getByLabelText(/飼料名 \*/), feed.name);
    await user.click(screen.getByRole('button', { name: '登録' }));
    expect(createMaster).toHaveBeenCalledWith(expect.objectContaining({ name: feed.name, barcode: code, category: 'feed' }));
    expect(onChange).toHaveBeenCalledWith(feed.name);
  });
  it('attaches an unknown JAN to an existing feed without creating another master', async () => {
    const existing = { ...feed, barcode: undefined };
    const { user, onChange } = await open([existing]);
    vi.mocked(attachFeedBarcode).mockResolvedValue(feed);
    await user.click(screen.getByRole('button', { name: '試験用カメラ読み取り' }));
    await screen.findByText(/未登録のJANコード/);
    await user.click(screen.getByRole('combobox', { name: '既存の飼料に紐付け' }));
    await user.click(screen.getByRole('option', { name: feed.name }));
    expect(attachFeedBarcode).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '既存飼料にJANを登録' }));
    expect(attachFeedBarcode).toHaveBeenCalledWith(feed.id, feed.name, code);
    expect(onChange).toHaveBeenCalledWith(feed.name);
    expect(createMaster).not.toHaveBeenCalled();
  });
  it('blocks ambiguous codes instead of selecting or creating a feed', async () => {
    const { user, onChange } = await open([feed, { ...feed, id: 2, name: '別飼料' }]);
    await user.click(screen.getByRole('button', { name: '試験用カメラ読み取り' }));
    await screen.findByText(/複数のマスター/);
    expect(screen.queryByRole('button', { name: 'この飼料を選択' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '飼料を新規登録' })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    expect(createMaster).not.toHaveBeenCalled();
  });
  it('accepts a manufacturer Code 39 manually and retains the type in the new feed', async () => {
    const { user, onChange } = await open([]);
    await user.click(screen.getByRole('combobox', { name: 'コード形式（手入力）' }));
    await user.click(screen.getByRole('option', { name: 'メーカー独自コード（Code 39）' }));
    await user.type(screen.getByLabelText('メーカー商品コード（Code 39）'), '322248');
    await user.click(screen.getByRole('button', { name: '照合する' }));
    await screen.findByText(/未登録のメーカー商品コード/);
    expect(createMaster).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '飼料を新規登録' }));
    expect(await screen.findByLabelText('メーカー商品コード（Code 39）')).toHaveValue('*322248*');
    vi.mocked(createMaster).mockResolvedValue({...feed, barcode:'CODE39:322248'});
    await user.type(screen.getByLabelText(/飼料名 \*/), '配合飼料A');
    await user.click(screen.getByRole('button', { name: '登録' }));
    expect(createMaster).toHaveBeenCalledWith(expect.objectContaining({name:'配合飼料A',barcode:'CODE39:322248'}));
    expect(onChange).toHaveBeenCalledWith('配合飼料A');
  });
  it('does not add a barcode button to feeding forms that have not opted in', async () => {
    render(<FeedSearchField value="" onChange={vi.fn()} />);
    await waitFor(() => expect(getMasterList).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'バーコード読み取り' })).not.toBeInTheDocument();
  });
});
