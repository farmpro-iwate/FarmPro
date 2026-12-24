import { assertFeedQrSession, getFeedQrLabels, printFeedQr, revalidateFeedQr, sameFeedQrIdentity,
  type FeedQrLabel, type FeedQrSession } from './feedQrApi';
import { buildFeedQrLabelUrl } from '../utils/feedQrPayload';
import { createFarmProQrMatrix, qrMatrixToSvgPath } from '../utils/qrCodeMatrix';

export const MAX_FEED_QR_BATCH = 100;
export const FEED_QR_LABELS_PER_PAGE = 6;
export type FeedQrBatchLabel = { feed: FeedQrLabel; qrToken: string; path: string };

function assertCurrent(session: FeedQrSession, signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('QRの準備を中止しました。', 'AbortError');
  assertFeedQrSession(session);
  if (session.role !== 'owner') throw new Error('飼料QRの発行は農場代表者のみ利用できます。');
}

/** Resolve the actual tokens: issued=true alone cannot detect revoke + reissue. */
export async function validateFeedQrBatch(session: FeedQrSession, labels: readonly FeedQrBatchLabel[], signal?: AbortSignal) {
  assertCurrent(session, signal);
  if (!labels.length || labels.length > MAX_FEED_QR_BATCH || new Set(labels.map(r => r.feed.id)).size !== labels.length)
    throw new Error('印刷する飼料を選び直してください。');
  for (const label of labels) {
    assertCurrent(session, signal);
    await revalidateFeedQr({ session, feed: label.feed, qrToken: label.qrToken }, signal);
    assertCurrent(session, signal);
  }
}

/** Reuse each feed's existing idempotent print operation. No inventory writes.
 * Partial issuance can persist after a failure; never return a partial preview.
 * The UI must reload current versions before retrying, keeping existing QR valid.
 * Tokens and SVG paths stay in memory, never browser storage or navigation state.
 */
export async function prepareFeedQrBatch(session: FeedQrSession, feeds: readonly FeedQrLabel[], origin: string,
  options: { signal?: AbortSignal; onProgress?: (completed: number, total: number) => void } = {}): Promise<FeedQrBatchLabel[]> {
  const { signal, onProgress } = options;
  assertCurrent(session, signal);
  if (!feeds.length || feeds.length > MAX_FEED_QR_BATCH || new Set(feeds.map(r => r.id)).size !== feeds.length)
    throw new Error(`印刷する飼料を1〜${MAX_FEED_QR_BATCH}件選んでください。`);
  // Validate the whole selection before the first issue request.
  const latest = await getFeedQrLabels(session, signal);
  assertCurrent(session, signal);
  if (feeds.some(feed => !latest.some(row => sameFeedQrIdentity(row, feed) && row.issued === feed.issued && row.version === feed.version)))
    throw new Error('飼料またはQRの発行状態が変わりました。最新の発行状態を確認してください。');

  const result: FeedQrBatchLabel[] = [];
  for (const feed of feeds) {
    assertCurrent(session, signal);
    const qrToken = await printFeedQr(session, feed, signal);
    assertCurrent(session, signal);
    const path = qrMatrixToSvgPath(createFarmProQrMatrix(buildFeedQrLabelUrl(qrToken, origin)));
    result.push({ feed, qrToken, path });
    onProgress?.(result.length, feeds.length);
  }
  await validateFeedQrBatch(session, result, signal);
  assertCurrent(session, signal);
  return result;
}

export function splitFeedQrBatchPages(labels: readonly FeedQrBatchLabel[]): FeedQrBatchLabel[][] {
  const pages: FeedQrBatchLabel[][] = [];
  for (let i = 0; i < labels.length; i += FEED_QR_LABELS_PER_PAGE) pages.push(labels.slice(i, i + FEED_QR_LABELS_PER_PAGE));
  return pages;
}
