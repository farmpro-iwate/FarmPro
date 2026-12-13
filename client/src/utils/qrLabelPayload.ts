/** Only opaque QR tokens are printed. No ear tag, animal or farm ID in the URL. */
const TOKEN_PATTERN = /^fpqr1_[A-Za-z0-9_-]{43}$/;
const SCAN_PATH = '/qr-management/scan';
export const FARMPRO_QR_PRINT_ORIGIN = 'https://app.farmpro-app.jp';

/**
 * Build the exact URL the phone camera should open.
 * Do not use caller-controlled origins or record identifiers.
 */
export function buildFarmProQrLabelUrl(token: string): string {
  if (!TOKEN_PATTERN.test(token)) throw new Error('QR_TOKEN_INVALID');
  const url = new URL(SCAN_PATH, FARMPRO_QR_PRINT_ORIGIN);
  url.searchParams.set('token', token);
  return url.toString();
}
