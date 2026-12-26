/**
 * Validate an untrusted scan before it is sent to the authenticated QR resolver.
 * A QR code is a locator, never permission to view or edit an animal.
 */
const QR_TOKEN = /^(?:fpqr1_|fpfeed1_)[A-Za-z0-9_-]{43}$/;
const QR_SCAN_PATH = '/qr-management/scan';

export function parseFarmProQrScan(payload: string, expectedOrigin: string): string | null {
  if (typeof payload !== 'string' || payload.length > 2048) return null;
  const raw = payload.trim();
  if (QR_TOKEN.test(raw)) return raw;
  // Do not allow protocol-relative URLs, arbitrary domains, fragments,
  // query parameter smuggling or identifiers in place of tokens.
  let url: URL;
  let trusted: URL;
  try {
    trusted = new URL(expectedOrigin);
    url = new URL(raw);
  } catch {
    return null;
  }
  if (trusted.protocol !== 'https:' || trusted.username || trusted.password ||
      url.protocol !== 'https:' || url.username || url.password ||
      url.origin !== trusted.origin || url.pathname !== QR_SCAN_PATH ||
      url.hash || [...url.searchParams.keys()].length !== 1) return null;
  const token = url.searchParams.get('token');
  return token && QR_TOKEN.test(token) ? token : null;
}

/** Diagnose a decoded but rejected QR without trusting, fetching or displaying its URL. */
export function qrScanRejection(payload: string, expectedOrigin: string): 'other-origin' | 'not-farmpro' {
  if (typeof payload !== 'string' || payload.length > 2048) return 'not-farmpro';
  try {
    const url = new URL(payload.trim());
    const expected = new URL(expectedOrigin);
    if (url.origin !== expected.origin && url.protocol === 'https:' &&
        parseFarmProQrScan(payload, url.origin)) return 'other-origin';
  } catch { /* raw non-URL payload */ }
  return 'not-farmpro';
}
