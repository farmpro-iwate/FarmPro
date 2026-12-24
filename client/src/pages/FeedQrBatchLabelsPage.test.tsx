import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FeedQrBatchLabelsPage } from './FeedQrBatchLabelsPage';
import type { FeedQrLabel, FeedQrSession } from '../services/feedQrApi';
import type { FeedQrBatchLabel } from '../services/feedQrBatchLabels';

const mocks = vi.hoisted(() => ({
  capture: vi.fn(), assertSession: vi.fn(), list: vi.fn(), prepare: vi.fn(), validate: vi.fn(), print: vi.fn(),
}));
vi.mock('../services/feedQrApi', async importOriginal => ({
  ...await importOriginal<typeof import('../services/feedQrApi')>(),
  captureFeedQrSession: mocks.capture, assertFeedQrSession: mocks.assertSession, getFeedQrLabels: mocks.list,
}));
vi.mock('../services/feedQrBatchLabels', async importOriginal => ({
  ...await importOriginal<typeof import('../services/feedQrBatchLabels')>(),
  prepareFeedQrBatch: mocks.prepare, validateFeedQrBatch: mocks.validate,
}));

const session: FeedQrSession = { token: 'owner-session', farmId: 'test-farm', userId: 'test-owner', role: 'owner', plan: 'standard' };
const feeds: FeedQrLabel[] = Array.from({ length: 7 }, (_, i) => ({
  id: 'feed-' + i, name: i === 6 ? '長い飼料名の表示を確認するための配合飼料・繁殖母牛用・大袋' : '試験飼料' + (i + 1),
  createdAt: '2026-12-24T00:00:00.000Z', issued: i === 0, version: String(i).repeat(64),
}));
function prepared(rows: readonly FeedQrLabel[]): FeedQrBatchLabel[] {
  return rows.map((feed, i) => ({ feed, qrToken: 'fpfeed1_' + String.fromCharCode(65 + i).repeat(43), path: 'M4 4h1v1h-1z' }));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function open() {
  return render(<StrictMode><MemoryRouter initialEntries={['/feed-inventory/qr-labels?batch=1']}><FeedQrBatchLabelsPage /></MemoryRouter></StrictMode>);
}
async function showAllPreview() {
  fireEvent.click(await screen.findByRole('checkbox', { name: 'すべて選ぶ' }));
  fireEvent.click(screen.getByRole('button', { name: '選択した7件のQRを表示する' }));
  return screen.findByRole('button', { name: 'まとめて印刷する' });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.capture.mockReturnValue(session);
  mocks.list.mockResolvedValue(feeds);
  mocks.prepare.mockImplementation(async (_session: FeedQrSession, rows: FeedQrLabel[]) => prepared(rows));
  mocks.validate.mockResolvedValue(undefined);
  vi.spyOn(window, 'print').mockImplementation(mocks.print);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('keeps issuance explicit and supports individual, all and unissued selections', async () => {
  open();
  const all = await screen.findByRole('checkbox', { name: 'すべて選ぶ' });
  expect(screen.getByRole('button', { name: '選択した0件のQRを表示する' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: feeds[0].name }));
  expect(screen.getByText(/選択 1件\s*／\s*A4 1枚/)).toBeInTheDocument();
  fireEvent.click(all);
  expect(screen.getByText(/選択 7件\s*／\s*A4 2枚/)).toBeInTheDocument();
  fireEvent.click(all);
  expect(screen.getByRole('button', { name: '選択した0件のQRを表示する' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: '未発行をすべて選ぶ' }));
  expect(screen.getByRole('checkbox', { name: feeds[0].name })).not.toBeChecked();
  expect(screen.getByText(/選択 6件\s*／\s*A4 1枚/)).toBeInTheDocument();
  expect(mocks.prepare).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '選択した6件のQRを表示する' }));
  await screen.findByRole('button', { name: 'まとめて印刷する' });
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  expect(mocks.prepare.mock.calls[0][0]).toEqual(session);
  expect(mocks.prepare.mock.calls[0][1]).toEqual(feeds.slice(1));
  expect(mocks.prepare.mock.calls[0][2]).toBe(window.location.origin);
  expect(mocks.print).not.toHaveBeenCalled();
});

it('previews seven selected QR labels as six plus one and prints once after successful revalidation', async () => {
  const validation = deferred<void>();
  mocks.validate.mockReturnValue(validation.promise);
  open();
  const print = await showAllPreview();
  const sheets = screen.getAllByTestId('feed-qr-batch-sheet');
  expect(sheets).toHaveLength(2);
  expect(within(sheets[0]).getAllByRole('img')).toHaveLength(6);
  expect(within(sheets[1]).getAllByRole('img')).toHaveLength(1);
  for (const feed of feeds) expect(screen.getByRole('img', { name: feed.name + 'のQRコード' })).toBeInTheDocument();
  expect(mocks.prepare.mock.calls[0][1]).toEqual(feeds);
  fireEvent.click(print);
  fireEvent.click(print);
  expect(mocks.validate).toHaveBeenCalledTimes(1);
  expect(mocks.validate.mock.calls[0][0]).toEqual(session);
  expect(mocks.validate.mock.calls[0][1]).toEqual(prepared(feeds));
  expect(mocks.print).not.toHaveBeenCalled();
  await act(async () => { validation.resolve(); await validation.promise; });
  await waitFor(() => expect(mocks.print).toHaveBeenCalledTimes(1));
});

it('discards partial preparation after an error and requires fresh selection on retry', async () => {
  mocks.prepare.mockRejectedValue(new Error('途中の飼料の確認に失敗しました。'));
  open();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'すべて選ぶ' }));
  fireEvent.click(screen.getByRole('button', { name: '選択した7件のQRを表示する' }));
  expect(await screen.findByText(/途中の飼料の確認に失敗しました/)).toBeInTheDocument();
  expect(screen.queryByTestId('feed-qr-batch-sheet')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'まとめて印刷する' })).not.toBeInTheDocument();
  expect(mocks.print).not.toHaveBeenCalled();
  const loads = mocks.list.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '最新の発行状態を確認する' }));
  await waitFor(() => expect(mocks.list.mock.calls.length).toBeGreaterThan(loads));
  await screen.findByRole('checkbox', { name: 'すべて選ぶ' });
  expect(screen.getByRole('button', { name: '選択した0件のQRを表示する' })).toBeDisabled();
});

it('removes the preview and does not print when a label is revoked before printing', async () => {
  mocks.validate.mockRejectedValue(new Error('この飼料QRは無効です。'));
  open();
  fireEvent.click(await showAllPreview());
  expect(await screen.findByText(/この飼料QRは無効です/)).toBeInTheDocument();
  expect(screen.queryByTestId('feed-qr-batch-sheet')).not.toBeInTheDocument();
  expect(mocks.print).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '最新の発行状態を確認する' })).toBeEnabled();
});

it('does not print a prepared preview after the login session changes', async () => {
  open();
  const print = await showAllPreview();
  mocks.assertSession.mockImplementation(() => { throw new Error('ログイン先が変わりました。'); });
  fireEvent.click(print);
  await waitFor(() => expect(screen.getByText(/ログイン先が変わりました/)).toBeInTheDocument());
  expect(mocks.print).not.toHaveBeenCalled();
  expect(screen.queryByTestId('feed-qr-batch-sheet')).not.toBeInTheDocument();
});

it('removes stale QR images synchronously before a native browser print snapshot', async () => {
  open();
  await showAllPreview();
  expect(screen.getAllByRole('img')).toHaveLength(7);
  mocks.assertSession.mockImplementation(() => { throw new Error('ログイン先が変わりました。'); });

  // Do not use act/fireEvent: either would flush an otherwise deferred React update
  // and hide the timing problem this native beforeprint test must detect.
  const originalError = console.error.bind(console);
  const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].includes('not wrapped in act')) return;
    originalError(...args);
  });
  try {
    window.dispatchEvent(new Event('beforeprint'));
    // These assertions run before yielding to a microtask or waiting for a render.
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    expect(screen.queryByTestId('feed-qr-batch-sheet')).not.toBeInTheDocument();
    expect(screen.getByText(/ログイン先が変わりました/)).toBeInTheDocument();
    expect(mocks.print).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

it('aborts an in-progress preparation on unmount and ignores its late response', async () => {
  const preparation = deferred<FeedQrBatchLabel[]>();
  mocks.prepare.mockReturnValue(preparation.promise);
  const view = open();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'すべて選ぶ' }));
  fireEvent.click(screen.getByRole('button', { name: '選択した7件のQRを表示する' }));
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  const signal = mocks.prepare.mock.calls[0][3].signal as AbortSignal;
  expect(signal.aborted).toBe(false);
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { preparation.resolve(prepared(feeds)); await preparation.promise; });
  expect(screen.queryByTestId('feed-qr-batch-sheet')).not.toBeInTheDocument();
  expect(mocks.print).not.toHaveBeenCalled();
});
