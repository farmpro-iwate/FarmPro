import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedQrLabel, FeedQrSession } from './feedQrApi';
import {
  FEED_QR_LABELS_PER_PAGE,
  MAX_FEED_QR_BATCH,
  prepareFeedQrBatch,
  splitFeedQrBatchPages,
  validateFeedQrBatch,
  type FeedQrBatchLabel,
} from './feedQrBatchLabels';

const mocks = vi.hoisted(() => ({
  assertSession: vi.fn(),
  list: vi.fn(),
  print: vi.fn(),
  validate: vi.fn(),
  revoke: vi.fn(),
}));
vi.mock('./feedQrApi', async importOriginal => {
  const original = await importOriginal<typeof import('./feedQrApi')>();
  return {
    ...original,
    assertFeedQrSession: mocks.assertSession,
    getFeedQrLabels: mocks.list,
    printFeedQr: mocks.print,
    revalidateFeedQr: mocks.validate,
    revokeFeedQr: mocks.revoke,
  };
});

const session: FeedQrSession = {
  token: 'test-session', farmId: 'test-farm', userId: 'test-owner', role: 'owner', plan: 'standard',
};
const origin = 'https://app.farmpro-app.jp';
const createdAt = '2026-12-01T00:00:00.000Z';
function feed(index: number, issued = false): FeedQrLabel {
  return {
    id: 'feed-' + index,
    name: '試験飼料' + index,
    createdAt,
    issued,
    version: index.toString(16).padStart(64, '0'),
  };
}
function token(index: number) {
  return 'fpfeed1_' + String(index).padStart(43, 'A');
}
function tokenFor(row: FeedQrLabel) {
  return token(Number(row.id.slice('feed-'.length)));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.assertSession.mockReturnValue(undefined);
  mocks.list.mockResolvedValue([]);
  mocks.print.mockImplementation(async (_session: FeedQrSession, row: FeedQrLabel) => tokenFor(row));
  mocks.validate.mockResolvedValue(undefined);
});

describe('feed QR list preparation', () => {
  it('prepares only selected feeds in order and preserves issued QR tokens in a mixed selection', async () => {
    const rows = [feed(1, true), feed(2), feed(3)];
    mocks.list.mockResolvedValue(rows);
    const result = await prepareFeedQrBatch(session, [rows[2], rows[0]], origin);

    expect(result.map(label => label.feed)).toEqual([rows[2], rows[0]]);
    expect(result.map(label => label.qrToken)).toEqual([token(3), token(1)]);
    expect(result.every(label => label.path.length > 100)).toBe(true);
    expect(mocks.print.mock.calls.map(call => call[1])).toEqual([rows[2], rows[0]]);
    expect(mocks.validate.mock.calls.map(call => call[0])).toEqual([
      { session, feed: rows[2], qrToken: token(3) },
      { session, feed: rows[0], qrToken: token(1) },
    ]);
    expect(mocks.revoke).not.toHaveBeenCalled();

    const again = await prepareFeedQrBatch(session, [rows[0]], origin);
    expect(again[0].qrToken).toBe(result[1].qrToken);
    expect(again[0].path).toBe(result[1].path);
  });

  it('places seven selected labels on two sheets with six labels and one label', async () => {
    const rows = Array.from({ length: 7 }, (_, index) => feed(index + 1));
    mocks.list.mockResolvedValue(rows);
    const result = await prepareFeedQrBatch(session, rows, origin);
    const pages = splitFeedQrBatchPages(result);

    expect(FEED_QR_LABELS_PER_PAGE).toBe(6);
    expect(pages.map(page => page.length)).toEqual([6, 1]);
    expect(pages.flat()).toEqual(result);
    expect(splitFeedQrBatchPages(result.slice(0, 6))).toHaveLength(1);
    expect(splitFeedQrBatchPages([])).toEqual([]);
  });

  it.each<[string, () => FeedQrLabel[]]>([
    ['empty', () => []],
    ['duplicate', () => [feed(1), feed(1)]],
    ['over the limit', () => Array.from({ length: MAX_FEED_QR_BATCH + 1 }, (_, index) => feed(index + 1))],
  ])('rejects an %s selection before issuing any QR', async (_name, makeRows) => {
    const rows = makeRows();
    mocks.list.mockResolvedValue(rows);
    await expect(prepareFeedQrBatch(session, rows, origin)).rejects.toThrow();
    expect(mocks.print).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<FeedQrLabel>]>([
    ['name', { name: '変更後の飼料名' }],
    ['creation identity', { createdAt: '2026-12-24T00:00:00.000Z' }],
    ['issuance state', { issued: true }],
    ['issuance version', { version: 'f'.repeat(64) }],
  ])('checks every selected feed before the first write when the second feed changes its %s', async (_name, change) => {
    const rows = [feed(1), feed(2)];
    mocks.list.mockResolvedValue([rows[0], { ...rows[1], ...change }]);
    await expect(prepareFeedQrBatch(session, rows, origin)).rejects.toThrow();
    expect(mocks.print).not.toHaveBeenCalled();
  });

  it('stops before writing when a selected master is no longer available', async () => {
    const rows = [feed(1), feed(2)];
    mocks.list.mockResolvedValue([rows[0]]);
    await expect(prepareFeedQrBatch(session, rows, origin)).rejects.toThrow();
    expect(mocks.print).not.toHaveBeenCalled();
  });

  it('rejects the whole preview and stops issuing after the second feed fails', async () => {
    const rows = [feed(1), feed(2), feed(3)];
    mocks.list.mockResolvedValue(rows);
    mocks.print.mockResolvedValueOnce(token(1)).mockRejectedValueOnce(new Error('接続を確認できません'));

    await expect(prepareFeedQrBatch(session, rows, origin)).rejects.toThrow();
    expect(mocks.print.mock.calls.map(call => call[1])).toEqual(rows.slice(0, 2));
    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('checks the returned tokens after issuance and rejects a QR revoked or replaced during preparation', async () => {
    const rows = [feed(1, true), feed(2)];
    mocks.list.mockResolvedValue(rows);
    mocks.validate.mockImplementation(async (selection: { qrToken: string }) => {
      if (selection.qrToken === token(1)) throw new Error('この飼料QRは無効です');
    });

    await expect(prepareFeedQrBatch(session, rows, origin)).rejects.toThrow();
    expect(mocks.print).toHaveBeenCalledTimes(2);
    expect(mocks.validate).toHaveBeenCalledWith(
      { session, feed: rows[0], qrToken: token(1) }, undefined,
    );
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('stops immediately after an in-flight response if the login session changed', async () => {
    const rows = [feed(1), feed(2)];
    mocks.list.mockResolvedValue(rows);
    mocks.print.mockImplementationOnce(async () => {
      mocks.assertSession.mockImplementation(() => { throw new Error('ログイン先が変わりました'); });
      return token(1);
    });

    await expect(prepareFeedQrBatch(session, rows, origin)).rejects.toThrow();
    expect(mocks.print).toHaveBeenCalledTimes(1);
    expect(mocks.validate).not.toHaveBeenCalled();
  });

  it('does not issue anything for an already aborted request', async () => {
    const controller = new AbortController();
    controller.abort();
    mocks.list.mockResolvedValue([feed(1)]);
    await expect(prepareFeedQrBatch(session, [feed(1)], origin, { signal: controller.signal })).rejects.toThrow();
    expect(mocks.print).not.toHaveBeenCalled();
  });

  it('forwards the abort signal and discards a late response without issuing the next feed', async () => {
    const controller = new AbortController();
    const rows = [feed(1), feed(2)];
    mocks.list.mockResolvedValue(rows);
    mocks.print.mockImplementationOnce(async () => {
      controller.abort();
      return token(1);
    });

    await expect(prepareFeedQrBatch(session, rows, origin, { signal: controller.signal })).rejects.toThrow();
    expect(mocks.list).toHaveBeenCalledWith(session, controller.signal);
    expect(mocks.print).toHaveBeenCalledExactlyOnceWith(session, rows[0], controller.signal);
    expect(mocks.validate).not.toHaveBeenCalled();
  });
});

describe('feed QR validation immediately before printing', () => {
  const labels: FeedQrBatchLabel[] = [feed(1, true), feed(2, true)].map(row => ({
    feed: row, qrToken: tokenFor(row), path: 'M4 4h1v1H4z',
  }));

  it('revalidates every prepared token without issuing or revoking labels', async () => {
    const controller = new AbortController();
    await validateFeedQrBatch(session, labels, controller.signal);
    expect(mocks.validate.mock.calls).toEqual(labels.map(label => [
      { session, feed: label.feed, qrToken: label.qrToken }, controller.signal,
    ]));
    expect(mocks.print).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('refuses printing after a displayed QR is revoked on another device', async () => {
    mocks.validate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('QRは無効です'));
    await expect(validateFeedQrBatch(session, labels)).rejects.toThrow();
    expect(mocks.validate).toHaveBeenCalledTimes(2);
    expect(mocks.print).not.toHaveBeenCalled();
  });

  it('refuses printing when the login changes while validation is pending', async () => {
    mocks.validate.mockImplementationOnce(async () => {
      mocks.assertSession.mockImplementation(() => { throw new Error('ログイン先が変わりました'); });
    });
    await expect(validateFeedQrBatch(session, labels)).rejects.toThrow();
    expect(mocks.validate).toHaveBeenCalledTimes(1);
  });

  it('refuses printing when validation is aborted after a response', async () => {
    const controller = new AbortController();
    mocks.validate.mockImplementationOnce(async () => controller.abort());
    await expect(validateFeedQrBatch(session, labels, controller.signal)).rejects.toThrow();
    expect(mocks.validate).toHaveBeenCalledTimes(1);
  });
});
