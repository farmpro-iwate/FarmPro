import { describe, expect, it } from 'vitest';
import { parseFarmProQrScan } from './qrScanPayload';

const origin = 'https://app.farmpro-app.jp';
const token = 'fpqr1_' + 'A'.repeat(43);

describe('camera QR payload is validated before use', () => {
  it('allows an official Farm Pro scan link or exact opaque token', () => {
    expect(parseFarmProQrScan(token, origin)).toBe(token);
    expect(parseFarmProQrScan(origin + '/qr-management/scan?token=' + token, origin)).toBe(token);
  });
  it('rejects external and untrusted QR contents', () => {
    for (const payload of [
      '9001', 'TEMP-001', 'さくら',
      'https://attacker.example/qr-management/scan?token=' + token,
      origin + '/qr-management/scan?token=' + token + '&recordId=1',
      'javascript:alert(1)',
    ]) expect(parseFarmProQrScan(payload, origin)).toBeNull();
  });
});
