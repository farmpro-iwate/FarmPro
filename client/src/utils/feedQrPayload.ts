export const isFeedQrToken = (value: unknown): value is string =>
  typeof value === 'string' && /^fpfeed1_[A-Za-z0-9_-]{43}$/.test(value);
/** Same-origin label. Never include farm identity, master identity or feed name.
 * HTTP is permitted only for the existing local browser-test harness. */
export function buildFeedQrLabelUrl(token: string, origin: string): string {
  if (!isFeedQrToken(token)) throw new Error('飼料QRが不正です。');
  const parsed = new URL(origin);
  if (parsed.username || parsed.password || (parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1'))) throw new Error('安全なURLを確認できません。');
  const url = new URL('/qr-management/scan', parsed.origin);
  url.searchParams.set('token', token);
  return url.toString();
}
