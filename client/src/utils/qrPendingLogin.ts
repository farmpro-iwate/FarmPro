import { parseFarmProQrScan } from './qrScanPayload';

const KEY = 'farmpro.qr.pendingLogin';
const VALID_FOR_MS = 10 * 60 * 1000;
type PendingQr = { token: string; expiresAt: number };

/**
 * An opaque QR locator is temporarily kept in the SAME TAB only so LINE/email
 * authentication can complete without scanning the printed label again.
 * It is not an authorization credential; server farm/add-on checks still apply.
 * Never use localStorage, and never trust a stored redirect URL.
 */
export function rememberPendingQrLogin(
  search: string, storage: Storage, now = Date.now(),
): boolean {
  try {
    const params = new URLSearchParams(search);
    if ([...params.keys()].length !== 1 || !params.has('token')) return false;
    const token = parseFarmProQrScan(params.get('token') || '', 'https://app.farmpro-app.jp');
    if (!token) return false;
    const item: PendingQr = { token, expiresAt: now + VALID_FOR_MS };
    storage.setItem(KEY, JSON.stringify(item));
    return true;
  } catch {
    return false;
  }
}

/** Consume once, with a fixed internal destination and a strict 10-minute TTL. */
export function consumePendingQrLogin(
  storage: Storage, now = Date.now(),
): string | null {
  let raw: string | null = null;
  try {
    raw = storage.getItem(KEY);
    storage.removeItem(KEY);
    if (!raw) return null;
    const pending = JSON.parse(raw) as Partial<PendingQr>;
    if (typeof pending.expiresAt !== 'number' ||
        !Number.isSafeInteger(pending.expiresAt) ||
        pending.expiresAt < now || pending.expiresAt > now + VALID_FOR_MS ||
        typeof pending.token !== 'string' ||
        !parseFarmProQrScan(pending.token, 'https://app.farmpro-app.jp')) return null;
    return '/qr-management/scan?token=' + encodeURIComponent(pending.token);
  } catch {
    return null;
  }
}
