import { getAuthToken, getStoredAuthUser } from './authClient';
import { getMasterList, getMasterListForPageOpen } from './masterApi';
import type { Master } from '../types/master';
import { isFeedQrToken } from '../utils/feedQrPayload';

export type FeedQrIdentity = { id: string; name: string; createdAt: string };
export type FeedQrLabel = FeedQrIdentity & { issued: boolean; version: string };
export type FeedQrSession = { token: string; farmId: string; userId: string; role: string; plan: string };
type Local = Master & { syncId?: string; cloudUpdatedAt?: string; masterSyncPending?: boolean; masterSyncFreeEditPending?: boolean };
export type FeedQrSelection = { session: FeedQrSession; feed: FeedQrIdentity; qrToken: string };
export function captureFeedQrSession(): FeedQrSession {
  const user = getStoredAuthUser(), token = getAuthToken();
  if (!user?.active || !user.id || !user.farmId || !token || !['standard','pro'].includes(user.plan))
    throw new Error('QR管理オプションを利用できるアカウントでログインしてください。');
  return { token, farmId: user.farmId, userId: user.id, role: user.role, plan: user.plan };
}
export function assertFeedQrSession(expected: FeedQrSession) {
  const current = captureFeedQrSession();
  if (current.token !== expected.token || current.farmId !== expected.farmId || current.userId !== expected.userId ||
      current.role !== expected.role || current.plan !== expected.plan)
    throw new Error('ログイン先が変わりました。飼料QRを読み直してください。');
}
export function sameFeedQrIdentity(a: FeedQrIdentity, b: FeedQrIdentity) {
  return a.id === b.id && a.name === b.name && a.createdAt === b.createdAt;
}
function isIdentity(v: unknown): v is FeedQrIdentity {
  if (!v || typeof v !== 'object') return false;
  const r = v as FeedQrIdentity;
  return typeof r.id === 'string' && !!r.id.trim() && typeof r.name === 'string' && !!r.name.trim() &&
    typeof r.createdAt === 'string' && Number.isFinite(Date.parse(r.createdAt));
}
/** Reject unsynced edits, damaged/duplicate rows and display-name-only matches. */
export function matchFeedQrMaster(feed: FeedQrIdentity, rows: readonly Local[]): Local | null {
  const exact = rows.filter(r => r.syncId === feed.id);
  const named = rows.filter(r => r.category === 'feed' && r.name.trim().toLocaleLowerCase() === feed.name.trim().toLocaleLowerCase());
  const row = exact[0];
  if (exact.length !== 1 || named.length !== 1 || named[0] !== row || row.category !== 'feed' ||
      !row.active || row.name !== feed.name || row.createdAt !== feed.createdAt ||
      row.masterSyncPending || row.masterSyncFreeEditPending || !Number.isFinite(Date.parse(row.cloudUpdatedAt || ''))) return null;
  return row;
}
async function request(session: FeedQrSession, path: string, body?: unknown, signal?: AbortSignal) {
  assertFeedQrSession(session);
  const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + session.token, ...(body === undefined ? {} : {'Content-Type':'application/json'}) },
    cache: 'no-store', redirect: 'error', signal, ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
  assertFeedQrSession(session);
  if (!response.ok) {
    const error = await response.json().catch(() => null) as {message?: string} | null;
    throw new Error(error?.message || '飼料QRの確認ができませんでした。');
  }
  const result: unknown = await response.json();
  assertFeedQrSession(session);
  return result;
}
export async function feedQrAccess(session: FeedQrSession, signal?: AbortSignal): Promise<boolean> {
  const result = await request(session, '/api/qr-management/access', undefined, signal) as { available?: boolean };
  return result?.available === true;
}
export async function getFeedQrLabels(session: FeedQrSession, signal?: AbortSignal): Promise<FeedQrLabel[]> {
  const rows = await request(session, '/api/feed-qr/labels', undefined, signal);
  if (!Array.isArray(rows) || rows.some(r => !isIdentity(r) || typeof (r as FeedQrLabel).issued !== 'boolean' || !/^[a-f0-9]{64}$/.test((r as FeedQrLabel).version)) ||
      new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('飼料QR一覧が不正です。');
  // Normal master receive, no automatic upload. Only confirmed local matches can be printed.
  const local = await getMasterListForPageOpen('feed');
  assertFeedQrSession(session);
  return (rows as FeedQrLabel[]).filter(r => matchFeedQrMaster(r, local));
}
export async function printFeedQr(session: FeedQrSession, feed: FeedQrLabel, signal?: AbortSignal) {
  const local = await getMasterList('feed');
  if (session.role !== 'owner' || !matchFeedQrMaster(feed, local)) throw new Error('飼料マスターの同期状態を確認してください。');
  const result = await request(session, '/api/feed-qr/labels/print', { feed, issued: feed.issued, version: feed.version }, signal) as FeedQrIdentity & {token?: string};
  if (!isIdentity(result) || !sameFeedQrIdentity(result, feed) || !isFeedQrToken(result.token))
    throw new Error('発行結果を確認できません。一覧を確認し直してください。');
  return result.token;
}
export async function revokeFeedQr(session: FeedQrSession, feed: FeedQrLabel) {
  if (session.role !== 'owner') throw new Error('代表アカウントで操作してください。');
  const result = await request(session, '/api/feed-qr/labels/revoke', {feed, version: feed.version}) as {revoked?: boolean};
  if (result?.revoked !== true) throw new Error('QR無効化の結果を確認できません。');
}
export async function resolveFeedQr(qrToken: string, signal?: AbortSignal): Promise<FeedQrSelection> {
  if (!isFeedQrToken(qrToken)) throw new Error('飼料QRが不正です。');
  const session = captureFeedQrSession();
  const response = await request(session, '/api/feed-qr/resolve', { token: qrToken }, signal);
  if (!isIdentity(response)) throw new Error('飼料QRの照合結果が不正です。');
  let local = await getMasterList('feed');
  if (!matchFeedQrMaster(response, local)) local = await getMasterListForPageOpen('feed');
  assertFeedQrSession(session);
  if (signal?.aborted || !matchFeedQrMaster(response, local))
    throw new Error('この端末の飼料マスターを照合できません。同期状態をご確認ください。');
  return { session, feed: response, qrToken };
}
export async function revalidateFeedQr(selection: FeedQrSelection, signal?: AbortSignal) {
  assertFeedQrSession(selection.session);
  const result = await request(selection.session, '/api/feed-qr/resolve', { token: selection.qrToken }, signal);
  const local = await getMasterList('feed');
  assertFeedQrSession(selection.session);
  if (!isIdentity(result) || !sameFeedQrIdentity(result, selection.feed) || !matchFeedQrMaster(result, local))
    throw new Error('飼料またはQRの状態が変わりました。読み取りからやり直してください。');
}
// Only one temporary, in-memory draft. No token in router history, storage or URL.
let draft: { id: string; selection: FeedQrSelection; direction: 'in'|'out' } | undefined;
export function stageFeedQrDraft(selection: FeedQrSelection, direction: 'in'|'out') {
  assertFeedQrSession(selection.session);
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), v=>v.toString(16).padStart(2,'0')).join('');
  draft = { id, selection, direction };
  return draft.id;
}
export function getFeedQrDraft(id: unknown, direction: 'in'|'out') {
  if (!draft || draft.id !== id || draft.direction !== direction) return null;
  try { assertFeedQrSession(draft.selection.session); return draft.selection; } catch { return null; }
}
export function clearFeedQrDraft(id: unknown) { if (draft?.id === id) draft = undefined; }

// The previous token stays in memory and is bound to the same authenticated
// session. Router state carries only a boolean requesting camera continuation.
let previousScan: FeedQrSelection | undefined;
export function rememberFeedQrContinuation(selection: FeedQrSelection) {
  assertFeedQrSession(selection.session);
  previousScan = selection;
}
export function previousFeedQrToken(): string | undefined {
  if (!previousScan) return;
  try { assertFeedQrSession(previousScan.session); return previousScan.qrToken; }
  catch { previousScan = undefined; return undefined; }
}
