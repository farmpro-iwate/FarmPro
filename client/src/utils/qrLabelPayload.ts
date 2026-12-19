/** Printed QR URLs contain only the opaque token, not farm or animal identity. */
const TOKEN_PATTERN = /^fpqr1_[A-Za-z0-9_-]{43}$/;
export function buildFarmProQrLabelUrl(token: string): string {
  if (!TOKEN_PATTERN.test(token)) throw new Error('QR_TOKEN_INVALID');
  const url = new URL('https://app.farmpro-app.jp/qr-management/scan');
  url.searchParams.set('token', token);
  return url.toString();
}
